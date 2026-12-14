"""Provider-agnostic live LLM benchmark with explicit execution-integrity status.

Execution mode comes from ``VerificationRunResult.mode`` (see ``app/state_machine.py``):

- ``"llm"``            -> the configured (non-mock) provider's extraction call succeeded.
- ``"mixed"``          -> provider extraction succeeded and deterministic rules supplemented it.
- ``"rules_fallback"`` -> extraction raised, or returned no claims and deterministic
  rules supplied the items.
- ``"mock"``           -> offline mock provider, never a live evaluation.

``Confirmed`` counts are never used to infer execution mode: a genuine LLM response may
legitimately contain zero ``Confirmed`` requirements.

Status semantics (counts are over the sampled cases):

- ``VALID``: every sampled case was LLM-backed (``mode == "llm"``). Reported metrics
  describe live LLM-backed execution.
- ``DEGRADED``: at least one case was LLM-backed and at least one was not. LLM-backed
  and mixed/fallback metrics are reported separately, never combined into a single
  "provider-only" figure. A run containing only mixed cases is DEGRADED.
- ``INVALID``: no provider-backed extraction result occurred (or the dataset was empty).
  The benchmark fails so deterministic fallback cannot masquerade as provider output.

Exit-code behaviour: ``INVALID`` raises an assertion failure (non-zero pytest exit).
``DEGRADED`` and ``VALID`` pass, but ``DEGRADED`` is labelled explicitly in the report.

Scope note: ``mode`` records the actual extraction source. Mixed provider/rules cases are kept out
of the pure LLM-backed population. An individual claim-check exception may still be
classified in diagnostics as a checker failure.

Skips cleanly if ``MOCK_LLM=true`` or ``LLM_API_KEY`` is unset.
"""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any, Sequence

import pytest
from dotenv import load_dotenv

from app.gap_finder import analyze_gaps_and_score
from app.llm_client import BaseLLMClient, get_llm_client, is_mock_mode
from app.sanitiser import sanitise_input
from app.state_machine import run_verification_pipeline
from app.validators import find_relative_dates, find_vague_terms

load_dotenv(Path(__file__).resolve().parent.parent / ".env")
DATASET_PATH = Path(__file__).resolve().parent / "eval_dataset.json"

LLM_MODE = "llm"
MIXED_MODE = "mixed"
FALLBACK_MODE = "rules_fallback"


class BenchmarkStatus(str, Enum):
    """Overall integrity classification for a live benchmark run."""

    VALID = "VALID"
    DEGRADED = "DEGRADED"
    INVALID = "INVALID"


def classify_benchmark_status(
    total_cases: int, llm_backed_cases: int, mixed_cases: int = 0
) -> BenchmarkStatus:
    """Classify a run from actual execution metadata only (never from Confirmed counts)."""
    if (
        total_cases < 0
        or llm_backed_cases < 0
        or mixed_cases < 0
        or llm_backed_cases + mixed_cases > total_cases
    ):
        raise ValueError(
            f"Invalid case counts: total={total_cases}, llm_backed={llm_backed_cases}, "
            f"mixed={mixed_cases}"
        )
    if total_cases == 0 or llm_backed_cases + mixed_cases == 0:
        return BenchmarkStatus.INVALID
    if llm_backed_cases == total_cases:
        return BenchmarkStatus.VALID
    return BenchmarkStatus.DEGRADED


@dataclass
class BenchmarkMetrics:
    """Evaluation metrics for one execution-mode population or one case."""

    cases: int = 0
    total_confirmed: int = 0
    ungrounded_confirmed: int = 0
    vague_expected: int = 0
    vague_recalled: int = 0
    missing_expected_total: int = 0
    missing_matched_total: int = 0
    latencies_ms: list[float] = field(default_factory=list)

    def merge(self, other: "BenchmarkMetrics") -> None:
        """Aggregate another metrics bucket into this one."""
        self.cases += other.cases
        self.total_confirmed += other.total_confirmed
        self.ungrounded_confirmed += other.ungrounded_confirmed
        self.vague_expected += other.vague_expected
        self.vague_recalled += other.vague_recalled
        self.missing_expected_total += other.missing_expected_total
        self.missing_matched_total += other.missing_matched_total
        self.latencies_ms.extend(other.latencies_ms)

    @property
    def ungrounded_rate(self) -> float | None:
        """Percentage of Confirmed items without verified offsets; None when nothing was Confirmed."""
        if self.total_confirmed == 0:
            return None
        return (self.ungrounded_confirmed / self.total_confirmed) * 100.0

    @property
    def vague_recall(self) -> float | None:
        """Vague/relative recall percentage; None when no case expected vague phrasing."""
        if self.vague_expected == 0:
            return None
        return (self.vague_recalled / self.vague_expected) * 100.0

    @property
    def missing_accuracy(self) -> float | None:
        """Missing-slot accuracy percentage; None when no missing slots were expected."""
        if self.missing_expected_total == 0:
            return None
        return (self.missing_matched_total / self.missing_expected_total) * 100.0

    @property
    def p95_latency_ms(self) -> float | None:
        """Nearest-rank p95 latency for this population; None when it has no cases."""
        if not self.latencies_ms:
            return None
        ordered = sorted(self.latencies_ms)
        return ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))]


