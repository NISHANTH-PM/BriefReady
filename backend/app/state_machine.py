"""Bounded plain-Python verification orchestrator (max 2 retries, failed-items-only, error-hash loop break)."""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass, field

import httpx

from app.llm_client import (
    BaseLLMClient,
    CheckerResponseError,
    ProviderFailoverError,
)
from app.rules_extractor import extract_claims_with_rules
from app.sanitiser import SanitisedInput
from app.schemas import BriefItem, PipelineTelemetry, ProposedItem, RejectedClaim, ValidationResult
from app.validators import needs_claim_checker, validate_item

# Error codes that mean semantic verification did not complete. Items with only
# these codes are downgraded to Unclear (never Confirmed, never silently dropped).
CHECKER_UNVERIFIED_CODES: frozenset[str] = frozenset(
    {
        "CLAIM_CHECKER_UNAVAILABLE",
        "CLAIM_PROVIDER_UNAVAILABLE",
        "CLAIM_CHECKER_TIMEOUT",
        "CLAIM_CHECKER_INVALID_RESPONSE",
        "CLAIM_CHECKER_BUDGET_EXHAUSTED",
    }
)

_DEGRADABLE_CODES: frozenset[str] = frozenset(
    {
        "VAGUE_TERM_CONFIRMED",
        "MISSING_TEMPORAL_ROLE",
        "INVALID_TEMPORAL_ROLE",
    }
) | CHECKER_UNVERIFIED_CODES

_CHECKER_DEGRADATION_REASONS: dict[str, str] = {
    "CLAIM_CHECKER_TIMEOUT": (
        "Claim checker timed out before semantic verification completed; downgraded to Unclear."
    ),
    "CLAIM_CHECKER_INVALID_RESPONSE": (
        "Claim checker returned an invalid response; downgraded to Unclear because the claim is unverified."
    ),
    "CLAIM_PROVIDER_UNAVAILABLE": (
        "Claim checker provider was unavailable; downgraded to Unclear because the claim is unverified."
    ),
    "CLAIM_CHECKER_UNAVAILABLE": (
        "Claim checker was unavailable; downgraded to Unclear because the claim is unverified."
    ),
    "CLAIM_CHECKER_BUDGET_EXHAUSTED": (
        "Verification budget was exhausted before the claim could be checked; downgraded to Unclear."
    ),
}


def _record_checker_diagnostic(
    sink: list[dict[str, object]],
    item_id: str,
    outcome: str,
    **details: object,
) -> None:
    """Record privacy-safe checker diagnostics (no quotes, claims, prompts, or keys)."""
    diagnostic: dict[str, object] = {
        "stage": "claim_checker",
        "item_id": item_id,
        "outcome": outcome,
    }
    diagnostic.update({key: value for key, value in details.items() if value is not None})
    sink.append(diagnostic)


def _classify_checker_failure(exc: Exception) -> tuple[str, str, dict[str, object]]:
    """Map a checker exception to (error_code, outcome, safe diagnostic details)."""
    if isinstance(exc, ProviderFailoverError):
        outcomes = {attempt.outcome for attempt in exc.attempts}
        details: dict[str, object] = {
            "error_type": type(exc).__name__,
            "attempts": [
                {
                    "provider": attempt.provider,
                    "outcome": attempt.outcome,
                    "status_code": attempt.status_code,
                }
                for attempt in exc.attempts
            ],
        }
        if outcomes and outcomes <= {"invalid_output", "malformed_output"}:
            return "CLAIM_CHECKER_INVALID_RESPONSE", "invalid_response", details
        if outcomes and outcomes <= {"timeout"}:
            return "CLAIM_CHECKER_TIMEOUT", "timeout", details
        return "CLAIM_PROVIDER_UNAVAILABLE", "provider_unavailable", details
    if isinstance(exc, (CheckerResponseError, json.JSONDecodeError)):
        return (
            "CLAIM_CHECKER_INVALID_RESPONSE",
            "invalid_response",
            {"error_type": type(exc).__name__},
        )
    if isinstance(exc, httpx.TimeoutException):
        return "CLAIM_CHECKER_TIMEOUT", "timeout", {"error_type": type(exc).__name__}
    if isinstance(exc, httpx.HTTPStatusError):
        status_code = exc.response.status_code if exc.response is not None else None
        return (
            "CLAIM_PROVIDER_UNAVAILABLE",
            "provider_unavailable",
            {"error_type": type(exc).__name__, "status_code": status_code},
        )
    if isinstance(exc, httpx.TransportError):
        return (
            "CLAIM_PROVIDER_UNAVAILABLE",
            "provider_unavailable",
            {"error_type": type(exc).__name__},
        )
    return (
        "CLAIM_CHECKER_UNAVAILABLE",
        "checker_unavailable",
        {"error_type": type(exc).__name__},
    )


