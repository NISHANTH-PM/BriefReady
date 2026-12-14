"""Reproducible evaluation runner; reports predictions and evidence metadata, not client text."""

from __future__ import annotations

import hashlib
import json
import math
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

from app.gap_finder import analyze_gaps_and_score
from app.llm_client import BaseLLMClient, MockLLMClient
from app.reply_merger import merge_client_reply
from app.sanitiser import sanitise_input
from app.schemas import BriefItem, ProposedItem, QuestionItem
from app.state_machine import run_verification_pipeline
from app.validators import validate_item

from . import BENCHMARK_VERSION

ROOT = Path(__file__).resolve().parents[1]
BRIEF_DATASET_PATH = ROOT / "tests" / "eval_dataset.json"
REPLY_DATASET_PATH = Path(__file__).resolve().parent / "reply_cases.json"
EXECUTION_MODES = ("live_llm", "mixed", "rules_fallback", "mock", "failed", "skipped")
SUPPORTED_MODE_ARGUMENTS = ("mock", "live")
UNSUPPORTED_CODES = {"CLAIM_NOT_SUPPORTED"}
QUOTE_FAILURE_CODES = {"QUOTE_NOT_FOUND", "NUMBER_MISMATCH"}


def rate(numerator: int, denominator: int) -> dict[str, Any]:
    """Return a ratio without converting an empty denominator into a perfect score."""
    return {
        "value": numerator / denominator if denominator else None,
        "numerator": numerator,
        "denominator": denominator,
    }


def mean(values: Sequence[float | int], total_cases: int | None = None) -> dict[str, Any]:
    """Return a mean with its observed and expected sample counts."""
    denominator = len(values)
    return {
        "value": (sum(values) / denominator) if denominator else None,
        "observed_cases": denominator,
        "total_cases": total_cases if total_cases is not None else denominator,
    }


def nearest_rank_percentile(values: Sequence[float], percentile: float) -> float | None:
    """Nearest-rank percentile, with 1 <= rank <= n and no interpolation."""
    if not values:
        return None
    if not 0 < percentile <= 1:
        raise ValueError("percentile must be in the interval (0, 1].")
    ordered = sorted(values)
    rank = max(1, math.ceil(percentile * len(ordered)))
    return ordered[rank - 1]


def classify_execution_mode(
    requested_mode: str,
    observed_mode: str,
    rules_fallback_used: bool = False,
) -> str:
    """Keep mock and rules execution separate from live provider-backed results."""
    if observed_mode == "rules_fallback":
        return "rules_fallback"
    if observed_mode == "mixed":
        return "mixed"
    if observed_mode == "mock":
        return "mock"
    if requested_mode == "mock":
        return "mock"
    if requested_mode != "live":
        raise ValueError(f"Unsupported requested mode: {requested_mode}")
    if observed_mode == "rules_fallback" or rules_fallback_used:
        return "rules_fallback"
    return "live_llm"


def _safe_git_metadata() -> dict[str, Any]:
    try:
        revision = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=ROOT.parent,
            capture_output=True,
            text=True,
            check=True,
            timeout=5,
        ).stdout.strip()
        status = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=ROOT.parent,
            capture_output=True,
            text=True,
            check=True,
            timeout=5,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        revision = None
        status = None

    paths = [
        Path(__file__),
        Path(__file__).with_name("reply_cases.json"),
        BRIEF_DATASET_PATH,
        ROOT / "app" / "state_machine.py",
        ROOT / "app" / "validators.py",
        ROOT / "app" / "gap_finder.py",
        ROOT / "app" / "reply_merger.py",
        ROOT / "app" / "llm_client.py",
    ]
    digest = hashlib.sha256()
    for path in paths:
        digest.update(path.name.encode("utf-8"))
        digest.update(path.read_bytes())
    return {
        "git_revision": revision,
        "working_tree_dirty": bool(status.strip()) if status is not None else None,
        "evaluation_inputs_sha256": digest.hexdigest(),
    }