@dataclass(frozen=True)
class CaseBenchmarkResult:
    """Per-case execution mode plus metrics, used to keep populations separate."""

    case_id: str
    mode: str
    fallback_reason: str | None
    metrics: BenchmarkMetrics


@dataclass
class BenchmarkResult:
    """Full live benchmark result with mode-separated metrics and an integrity status."""

    cases: list[CaseBenchmarkResult]
    provider: str
    extractor_model: str
    checker_model: str
    status: BenchmarkStatus

    @property
    def total_cases(self) -> int:
        return len(self.cases)

    @property
    def llm_backed_cases(self) -> int:
        return sum(1 for case in self.cases if case.mode == LLM_MODE)

    @property
    def fallback_cases(self) -> int:
        return sum(1 for case in self.cases if case.mode == FALLBACK_MODE)

    @property
    def mixed_cases(self) -> int:
        return sum(1 for case in self.cases if case.mode == MIXED_MODE)

    @property
    def other_execution_cases(self) -> int:
        return (
            self.total_cases
            - self.llm_backed_cases
            - self.mixed_cases
            - self.fallback_cases
        )

    def _metrics_for(self, modes: frozenset[str] | None) -> BenchmarkMetrics:
        combined = BenchmarkMetrics()
        for case in self.cases:
            if modes is None or case.mode in modes:
                combined.merge(case.metrics)
        return combined

    @property
    def llm_metrics(self) -> BenchmarkMetrics:
        return self._metrics_for(frozenset({LLM_MODE}))

    @property
    def fallback_metrics(self) -> BenchmarkMetrics:
        return self._metrics_for(frozenset({FALLBACK_MODE}))

    @property
    def mixed_metrics(self) -> BenchmarkMetrics:
        return self._metrics_for(frozenset({MIXED_MODE}))

    @property
    def other_metrics(self) -> BenchmarkMetrics:
        known = frozenset({LLM_MODE, MIXED_MODE, FALLBACK_MODE})
        combined = BenchmarkMetrics()
        for case in self.cases:
            if case.mode not in known:
                combined.merge(case.metrics)
        return combined

    @property
    def all_metrics(self) -> BenchmarkMetrics:
        """All cases combined; only valid as a cross-mode safety invariant."""
        return self._metrics_for(None)


def _case_metrics(
    case: dict[str, Any],
    items: Sequence[Any],
    clean_text: str,
    latency_ms: float,
) -> BenchmarkMetrics:
    """Compute metric deltas for a single case (same criteria as the offline benchmark)."""
    metrics = BenchmarkMetrics(cases=1, latencies_ms=[latency_ms])

    for item in items:
        if item.label != "Confirmed":
            continue
        metrics.total_confirmed += 1
        if (
            not item.quote
            or item.start_offset is None
            or item.end_offset is None
            or clean_text[item.start_offset : item.end_offset] != item.quote
        ):
            metrics.ungrounded_confirmed += 1

    if case.get("expected_vague_or_relative"):
        metrics.vague_expected += 1
        if any(i.label == "Unclear" for i in items) or bool(
            find_vague_terms(clean_text) or find_relative_dates(clean_text)
        ):
            metrics.vague_recalled += 1

    expected_missing = set(case.get("expected_missing_categories", []) or [])
    if expected_missing:
        actual_missing = {i.category for i in items if i.label == "Missing"}
        metrics.missing_expected_total += len(expected_missing)
        metrics.missing_matched_total += len(expected_missing & actual_missing)

    return metrics


def run_benchmark(
    dataset: Sequence[dict[str, Any]],
    llm_client: BaseLLMClient,
    max_time_seconds: float = 40.0,
) -> BenchmarkResult:
    """Execute the dataset and return mode-separated metrics with an integrity status."""
    cases: list[CaseBenchmarkResult] = []

    for index, case in enumerate(dataset, start=1):
        case_id = str(case.get("id") or f"case-{index}")
        t0 = time.perf_counter()
        sanitised = sanitise_input(str(case["text"]))
        verification = run_verification_pipeline(
            sanitised,
            llm_client,
            request_id=case_id,
            max_time_seconds=max_time_seconds,
        )
        gap = analyze_gaps_and_score(
            verified_items=verification.verified_items,
            clean_text=sanitised.clean_text,
            total_proposed_quotes=verification.total_proposed_quotes,
            rejected_count=len(verification.rejected_claims),
            retry_rounds=verification.telemetry.retry_rounds,
        )
        latency_ms = (time.perf_counter() - t0) * 1000.0
        cases.append(
            CaseBenchmarkResult(
                case_id=case_id,
                mode=verification.mode,
                fallback_reason=verification.fallback_reason,
                metrics=_case_metrics(case, gap.items, sanitised.clean_text, latency_ms),
            )
        )

    result = BenchmarkResult(
        cases=cases,
        provider=str(getattr(llm_client, "provider_name", "unknown")),
        extractor_model=str(getattr(llm_client, "extractor_model", "") or "unknown"),
        checker_model=str(getattr(llm_client, "checker_model", "") or "unknown"),
        status=BenchmarkStatus.INVALID,  # replaced below once counts are known
    )
    result.status = classify_benchmark_status(
        result.total_cases, result.llm_backed_cases, result.mixed_cases
    )
    return result