def _degradation_reason(codes: set[str], validation: ValidationResult) -> str:
    for code, reason in _CHECKER_DEGRADATION_REASONS.items():
        if code in codes:
            return reason
    return validation.reason or "Ambiguous temporal evidence requires clarification."


@dataclass
class VerificationRunResult:
    """Output of the bounded verification state machine."""

    verified_items: list[BriefItem]
    rejected_claims: list[RejectedClaim]
    total_proposed_quotes: int
    telemetry: PipelineTelemetry
    retry_history: list[dict[str, object]] = field(default_factory=list)
    mode: str = "mock"
    fallback_reason: str | None = None
    checker_diagnostics: list[dict[str, object]] = field(default_factory=list)


def compute_error_set_hash(failing: list[tuple[ProposedItem, list[str]]]) -> str:
    """Compute a deterministic hash over the failing (item_id, error_code) pairs."""
    pairs = sorted(
        (item.id, code)
        for item, codes in failing
        for code in codes
    )
    serialized = json.dumps(pairs, separators=(",", ":"))
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def _to_brief_item(
    item: ProposedItem,
    validation: ValidationResult,
    clean_text: str,
    force_unclear_on_retry: bool = False,
) -> BriefItem:
    label = validation.enforced_label
    downgraded = False
    reason = validation.reason or item.reason

    # Critical safety invariant: never upgrade an item to Confirmed via retry.
    if force_unclear_on_retry and label == "Confirmed":
        label = "Unclear"
        downgraded = True
        reason = "Recovered on retry; capped at Unclear for human review."
    elif item.label == "Confirmed" and label == "Unclear":
        downgraded = True

    resolved_quote: str | None = None
    if label != "Missing":
        if validation.start_offset is not None and validation.end_offset is not None:
            resolved_quote = clean_text[validation.start_offset : validation.end_offset]
        else:
            resolved_quote = item.quote

    if label == "Missing":
        confidence = 0.0
    elif label == "Unclear":
        confidence = 0.45 if downgraded else 0.5
    else:
        exact_match = bool(item.quote and resolved_quote == item.quote)
        confidence = 0.95 if exact_match else 0.85

    return BriefItem(
        id=item.id,
        label=label,
        category=item.category,
        text=item.text,
        quote=resolved_quote,
        start_offset=validation.start_offset if label != "Missing" else None,
        end_offset=validation.end_offset if label != "Missing" else None,
        reason=reason,
        detail_keys=list(item.detail_keys),
        temporal_role=validation.temporal_role,
        downgraded=downgraded,
        confidence=confidence,
    )


def _evaluate_batch(
    items: list[ProposedItem],
    clean_text: str,
    llm_client: BaseLLMClient,
    tokens_used: int,
    max_tokens: int,
    start_time: float,
    max_time_seconds: float,
    checker_diagnostics: list[dict[str, object]],
) -> tuple[
    list[tuple[ProposedItem, ValidationResult]],
    list[tuple[ProposedItem, ValidationResult, list[str]]],
    int,
    bool,
    float,
]:
    """Run deterministic validation + Temp-0 Claim Checker on a batch of items."""
    passed: list[tuple[ProposedItem, ValidationResult]] = []
    failing: list[tuple[ProposedItem, ValidationResult, list[str]]] = []
    budget_exhausted = False
    checker_ms = 0.0

    for item in items:
        validation = validate_item(item, clean_text)
        codes = list(validation.error_codes)

        if validation.valid and needs_claim_checker(item, validation):
            elapsed = time.perf_counter() - start_time
            if tokens_used >= max_tokens or elapsed >= max_time_seconds:
                budget_exhausted = True
                # Cannot verify semantic entailment within budget -> explicit non-confirmed state.
                codes.append("CLAIM_CHECKER_BUDGET_EXHAUSTED")
                _record_checker_diagnostic(
                    checker_diagnostics, item.id, "budget_exhausted"
                )
            else:
                t_check = time.perf_counter()
                try:
                    supported, check_tokens = llm_client.check_claim(item.quote or "", item.text)
                except Exception as exc:
                    # A failed checker is not a verification result. Never substitute a
                    # token-overlap heuristic or a provider error for a real YES/NO.
                    tokens_used += int(getattr(exc, "token_usage", 0) or 0)
                    code, outcome, details = _classify_checker_failure(exc)
                    codes.append(code)
                    _record_checker_diagnostic(
                        checker_diagnostics, item.id, outcome, **details
                    )
                else:
                    tokens_used += check_tokens
                    _record_checker_diagnostic(
                        checker_diagnostics,
                        item.id,
                        "supported" if supported else "rejected",
                        tokens=check_tokens,
                        provider=getattr(llm_client, "last_provider", None),
                        attempts=[
                            {"provider": a.provider, "outcome": a.outcome,
                             "status_code": a.status_code, "latency_ms": a.latency_ms,
                             "tokens": a.tokens}
                            for a in getattr(llm_client, "provider_attempts", ())
                        ],
                    )
                    if not supported:
                        codes.append("CLAIM_NOT_SUPPORTED")
                checker_ms += (time.perf_counter() - t_check) * 1000.0

        if not codes and validation.valid:
            passed.append((item, validation))
        else:
            failing.append((item, validation, codes))

    return passed, failing, tokens_used, budget_exhausted, checker_ms