def load_datasets() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Load the established brief fixtures and the versioned client-reply fixtures."""
    briefs = json.loads(BRIEF_DATASET_PATH.read_text(encoding="utf-8"))
    replies = json.loads(REPLY_DATASET_PATH.read_text(encoding="utf-8"))
    if not isinstance(briefs, list) or not isinstance(replies, list):
        raise ValueError("Evaluation datasets must be JSON arrays.")
    return briefs, replies


def _provider_attempt_metrics(
    requested_mode: str,
    attempts: Sequence[dict[str, Any]] | None,
) -> tuple[int | None, int | None]:
    if requested_mode == "mock":
        return 0, 0
    if not attempts:
        return None, None
    failovers = 0
    for previous, current in zip(attempts, attempts[1:]):
        if (
            previous.get("operation") == current.get("operation")
            and previous.get("outcome") != "success"
            and current.get("outcome") == "success"
            and previous.get("provider") != current.get("provider")
        ):
            failovers += 1
    return len(attempts), failovers


def _claim_predictions(
    items: Iterable[BriefItem],
    rejected: Iterable[Any],
    clean_text: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], int]:
    predictions: list[dict[str, Any]] = []
    quote_checks: list[dict[str, Any]] = []
    unsupported_rejections = 0
    for item in items:
        quote_valid = bool(
            item.quote
            and item.start_offset is not None
            and item.end_offset is not None
            and clean_text[item.start_offset : item.end_offset] == item.quote
        )
        predictions.append(
            {
                "id": item.id,
                "category": item.category,
                "label": item.label,
                "has_quote": bool(item.quote),
                "quote_valid": quote_valid if item.quote else None,
                "quote_scope_valid": quote_valid if item.quote else None,
                "is_confirmed": item.label == "Confirmed",
            }
        )
        if item.quote:
            quote_checks.append({"valid": quote_valid})

    for claim in rejected:
        codes = set(getattr(claim, "error_codes", []) or [])
        unsupported_rejections += int(bool(codes & UNSUPPORTED_CODES))
        quote = getattr(claim, "quote", None)
        if quote:
            quote_checks.append({"valid": quote in clean_text})
    return predictions, quote_checks, unsupported_rejections


def _run_pipeline_case(
    case: dict[str, Any],
    client: BaseLLMClient,
    requested_mode: str,
) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        sanitised = sanitise_input(str(case["text"]))
        verification = run_verification_pipeline(
            sanitised,
            client,
            request_id=str(case["id"]),
            max_time_seconds=40.0,
        )
        gap = analyze_gaps_and_score(
            verified_items=verification.verified_items,
            clean_text=sanitised.clean_text,
            total_proposed_quotes=verification.total_proposed_quotes,
            rejected_count=len(verification.rejected_claims),
            retry_rounds=verification.telemetry.retry_rounds,
        )
        predictions, quote_checks, unsupported_rejections = _claim_predictions(
            gap.items, verification.rejected_claims, sanitised.clean_text
        )
        mode = classify_execution_mode(requested_mode, verification.mode)
        attempts = list(verification.telemetry.provider_attempts or [])
        call_count, failover_count = _provider_attempt_metrics(requested_mode, attempts)
        return {
            "status": "success",
            "execution_mode": mode,
            "latency_ms": (time.perf_counter() - started) * 1000.0,
            "predictions": predictions,
            "quote_checks": quote_checks,
            "unsupported_checker_rejections": unsupported_rejections,
            "contradiction_detected": bool(gap.contradictions),
            "predicted_missing_categories": sorted(
                {item.category for item in gap.items if item.label == "Missing"}
            ),
            "retry_count": verification.telemetry.retry_rounds,
            "total_tokens": verification.telemetry.token_usage.get("total_tokens"),
            "input_tokens": None,
            "output_tokens": None,
            "provider_attempt_count": call_count,
            "provider_failover_count": failover_count,
            "rules_fallback_used": verification.mode == "rules_fallback",
            "rules_supplemented": verification.mode == "mixed",
            "provider": getattr(client, "last_provider", None) or client.provider_name,
            "provider_chain": list(getattr(client, "provider_names", ()))
            or [getattr(client, "last_provider", None) or client.provider_name],
            "model": getattr(client, "extractor_model", None),
            "checker_model": getattr(client, "checker_model", None),
        }
    except Exception as exc:
        return {
            "status": "failed",
            "execution_mode": "failed",
            "latency_ms": (time.perf_counter() - started) * 1000.0,
            "predictions": [],
            "quote_checks": [],
            "unsupported_checker_rejections": None,
            "contradiction_detected": False,
            "predicted_missing_categories": [],
            "retry_count": None,
            "total_tokens": None,
            "input_tokens": None,
            "output_tokens": None,
            "provider_attempt_count": None,
            "provider_failover_count": None,
            "rules_fallback_used": False,
            "provider": getattr(client, "provider_name", None),
            "provider_chain": list(getattr(client, "provider_names", ())),
            "model": getattr(client, "extractor_model", None),
            "checker_model": getattr(client, "checker_model", None),
            "error_type": type(exc).__name__,
        }


def _brief_baseline_items(
    proposed: Sequence[ProposedItem], clean_text: str
) -> tuple[list[BriefItem], list[Any]]:
    """Apply the shared deterministic schema/quote checks, but no checker or retry call."""
    accepted: list[BriefItem] = []
    rejected: list[Any] = []
    for item in proposed:
        validation = validate_item(item, clean_text)
        if validation.start_offset is None or validation.end_offset is None:
            rejected.append(
                {
                    "error_codes": validation.error_codes,
                    "quote": item.quote,
                }
            )
            continue
        accepted.append(
            BriefItem(
                id=item.id,
                label=validation.enforced_label,
                category=item.category,
                text=item.text,
                quote=item.quote,
                start_offset=validation.start_offset,
                end_offset=validation.end_offset,
                reason=validation.reason or item.reason,
                detail_keys=list(item.detail_keys),
                temporal_role=validation.temporal_role,
                downgraded=not validation.valid,
            )
        )
    return accepted, rejected


def _run_single_call_baseline(
    case: dict[str, Any],
    client: BaseLLMClient,
    requested_mode: str,
) -> dict[str, Any]:
    """One public extraction operation, then shared deterministic checks and scoring."""
    started = time.perf_counter()
    try:
        sanitised = sanitise_input(str(case["text"]))
        proposed, token_count = client.extract_claims(sanitised.wrapped_prompt)
        verified, rejected = _brief_baseline_items(proposed, sanitised.clean_text)
        gap = analyze_gaps_and_score(
            verified_items=verified,
            clean_text=sanitised.clean_text,
            total_proposed_quotes=sum(item.quote is not None for item in proposed),
            rejected_count=len(rejected),
        )
        predictions, quote_checks, _unsupported = _claim_predictions(
            gap.items, rejected, sanitised.clean_text
        )
        attempts = list(getattr(client, "all_provider_attempts", ()) or [])
        serialised_attempts = [
            attempt.model_dump() if hasattr(attempt, "model_dump") else dict(attempt)
            for attempt in attempts
        ]
        call_count, failover_count = _provider_attempt_metrics(
            requested_mode, serialised_attempts
        )
        return {
            "status": "success",
            "execution_mode": classify_execution_mode(requested_mode, "llm"),
            "latency_ms": (time.perf_counter() - started) * 1000.0,
            "predictions": predictions,
            "quote_checks": quote_checks,
            "unsupported_checker_rejections": None,
            "contradiction_detected": bool(gap.contradictions),
            "predicted_missing_categories": sorted(
                {item.category for item in gap.items if item.label == "Missing"}
            ),
            "retry_count": 0,
            "total_tokens": token_count,
            "input_tokens": None,
            "output_tokens": None,
            "provider_attempt_count": call_count,
            "provider_failover_count": failover_count,
            "rules_fallback_used": False,
            "provider": getattr(client, "last_provider", None) or client.provider_name,
            "provider_chain": list(getattr(client, "provider_names", ()))
            or [getattr(client, "last_provider", None) or client.provider_name],
            "model": getattr(client, "extractor_model", None),
            "checker_model": getattr(client, "checker_model", None),
        }
    except Exception as exc:
        return {
            "status": "failed",
            "execution_mode": "failed",
            "latency_ms": (time.perf_counter() - started) * 1000.0,
            "predictions": [],
            "quote_checks": [],
            "unsupported_checker_rejections": None,
            "contradiction_detected": False,
            "predicted_missing_categories": [],
            "retry_count": None,
            "total_tokens": None,
            "input_tokens": None,
            "output_tokens": None,
            "provider_attempt_count": None,
            "provider_failover_count": None,
            "rules_fallback_used": False,
            "provider": getattr(client, "provider_name", None),
            "provider_chain": list(getattr(client, "provider_names", ())),
            "model": getattr(client, "extractor_model", None),
            "checker_model": getattr(client, "checker_model", None),
            "error_type": type(exc).__name__,
        }


def _analysis_observation(case: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    return {
        "case_id": str(case["id"]),
        "status": result["status"],
        "execution_mode": result["execution_mode"],
        "expected_contradiction": bool(case.get("expected_contradiction", False)),
        "expected_missing_categories": sorted(
            set(case.get("expected_missing_categories") or [])
        ),
        **result,
    }


def _run_reply_case(
    case: dict[str, Any],
    client: BaseLLMClient,
    requested_mode: str,
) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        items = [BriefItem.model_validate(value) for value in case["items"]]
        questions = [
            QuestionItem.model_validate(value) for value in case.get("questions", [])
        ]
        response = merge_client_reply(items, str(case["reply"]), client, questions)
        proposals = list(response.proposed_updates)
        labels = {proposal.item_id: proposal.proposed_label for proposal in proposals}
        questions_by_item: dict[str, list[str]] = {}
        for question in questions:
            if question.linked_item_id:
                questions_by_item.setdefault(question.linked_item_id, []).append(question.id)
        question_link_checks = [
            (
                proposal.source_question_id == questions_by_item[proposal.item_id][0]
                if len(questions_by_item.get(proposal.item_id, [])) == 1
                else None
            )
            for proposal in proposals
        ]
        evidence_valid = [
            bool(
                proposal.reply_quote
                and proposal.start_offset is not None
                and proposal.end_offset is not None
                and str(case["reply"])[proposal.start_offset : proposal.end_offset]
                == proposal.reply_quote
            )
            for proposal in proposals
        ]
        meta = response.meta or {}
        attempts = list(meta.get("provider_attempts") or [])
        if not attempts:
            attempts = [
                attempt.model_dump()
                if hasattr(attempt, "model_dump")
                else dict(attempt)
                for attempt in (getattr(client, "all_provider_attempts", ()) or ())
            ]
        observed_mode = (
            "mock"
            if requested_mode == "mock"
            else "rules_fallback"
            if meta.get("rules_fallback_used")
            else "llm"
        )
        mode = classify_execution_mode(
            requested_mode,
            observed_mode,
            bool(meta.get("rules_fallback_used")),
        )
        call_count, failover_count = _provider_attempt_metrics(requested_mode, attempts)
        return {
            "status": "success",
            "execution_mode": mode,
            "latency_ms": (time.perf_counter() - started) * 1000.0,
            "predicted_labels": labels,
            "predicted_question_ids": {
                proposal.item_id: proposal.source_question_id for proposal in proposals
            },
            "predicted_item_ids": sorted(labels),
            "evidence_validity": evidence_valid,
            "question_link_validity": question_link_checks,
            "unsupported_checker_rejections": None,
            "retry_count": 0,
            "total_tokens": (meta.get("token_usage") or {}).get("total_tokens"),
            "input_tokens": None,
            "output_tokens": None,
            "provider_attempt_count": call_count,
            "provider_failover_count": failover_count,
            "rules_fallback_used": bool(meta.get("rules_fallback_used")),
            "provider": meta.get("provider") or getattr(client, "provider_name", None),
            "provider_chain": list(getattr(client, "provider_names", ()))
            or [meta.get("provider") or getattr(client, "provider_name", None)],
            "model": getattr(client, "extractor_model", None),
            "checker_model": getattr(client, "checker_model", None),
        }
    except Exception as exc:
        return {
            "status": "failed",
            "execution_mode": "failed",
            "latency_ms": (time.perf_counter() - started) * 1000.0,
            "predicted_labels": {},
            "predicted_question_ids": {},
            "predicted_item_ids": [],
            "evidence_validity": [],
            "question_link_validity": [],
            "unsupported_checker_rejections": None,
            "retry_count": None,
            "total_tokens": None,
            "input_tokens": None,
            "output_tokens": None,
            "provider_attempt_count": None,
            "provider_failover_count": None,
            "rules_fallback_used": False,
            "provider": getattr(client, "provider_name", None),
            "provider_chain": list(getattr(client, "provider_names", ())),
            "model": getattr(client, "extractor_model", None),
            "checker_model": getattr(client, "checker_model", None),
            "error_type": type(exc).__name__,
        }


def _reply_observation(case: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    expected_labels = dict(case.get("expected_labels") or {})
    expected_question_ids: dict[str, str | None] = {}
    question_candidates: dict[str, list[str]] = {}
    for question in case.get("questions", []):
        item_id = question.get("linked_item_id")
        if item_id and question.get("status", "open") == "open":
            question_candidates.setdefault(item_id, []).append(question["id"])
    for item_id in expected_labels:
        linked = question_candidates.get(item_id, [])
        expected_question_ids[item_id] = linked[0] if len(linked) == 1 else None
    return {
        "case_id": str(case["id"]),
        "tags": list(case.get("tags") or []),
        "status": result["status"],
        "execution_mode": result["execution_mode"],
        "candidate_item_ids": sorted(item["id"] for item in case["items"]),
        "expected_labels": expected_labels,
        "expected_question_ids": expected_question_ids,
        "expected_item_ids": sorted(expected_labels),
        "partial_item_ids": sorted(set(case.get("partial_item_ids") or [])),
        **result,
    }


def _case_counts(observations: Sequence[dict[str, Any]]) -> dict[str, int]:
    return {
        "successful": sum(item["status"] == "success" for item in observations),
        "failed": sum(item["status"] == "failed" for item in observations),
        "skipped": sum(item["status"] == "skipped" for item in observations),
        "total": len(observations),
    }


def _f1(precision: float | None, recall: float | None) -> float | None:
    if precision is None or recall is None or precision + recall == 0:
        return None
    return 2 * precision * recall / (precision + recall)


def _analysis_metrics(observations: Sequence[dict[str, Any]]) -> dict[str, Any]:
    quote_checks = [
        check
        for case in observations
        for check in case.get("quote_checks", [])
    ]
    confirmed = [
        item
        for case in observations
        for item in case.get("predictions", [])
        if item.get("is_confirmed")
    ]
    confirmed_with_quote = [item for item in confirmed if item.get("has_quote")]
    ungrounded_confirmed = sum(
        item.get("quote_valid") is False for item in confirmed_with_quote
    )
    contradiction_tp = contradiction_fp = contradiction_fn = contradiction_tn = 0
    missing_tp = missing_fp = missing_fn = 0
    missing_exact = 0
    for case in observations:
        expected_contradiction = bool(case.get("expected_contradiction"))
        actual_contradiction = bool(case.get("contradiction_detected"))
        if expected_contradiction and actual_contradiction:
            contradiction_tp += 1
        elif actual_contradiction:
            contradiction_fp += 1
        elif expected_contradiction:
            contradiction_fn += 1
        else:
            contradiction_tn += 1
        expected_missing = set(case.get("expected_missing_categories") or [])
        actual_missing = set(case.get("predicted_missing_categories") or [])
        missing_tp += len(expected_missing & actual_missing)
        missing_fp += len(actual_missing - expected_missing)
        missing_fn += len(expected_missing - actual_missing)
        missing_exact += int(expected_missing == actual_missing)

    quote_valid = sum(check.get("valid") is True for check in quote_checks)
    latency = [case["latency_ms"] for case in observations if case.get("latency_ms") is not None]
    tokens = [case["total_tokens"] for case in observations if case.get("total_tokens") is not None]
    retries = [case["retry_count"] for case in observations if case.get("retry_count") is not None]
    provider_calls = [
        case["provider_attempt_count"]
        for case in observations
        if case.get("provider_attempt_count") is not None
    ]
    failovers = [
        case["provider_failover_count"]
        for case in observations
        if case.get("provider_failover_count") is not None
    ]
    case_total = len(observations)
    completed = sum(case.get("status") == "success" for case in observations)
    unsupported_counts = [
        case["unsupported_checker_rejections"]
        for case in observations
        if case.get("unsupported_checker_rejections") is not None
    ]
    has_failed = completed != case_total
    checker_rejections_available = (
        bool(observations)
        and not has_failed
        and all(case.get("execution_mode") == "live_llm" for case in observations)
    )
    contradiction_precision = rate(
        contradiction_tp, contradiction_tp + contradiction_fp
    )
    contradiction_recall = rate(
        contradiction_tp, contradiction_tp + contradiction_fn
    )
    missing_precision = rate(missing_tp, missing_tp + missing_fp)
    missing_recall = rate(missing_tp, missing_tp + missing_fn)
    mode_counts = {
        mode: sum(case.get("execution_mode") == mode for case in observations)
        for mode in EXECUTION_MODES
    }

    return {
        "case_counts": _case_counts(observations),
        "execution_mode_counts": mode_counts,
        "quote_validity_rate": rate(quote_valid, len(quote_checks)),
        "ungrounded_confirmed_rate": rate(
            ungrounded_confirmed, len(confirmed_with_quote)
        ),
        "false_confirmed_rate": {
            "value": None,
            "numerator": None,
            "denominator": None,
            "reason": "No adjudicated per-claim semantic gold labels are present.",
        },
        "unsupported_claims_per_request": {
            "value": (
                sum(unsupported_counts) / case_total
                if checker_rejections_available and case_total
                else None
            ),
            "observed_rejections": sum(unsupported_counts) if unsupported_counts else 0,
            "denominator": case_total,
            "reason": (
                None
                if checker_rejections_available
                else "Unavailable outside complete live-LLM runs; mock/rules checkers are not semantic ground truth."
            ),
        },
        "contradiction_detection": {
            "precision": contradiction_precision,
            "recall": contradiction_recall,
            "true_positive": contradiction_tp,
            "false_positive": contradiction_fp,
            "false_negative": contradiction_fn,
            "true_negative": contradiction_tn,
            "unit": "brief-level presence/absence",
        },
        "missing_information_detection": {
            "precision": missing_precision,
            "recall": missing_recall,
            "f1": {
                "value": _f1(
                    missing_precision["value"], missing_recall["value"]
                ),
                "reason": (
                    None
                    if _f1(missing_precision["value"], missing_recall["value"]) is not None
                    else "Precision or recall has a zero denominator."
                ),
            },
            "exact_category_set_accuracy": rate(missing_exact, case_total),
            "true_positive": missing_tp,
            "false_positive": missing_fp,
            "false_negative": missing_fn,
            "gold_labels": "expected_missing_categories in the benchmark fixture",
        },
        "performance": {
            "average_latency_ms": mean(latency, case_total),
            "p50_latency_ms": nearest_rank_percentile(latency, 0.50),
            "p95_latency_ms": nearest_rank_percentile(latency, 0.95),
            "total_tokens": {
                "sum": sum(tokens) if tokens else None,
                "per_request": mean(tokens, case_total),
                "basis": "provider-reported total or mock estimate; never input/output split",
            },
            "input_tokens": None,
            "output_tokens": None,
            "llm_calls_per_request": mean(provider_calls, case_total),
            "provider_attempts_per_request": mean(provider_calls, case_total),
            "provider_failovers": sum(failovers) if failovers else None,
            "retry_rounds_per_request": mean(retries, case_total),
            "whole_request_rules_fallback_rate": rate(
                mode_counts["rules_fallback"], completed
            ),
            "estimated_cost_usd": None,
            "unavailable_reasons": {
                "llm_calls_per_request": (
                    "Counts exposed provider attempts; not all clients expose call-level instrumentation."
                    if not provider_calls or any(
                        case.get("provider_attempt_count") is None
                        for case in observations
                    )
                    else None
                ),
                "input_output_tokens": "The client interface exposes total tokens only.",
                "estimated_cost_usd": "No provider pricing data is recorded with each call.",
                "provider_failovers": (
                    None
                    if failovers
                    else "Provider attempt instrumentation is unavailable for this client."
                ),
            },
        },
    }


def _reply_metrics(observations: Sequence[dict[str, Any]]) -> dict[str, Any]:
    true_positive = false_positive = false_negative = true_negative = 0
    partial_expected = partial_covered = partial_label_correct = 0
    evidence_valid = evidence_total = 0
    valid_question_links = total_question_links = 0
    tagged: dict[str, dict[str, int]] = {}
    for case in observations:
        expected = set(case.get("expected_item_ids") or [])
        predicted = set(case.get("predicted_item_ids") or [])
        candidates = set(case.get("candidate_item_ids") or [])
        true_positive += len(expected & predicted)
        false_positive += len(predicted - expected)
        false_negative += len(expected - predicted)
        negative_candidates = candidates - expected
        true_negative += len(negative_candidates - predicted)
        labels = case.get("predicted_labels") or {}
        partial = set(case.get("partial_item_ids") or [])
        partial_expected += len(partial)
        partial_covered += len(partial & predicted)
        partial_label_correct += sum(labels.get(item_id) == "Unclear" for item_id in partial & predicted)
        evidence_valid += sum(value is True for value in case.get("evidence_validity", []))
        evidence_total += len(case.get("evidence_validity", []))
        question_link_checks = [
            value
            for value in case.get("question_link_validity", [])
            if value is not None
        ]
        valid_question_links += sum(value is True for value in question_link_checks)
        total_question_links += len(question_link_checks)
        case_correct = (
            predicted == expected
            and all(labels.get(item_id) == expected_label for item_id, expected_label in case.get("expected_labels", {}).items())
        )
        for tag in case.get("tags", []):
            bucket = tagged.setdefault(tag, {"correct": 0, "total": 0})
            bucket["correct"] += int(case_correct)
            bucket["total"] += 1

    precision = rate(true_positive, true_positive + false_positive)
    recall = rate(true_positive, true_positive + false_negative)
    return {
        "case_counts": _case_counts(observations),
        "execution_mode_counts": {
            mode: sum(case.get("execution_mode") == mode for case in observations)
            for mode in EXECUTION_MODES
        },
        "reply_matching_precision": precision,
        "reply_matching_recall": recall,
        "partial_answer_coverage": rate(partial_covered, partial_expected),
        "partial_answer_unclear_label_accuracy": rate(
            partial_label_correct, partial_covered
        ),
        "false_match_rate": rate(false_positive, false_positive + true_negative),
        "provenance_correctness": rate(evidence_valid, evidence_total),
        "requirement_link_correctness": rate(
            valid_question_links, total_question_links
        ),
        "pair_confusion": {
            "true_positive": true_positive,
            "false_positive": false_positive,
            "false_negative": false_negative,
            "true_negative": true_negative,
            "unit": "case and candidate item pair",
        },
        "tagged_case_accuracy": {
            tag: rate(value["correct"], value["total"])
            for tag, value in sorted(tagged.items())
        },
        "performance": {
            "average_latency_ms": mean(
                [case["latency_ms"] for case in observations if case.get("latency_ms") is not None],
                len(observations),
            ),
            "p50_latency_ms": nearest_rank_percentile(
                [case["latency_ms"] for case in observations if case.get("latency_ms") is not None],
                0.50,
            ),
            "p95_latency_ms": nearest_rank_percentile(
                [case["latency_ms"] for case in observations if case.get("latency_ms") is not None],
                0.95,
            ),
            "total_tokens": {
                "sum": (
                    sum(case["total_tokens"] for case in observations if case.get("total_tokens") is not None)
                    if any(case.get("total_tokens") is not None for case in observations)
                    else None
                ),
                "per_request": mean(
                    [case["total_tokens"] for case in observations if case.get("total_tokens") is not None],
                    len(observations),
                ),
                "basis": "provider-reported total or mock estimate; never input/output split",
            },
            "input_tokens": None,
            "output_tokens": None,
            "llm_calls_per_request": mean(
                [case["provider_attempt_count"] for case in observations if case.get("provider_attempt_count") is not None],
                len(observations),
            ),
            "provider_attempts_per_request": mean(
                [case["provider_attempt_count"] for case in observations if case.get("provider_attempt_count") is not None],
                len(observations),
            ),
            "provider_failovers": (
                sum(case["provider_failover_count"] for case in observations if case.get("provider_failover_count") is not None)
                if any(case.get("provider_failover_count") is not None for case in observations)
                else None
            ),
            "retry_rounds_per_request": mean(
                [case["retry_count"] for case in observations if case.get("retry_count") is not None],
                len(observations),
            ),
            "rules_fallback_rate": rate(
                sum(
                    case.get("execution_mode") == "rules_fallback"
                    for case in observations
                ),
                sum(case.get("status") == "success" for case in observations),
            ),
            "estimated_cost_usd": None,
        },
    }


def aggregate_analysis(
    observations: Sequence[dict[str, Any]],
) -> dict[str, Any]:
    """Rebuild analysis aggregates from persisted per-case observations."""
    populations = {
        mode: _analysis_metrics(
            [case for case in observations if case.get("execution_mode") == mode]
        )
        for mode in EXECUTION_MODES
    }
    return {
        "all_modes_cross_mode_only": _analysis_metrics(observations),
        "by_execution_mode": populations,
    }


def aggregate_replies(
    observations: Sequence[dict[str, Any]],
) -> dict[str, Any]:
    """Rebuild reply-matching aggregates from persisted per-case observations."""
    populations = {
        mode: _reply_metrics(
            [case for case in observations if case.get("execution_mode") == mode]
        )
        for mode in EXECUTION_MODES
    }
    return {
        "all_modes_cross_mode_only": _reply_metrics(observations),
        "by_execution_mode": populations,
    }


def _run_status(
    requested_mode: str,
    observations: Sequence[dict[str, Any]],
) -> str:
    if not observations:
        return "INVALID"
    provider_observations = [
        item
        for item in observations
        if item.get("execution_mode") in {"live_llm", "mixed"}
    ]
    live_observations = [
        item for item in observations if item.get("execution_mode") == "live_llm"
    ]
    if requested_mode == "live" and not provider_observations:
        return "INVALID"
    if any(item.get("status") != "success" for item in observations):
        return "DEGRADED" if provider_observations or requested_mode == "mock" else "INVALID"
    if requested_mode == "live" and len(live_observations) != len(observations):
        return "DEGRADED"
    return "VALID"


def run_evaluation(
    client_factory: Callable[[], BaseLLMClient] = MockLLMClient,
    mode: str = "mock",
    brief_cases: Sequence[dict[str, Any]] | None = None,
    reply_cases: Sequence[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Run the pipeline, one-extraction baseline, and reply cases using one explicit mode."""
    if mode not in SUPPORTED_MODE_ARGUMENTS:
        raise ValueError(f"mode must be one of {SUPPORTED_MODE_ARGUMENTS}.")
    if brief_cases is None or reply_cases is None:
        loaded_briefs, loaded_replies = load_datasets()
        brief_cases = loaded_briefs if brief_cases is None else brief_cases
        reply_cases = loaded_replies if reply_cases is None else reply_cases

    pipeline_cases: list[dict[str, Any]] = []
    baseline_cases: list[dict[str, Any]] = []
    reply_results: list[dict[str, Any]] = []
    for case in brief_cases:
        pipeline_cases.append(
            _analysis_observation(
                case,
                _run_pipeline_case(case, client_factory(), mode),
            )
        )
        baseline_cases.append(
            _analysis_observation(
                case,
                _run_single_call_baseline(case, client_factory(), mode),
            )
        )
    for case in reply_cases:
        reply_results.append(
            _reply_observation(case, _run_reply_case(case, client_factory(), mode))
        )

    status_observations = pipeline_cases + baseline_cases + reply_results
    status = _run_status(mode, status_observations)
    all_clients = [
        case
        for case in status_observations
        if case.get("provider") is not None
    ]
    providers = sorted(
        {
            str(provider)
            for case in all_clients
            for provider in (case.get("provider_chain") or [case["provider"]])
            if provider
        }
    )
    models = sorted(
        {
            str(case[field])
            for case in all_clients
            for field in ("model", "checker_model")
            if case.get(field)
        }
    )
    extractor_models = sorted(
        {str(case["model"]) for case in all_clients if case.get("model")}
    )
    checker_models = sorted(
        {str(case["checker_model"]) for case in all_clients if case.get("checker_model")}
    )
    git_meta = _safe_git_metadata()
    brief_ids = [str(case["id"]) for case in brief_cases]
    reply_ids = [str(case["id"]) for case in reply_cases]
    result: dict[str, Any] = {
        "benchmark_version": BENCHMARK_VERSION,
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "requested_mode": mode,
        "status": status,
        "provider": providers or ["unavailable"],
        "model": models or ["unavailable"],
        "extractor_models": extractor_models or ["unavailable"],
        "checker_models": checker_models or ["unavailable"],
        **git_meta,
        "dataset": {
            "brief_case_count": len(brief_cases),
            "reply_case_count": len(reply_cases),
            "brief_source": "backend/tests/eval_dataset.json",
            "reply_source": "backend/evaluation/reply_cases.json",
            "brief_case_ids": brief_ids,
            "reply_case_ids": reply_ids,
        },
        "single_call_baseline_definition": {
            "operation": "one public client.extract_claims(sanitised.wrapped_prompt) operation per brief",
            "prompt_and_model": "same configured client extraction prompt and model as the current pipeline",
            "shared_postprocessing": "validate_item quote/label checks and analyze_gaps_and_score",
            "excluded_steps": ["state-machine claim checker", "state-machine retries"],
            "provider_internal_repairs_or_retries": "possible; counted when client telemetry exposes them",
        },
        "case_counts": {
            "analysis_pipeline": _case_counts(pipeline_cases),
            "single_call_baseline": _case_counts(baseline_cases),
            "reply_merging": _case_counts(reply_results),
        },
        "metrics": {
            "analysis": {
                "current_multi_step": aggregate_analysis(pipeline_cases),
                "single_call_baseline": aggregate_analysis(baseline_cases),
            },
            "reply_merging": aggregate_replies(reply_results),
        },
        "per_case": {
            "analysis_pipeline": pipeline_cases,
            "single_call_baseline": baseline_cases,
            "reply_merging": reply_results,
        },
        "limitations": [
            "No statistical significance testing is claimed; this is a finite regression dataset.",
            "False Confirmed semantic rate is unavailable without adjudicated per-claim gold labels.",
            "Input/output token split and monetary cost are unavailable from current telemetry.",
            "Provider failover counts require per-operation attempt IDs; provider attempts are retained when exposed.",
            "Live execution modes distinguish provider-only output, mixed provider/rules output, and whole-request rules fallback.",
            "The backend benchmark checks proposal evidence and linked-question IDs; accepted-change persistence is frontend behavior and is not scored here.",
            "The single-call baseline uses the same public extraction operation and model configuration, then shared deterministic quote validation and gap scoring; it skips claim checking and state-machine retries. Provider-internal retries/repairs are counted when instrumentation exposes them.",
        ],
    }
    result["readme_summary"] = format_readme_summary(result)
    return result