def _format_pct(value: float | None) -> str:
    return "n/a" if value is None else f"{value:.1f}%"


def _format_ms(value: float | None) -> str:
    return "n/a" if value is None else f"{value:.1f}ms"


def _format_metrics(label: str, metrics: BenchmarkMetrics) -> str:
    count = metrics.cases
    if count == 0:
        return f"  {label}: no cases; metrics not applicable."

    plural = "case" if count == 1 else "cases"
    ungrounded = f"{metrics.ungrounded_confirmed} ({_format_pct(metrics.ungrounded_rate)}"
    if metrics.total_confirmed == 0:
        ungrounded += "; 0 Confirmed"
    ungrounded += ")"

    missing = _format_pct(metrics.missing_accuracy)
    if metrics.missing_expected_total == 0:
        missing += " (0 expected)"

    vague = _format_pct(metrics.vague_recall)
    if metrics.vague_expected == 0:
        vague += " (0 expected)"

    return (
        f"  {label} ({count} {plural}): "
        f"Confirmed={metrics.total_confirmed}, "
        f"Ungrounded Confirmed={ungrounded}, "
        f"Vague-term recall={vague}, "
        f"Missing-slot accuracy={missing}, "
        f"p95={_format_ms(metrics.p95_latency_ms)}"
    )


def format_benchmark_report(result: BenchmarkResult) -> str:
    """Render a provider-neutral report that never presents fallback data as live LLM data."""
    lines = [
        (
            f"[Live LLM Benchmark {result.total_cases} cases] status={result.status.value} "
            f"provider={result.provider} extractor={result.extractor_model} "
            f"checker={result.checker_model}"
        ),
        (
            f"  Execution: LLM-backed={result.llm_backed_cases}, "
            f"mixed_provider_rules={result.mixed_cases}, "
            f"rules_fallback={result.fallback_cases}, "
            f"other={result.other_execution_cases} of {result.total_cases}"
        ),
    ]

    if result.status is BenchmarkStatus.INVALID:
        lines.append(
            "  INVALID: no live LLM evaluation occurred; no case was LLM-backed. "
            "The fallback/deterministic metrics below are NOT live LLM performance."
        )
    elif result.status is BenchmarkStatus.DEGRADED:
        lines.append(
            f"  DEGRADED: {result.llm_backed_cases} provider-only and {result.mixed_cases} "
            f"mixed cases of {result.total_cases}. Population metrics are reported separately "
            "below and must not be read as a single provider-only result."
        )
    else:
        lines.append(
            f"  VALID: all {result.total_cases} cases were LLM-backed; metrics below describe "
            "live LLM-backed execution."
        )

    lines.append(_format_metrics("LLM-backed", result.llm_metrics))
    lines.append(_format_metrics("Mixed provider + rules", result.mixed_metrics))
    lines.append(_format_metrics("Rules fallback (deterministic)", result.fallback_metrics))
    if result.other_execution_cases:
        lines.append(_format_metrics("Other execution modes", result.other_metrics))

    fallback_reasons = sorted(
        {
            case.fallback_reason[:160]
            for case in result.cases
            if case.mode == FALLBACK_MODE and case.fallback_reason
        }
    )
    if fallback_reasons:
        lines.append("  Fallback reasons: " + " | ".join(fallback_reasons))

    lines.append(
        _format_metrics(
            "All modes (cross-mode safety invariant only; never a live LLM metric)",
            result.all_metrics,
        )
    )
    return "\n".join(lines)


def assert_live_execution_occurred(result: BenchmarkResult) -> None:
    """Fail the run when no provider-backed output occurred, so fallback cannot look live."""
    if result.status is BenchmarkStatus.INVALID:
        raise AssertionError(
            f"INVALID live benchmark: 0 of {result.total_cases} cases had provider-backed output "
            f"({result.fallback_cases} rules_fallback, "
            f"{result.other_execution_cases} other). No provider-backed evaluation occurred; "
            "deterministic fallback metrics must not be reported as live provider performance."
        )


@pytest.mark.skipif(
    is_mock_mode() or not os.getenv("LLM_API_KEY", "").strip(),
    reason="Requires live LLM credentials (MOCK_LLM=false and LLM_API_KEY set).",
)
def test_live_llm_benchmark_sample() -> None:
    """Run benchmark cases against the configured live provider and require LLM-backed execution."""
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))[:5]
    result = run_benchmark(dataset, get_llm_client())

    print("\n" + format_benchmark_report(result))

    assert_live_execution_occurred(result)
    assert result.total_cases == len(dataset)
    # Preserved correctness criterion: no Confirmed item may be ungrounded in any mode.
    assert result.all_metrics.ungrounded_confirmed == 0
    if result.llm_backed_cases:
        assert result.llm_metrics.ungrounded_confirmed == 0