def run_verification_pipeline(
    sanitised: SanitisedInput,
    llm_client: BaseLLMClient,
    request_id: str = "req-0",
    max_retry_rounds: int = 2,
    max_tokens: int = 12000,
    max_time_seconds: float = 25.0,
) -> VerificationRunResult:
    """Execute Extract -> Validate -> ClaimCheck -> Bounded Failed-Items-Only Retries."""
    # Hard cap at 2 retries regardless of caller configuration.
    capped_max_retries = min(max(0, max_retry_rounds), 2)
    start_time = time.perf_counter()
    step_latencies_ms: dict[str, float] = {}
    collected_errors: list[str] = []

    mode = "mock" if llm_client.provider_name == "mock" else "llm"
    fallback_reason: str | None = None

    t_extract = time.perf_counter()
    tokens_used = 0
    validation_diagnostics: list[dict[str, object]] = []
    checker_diagnostics: list[dict[str, object]] = []
    try:
        proposed_items, tokens_used = llm_client.extract_claims(sanitised.wrapped_prompt)
        validation_diagnostics = list(getattr(llm_client, "_last_validation_diagnostics", []))
    except Exception as exc:
        proposed_items = extract_claims_with_rules(sanitised.clean_text)
        tokens_used = int(getattr(exc, "token_usage", 0) or 0)
        validation_diagnostics = list(getattr(exc, "diagnostics", []))
        mode = "rules_fallback"
        # Error messages can include provider response text or endpoint details.
        fallback_reason = type(exc).__name__
        collected_errors.append("LLM_FALLBACK_TO_RULES")
    step_latencies_ms["extract"] = round((time.perf_counter() - t_extract) * 1000.0, 2)

    rules_supplemented = False
    if mode == "llm" and (not proposed_items or llm_client.provider_name == "openai_compatible"):
        rules_items = extract_claims_with_rules(sanitised.clean_text)
        if not proposed_items:
            proposed_items = rules_items
            if rules_items:
                # The response is rules-generated when no LLM claims survived.
                mode = "rules_fallback"
                fallback_reason = "empty_llm_output"
        elif rules_items:
            existing_quotes = {(p.quote or "").strip().lower() for p in proposed_items if p.quote}
            existing_cats = {p.category.strip().lower() for p in proposed_items}
            next_idx = len(proposed_items) + 1
            for r_item in rules_items:
                r_quote = (r_item.quote or "").strip().lower()
                if not r_quote or r_quote in existing_quotes:
                    continue
                if any(r_quote in eq or eq in r_quote for eq in existing_quotes):
                    continue
                if r_item.category.strip().lower() not in existing_cats:
                    proposed_items.append(r_item.model_copy(update={"id": f"item-r{next_idx}"}))
                    existing_quotes.add(r_quote)
                    existing_cats.add(r_item.category.strip().lower())
                    next_idx += 1
                    rules_supplemented = True
            if rules_supplemented:
                mode = "mixed"
                fallback_reason = "rules_supplementation"

    total_proposed_quotes = sum(1 for item in proposed_items if item.quote)

    t_val = time.perf_counter()
    passed_round0, failing, tokens_used, budget_exhausted, checker_ms = _evaluate_batch(
        proposed_items,
        sanitised.clean_text,
        llm_client,
        tokens_used,
        max_tokens,
        start_time,
        max_time_seconds,
        checker_diagnostics,
    )
    step_latencies_ms["validate_and_check"] = round((time.perf_counter() - t_val) * 1000.0, 2)
    step_latencies_ms["claim_checker"] = round(checker_ms, 2)

    verified_items: list[BriefItem] = [
        _to_brief_item(item, validation, sanitised.clean_text, force_unclear_on_retry=False)
        for item, validation in passed_round0
    ]

    retry_rounds = 0
    stopped_reason = "all_passed" if not failing else ("budget_exhausted" if budget_exhausted else "max_retries")
    retry_history: list[dict[str, object]] = []

    for _, _, codes in failing:
        collected_errors.extend(codes)

    prev_hash = compute_error_set_hash([(item, codes) for item, _, codes in failing]) if failing else ""
    t_retries = time.perf_counter()

    while failing and retry_rounds < capped_max_retries:
        elapsed = time.perf_counter() - start_time
        if tokens_used >= max_tokens or elapsed >= max_time_seconds:
            stopped_reason = "budget_exhausted"
            break

        # Retrying extraction cannot restore semantic verification. If every remaining
        # failure is a checker outage/invalid response, stop instead of spending budget.
        if all(codes and set(codes) <= CHECKER_UNVERIFIED_CODES for _, _, codes in failing):
            stopped_reason = "checker_unverified"
            break

        retry_rounds += 1
        failed_payload = [(item, codes) for item, _, codes in failing]
        try:
            retried_items, retry_tokens = llm_client.retry_failed_items(
                sanitised.wrapped_prompt,
                failed_payload,
            )
        except Exception:
            stopped_reason = "retry_fallback_stop"
            break
        tokens_used += retry_tokens

        # Keep track of any failed item omitted by the LLM retry response.
        retried_by_id = {r.id: r for r in retried_items}
        batch_to_recheck = [
            retried_by_id.get(orig_item.id, orig_item)
            for orig_item, _, _ in failing
        ]

        passed_retry, still_failing, tokens_used, budget_hit, _ = _evaluate_batch(
            batch_to_recheck,
            sanitised.clean_text,
            llm_client,
            tokens_used,
            max_tokens,
            start_time,
            max_time_seconds,
            checker_diagnostics,
        )

        for item, validation in passed_retry:
            # Never upgrade an item to Confirmed via retry!
            verified_items.append(
                _to_brief_item(item, validation, sanitised.clean_text, force_unclear_on_retry=True)
            )

        for _, _, codes in still_failing:
            collected_errors.extend(codes)

        new_hash = compute_error_set_hash([(item, codes) for item, _, codes in still_failing]) if still_failing else ""
        retry_history.append(
            {
                "round": retry_rounds,
                "retried_ids": [item.id for item, _, _ in failing],
                "still_failing_ids": [item.id for item, _, _ in still_failing],
                "error_hash": new_hash,
            }
        )

        failing = still_failing
        if not failing:
            stopped_reason = "all_passed"
            break
        if budget_hit:
            stopped_reason = "budget_exhausted"
            break
        if new_hash == prev_hash:
            stopped_reason = "no_progress"
            break
        prev_hash = new_hash

    step_latencies_ms["retries"] = round((time.perf_counter() - t_retries) * 1000.0, 2)

    # Safe degradation for any item still failing after bounded retries.
    rejected_claims: list[RejectedClaim] = []
    for item, validation, codes in failing:
        # Safe degradation is limited to quote-grounded ambiguity or unverified claims;
        # never Confirmed. Unverified items keep their verbatim quote and offsets.
        if set(codes).issubset(_DEGRADABLE_CODES) and codes and validation.start_offset is not None:
            verified_items.append(
                BriefItem(
                    id=item.id,
                    label="Unclear",
                    category=item.category,
                    text=item.text,
                    quote=item.quote,
                    start_offset=validation.start_offset,
                    end_offset=validation.end_offset,
                    reason=_degradation_reason(set(codes), validation),
                    detail_keys=list(item.detail_keys),
                    temporal_role=validation.temporal_role,
                    downgraded=True,
                )
            )
        else:
            rejected_claims.append(
                RejectedClaim(
                    id=item.id,
                    category=item.category,
                    text=item.text,
                    quote=item.quote,
                    error_codes=codes,
                    reason=validation.reason or "Claim failed deterministic verification.",
                    retry_attempts=retry_rounds,
                )
            )

    step_latencies_ms["total_verification"] = round((time.perf_counter() - start_time) * 1000.0, 2)

    all_diagnostics = validation_diagnostics + checker_diagnostics

    telemetry = PipelineTelemetry(
        request_id=request_id,
        step_latencies_ms=step_latencies_ms,
        token_usage={"total_tokens": tokens_used, "max_tokens": max_tokens},
        retry_rounds=retry_rounds,
        stopped_reason=stopped_reason,
        error_codes=sorted(set(collected_errors)),
        validation_diagnostics=all_diagnostics,
        provider_attempts=[
            {
                "provider": a.provider, "operation": a.operation, "outcome": a.outcome,
                "status_code": a.status_code, "latency_ms": a.latency_ms,
                "tokens": a.tokens, "error_type": a.error_type,
            }
            for a in getattr(llm_client, "all_provider_attempts", ())
        ],
    )

    return VerificationRunResult(
        verified_items=verified_items,
        rejected_claims=rejected_claims,
        total_proposed_quotes=total_proposed_quotes,
        telemetry=telemetry,
        retry_history=retry_history,
        mode=mode,
        fallback_reason=fallback_reason,
        checker_diagnostics=checker_diagnostics,
    )