def _metric_text(metric: dict[str, Any], percent: bool = False) -> str:
    value = metric.get("value")
    if value is None:
        return "unavailable"
    return f"{value * 100:.1f}%" if percent else f"{value:.3f}"


def format_readme_summary(result: dict[str, Any]) -> str:
    brief_n = result["dataset"]["brief_case_count"]
    reply_n = result["dataset"]["reply_case_count"]
    population = "mock" if result["requested_mode"] == "mock" else "live_llm"
    analysis = result["metrics"]["analysis"]["current_multi_step"][
        "by_execution_mode"
    ][population]
    reply = result["metrics"]["reply_merging"]["by_execution_mode"][population]
    contradiction = analysis["contradiction_detection"]
    missing = analysis["missing_information_detection"]
    return (
        f"Round 3 v{result['benchmark_version']} ({result['requested_mode']}; "
        f"{brief_n} briefs, {reply_n} replies): "
        f"brief quote validity={_metric_text(analysis['quote_validity_rate'], True)}, "
        f"contradiction P/R={_metric_text(contradiction['precision'], True)}/"
        f"{_metric_text(contradiction['recall'], True)}, "
        f"missing-info P/R={_metric_text(missing['precision'], True)}/"
        f"{_metric_text(missing['recall'], True)}, "
        f"reply matching P/R={_metric_text(reply['reply_matching_precision'], True)}/"
        f"{_metric_text(reply['reply_matching_recall'], True)}, "
        f"provenance={_metric_text(reply['provenance_correctness'], True)}. "
        "False-Confirmed semantic rate and cost are unavailable. "
        "Mock results are not live-provider performance."
    )


def format_markdown_report(result: dict[str, Any]) -> str:
    analysis = result["metrics"]["analysis"]
    reply = result["metrics"]["reply_merging"]["all_modes_cross_mode_only"]
    reply_mismatches = [
        case
        for case in result["per_case"]["reply_merging"]
        if set(case.get("expected_item_ids", []))
        != set(case.get("predicted_item_ids", []))
        or any(
            case.get("predicted_labels", {}).get(item_id) != label
            for item_id, label in case.get("expected_labels", {}).items()
        )
    ]
    lines = [
        "# BriefReady Round 3 Evaluation",
        "",
        f"- **Benchmark version:** {result['benchmark_version']}",
        f"- **Timestamp (UTC):** {result['timestamp_utc']}",
        f"- **Status:** {result['status']}",
        "- **Status meaning:** run-integrity classification only, not a quality score.",
        f"- **Requested execution mode:** {result['requested_mode']}",
        f"- **Provider(s):** {', '.join(result['provider'])}",
        f"- **Model(s):** {', '.join(result['model'])}",
        f"- **Git revision:** {result.get('git_revision') or 'unavailable'}",
        f"- **Working tree dirty:** {result.get('working_tree_dirty')}",
        f"- **Evaluation inputs SHA-256:** {result['evaluation_inputs_sha256']}",
        "",
        "## Dataset and case outcomes",
        "",
        f"- Original briefs: {result['dataset']['brief_case_count']}",
        f"- Reply-merging cases: {result['dataset']['reply_case_count']}",
        f"- Pipeline cases: {result['case_counts']['analysis_pipeline']}",
        f"- Single-call baseline cases: {result['case_counts']['single_call_baseline']}",
        f"- Reply cases: {result['case_counts']['reply_merging']}",
        "",
        "## Original brief analysis (mode-separated)",
        "",
        "| Population | Cases | Quote validity | Ungrounded Confirmed | Contradiction P/R | Missing P/R | Avg latency | P50 | P95 |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for side, side_label in (
        ("current_multi_step", "Current multi-step"),
        ("single_call_baseline", "Single-call baseline"),
    ):
        populations = analysis[side]["by_execution_mode"]
        for mode in EXECUTION_MODES:
            metrics = populations[mode]
            counts = metrics["case_counts"]
            if not counts["total"]:
                continue
            contradiction = metrics["contradiction_detection"]
            missing = metrics["missing_information_detection"]
            latency = metrics["performance"]["average_latency_ms"]["value"]
            p50 = metrics["performance"]["p50_latency_ms"]
            p95 = metrics["performance"]["p95_latency_ms"]
            lines.append(
                "| {label} / {mode} | {count} | {quote} | {ungrounded} | {cp}/{cr} | {mp}/{mr} | {avg} | {p50} | {p95} |".format(
                    label=side_label,
                    mode=mode,
                    count=counts["total"],
                    quote=_metric_text(metrics["quote_validity_rate"], True),
                    ungrounded=_metric_text(metrics["ungrounded_confirmed_rate"], True),
                    cp=_metric_text(contradiction["precision"], True),
                    cr=_metric_text(contradiction["recall"], True),
                    mp=_metric_text(missing["precision"], True),
                    mr=_metric_text(missing["recall"], True),
                    avg=f"{latency:.2f} ms" if latency is not None else "unavailable",
                    p50=f"{p50:.2f} ms" if p50 is not None else "unavailable",
                    p95=f"{p95:.2f} ms" if p95 is not None else "unavailable",
                )
            )
    lines.extend(
        [
            "",
            "## Performance and cost",
            "",
        ]
    )
    for side, side_label in (
        ("current_multi_step", "Current multi-step"),
        ("single_call_baseline", "Single-call baseline"),
    ):
        for mode, metrics in analysis[side]["by_execution_mode"].items():
            if not metrics["case_counts"]["total"]:
                continue
            perf = metrics["performance"]
            token_mean = perf["total_tokens"]["per_request"]["value"]
            calls_mean = perf["llm_calls_per_request"]["value"]
            retry_mean = perf["retry_rounds_per_request"]["value"]
            lines.append(
                f"- {side_label} / {mode}: tokens/request="
                f"{f'{token_mean:.1f}' if token_mean is not None else 'unavailable'}; "
                f"instrumented provider attempts/request="
                f"{f'{calls_mean:.2f}' if calls_mean is not None else 'unavailable'}; "
                f"retry rounds/request="
                f"{f'{retry_mean:.2f}' if retry_mean is not None else 'unavailable'}; "
                f"whole-request rules fallback="
                f"{_metric_text(perf['whole_request_rules_fallback_rate'], True)}."
            )
    lines.extend(
        [
            "- Input/output token split and dollar cost: unavailable from current telemetry.",
            "- Provider attempt counts may omit retries internal to a provider client.",
            "",
            "",
            "## Client-reply merging",
            "",
            f"- Matching precision: {_metric_text(reply['reply_matching_precision'], True)}",
            f"- Matching recall: {_metric_text(reply['reply_matching_recall'], True)}",
            f"- Partial-answer coverage: {_metric_text(reply['partial_answer_coverage'], True)}",
            f"- False-match rate: {_metric_text(reply['false_match_rate'], True)}",
            f"- Exact source-text provenance: {_metric_text(reply['provenance_correctness'], True)}",
            f"- Linked-question correctness: {_metric_text(reply['requirement_link_correctness'], True)}",
            f"- Average / P50 / P95 merge latency: {reply['performance']['average_latency_ms']['value']:.2f} / {reply['performance']['p50_latency_ms']:.2f} / {reply['performance']['p95_latency_ms']:.2f} ms"
            if all(
                reply["performance"][key] is not None
                for key in ("p50_latency_ms", "p95_latency_ms")
            )
            and reply["performance"]["average_latency_ms"]["value"] is not None
            else "- Average / P50 / P95 merge latency: unavailable",
            (
                f"- Reply total tokens/request: "
                f"{reply['performance']['total_tokens']['per_request']['value']:.1f}"
                if reply["performance"]["total_tokens"]["per_request"]["value"] is not None
                else "- Reply total tokens/request: unavailable"
            ),
            f"- Reply rules-fallback rate: {_metric_text(reply['performance']['rules_fallback_rate'], True)}",
            "- Feature cases (numbered, punctuation, relative deadlines, business days, false matches) are listed in the JSON per-case results.",
            "",
            "### Reply cases requiring review",
            "",
            "## Metric and baseline notes",
            "",
            "- Rates are fractions in JSON and percentages in this report; zero denominators are `null`/unavailable.",
            "- Quote validity means the emitted quote and offsets exactly match the sanitized input. It does not prove semantic entailment.",
            "- False Confirmed semantic rate is unavailable: the brief fixture has no adjudicated claim-level truth labels.",
            f"- Unsupported claim-checker rejections/request (live current-pipeline population): {_metric_text(analysis['current_multi_step']['by_execution_mode']['live_llm']['unsupported_claims_per_request'])}.",
            "- Unsupported claims are reported only as live checker rejections, not as gold-label accuracy; mock/rules results are not live semantic measurements.",
            "- The baseline makes one public extraction operation with the same prompt/configuration, then applies the same deterministic quote validation and gap scoring. It skips claim checking and retries; provider-internal repair/retry attempts remain in telemetry when exposed.",
            "- No significance test is performed. Do not treat latency from mock mode as provider latency or mock accuracy as live-model performance.",
            "",
            "## Reproducible summary",
            "",
            result["readme_summary"],
            "",
            "## Per-case records",
            "",
            "The adjacent JSON file stores case IDs, expected labels, predictions, provenance checks, execution mode, status, and available telemetry. It intentionally excludes input/reply text and credentials.",
            "",
            "## Known limitations",
            "",
        ]
    )
    review_heading = lines.index("### Reply cases requiring review")
    if reply_mismatches:
        review_rows = [
            f"- `{case['case_id']}`: expected {case.get('expected_item_ids', [])}; "
            f"observed {case.get('predicted_item_ids', [])}."
            for case in reply_mismatches
        ]
    else:
        review_rows = ["- None."]
    lines[review_heading + 2 : review_heading + 2] = review_rows
    lines.extend(f"- {limitation}" for limitation in result["limitations"])
    lines.append("")
    return "\n".join(lines)


def write_results(result: dict[str, Any], output_dir: Path) -> tuple[Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    stem = f"round3-{result['requested_mode']}-{stamp}"
    json_path = output_dir / f"{stem}.json"
    markdown_path = output_dir / f"{stem}.md"
    json_path.write_text(
        json.dumps(result, indent=2, ensure_ascii=False, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    markdown_path.write_text(format_markdown_report(result), encoding="utf-8")
    return json_path, markdown_path


def default_mock_client() -> BaseLLMClient:
    return MockLLMClient()
