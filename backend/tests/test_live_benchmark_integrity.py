"""Integrity tests for the live benchmark's execution-mode classification and reporting.

These tests use a scripted in-process client only; no external API calls are made.
They exercise the real ``run_benchmark``, status classification, and report helpers in
``tests/live_benchmark.py`` so a complete fallback can never masquerade as a live run.
"""

from __future__ import annotations

import os
import re
from typing import Any

import pytest

from app.llm_client import BaseLLMClient
from app.schemas import ProposedItem

# ``live_benchmark`` loads backend/.env at import time for its live skip condition.
# These integrity tests inject a scripted client, so restore the environment afterwards
# to keep the rest of the test session from inheriting live-provider settings.
_ENV_KEYS = (
    "MOCK_LLM",
    "LLM_API_KEY",
    "LLM_PROVIDER",
    "LLM_BASE_URL",
    "EXTRACTOR_MODEL",
    "CHECKER_MODEL",
)
_SAVED_ENV = {key: os.environ.get(key) for key in _ENV_KEYS}

from tests.live_benchmark import (  # noqa: E402
    BenchmarkResult,
    BenchmarkStatus,
    MIXED_MODE,
    assert_live_execution_occurred,
    classify_benchmark_status,
    format_benchmark_report,
    run_benchmark,
)

for _key, _value in _SAVED_ENV.items():
    if _value is None:
        os.environ.pop(_key, None)
    else:
        os.environ[_key] = _value

DATASET_TEXT = (
    "We need a 5-page Shopify storefront. "
    "Budget is 4,500 dollars. Target launch is October 18."
)
BUDGET_QUOTE_RX = re.compile(r"Budget is [\d,]+ dollars")


class ScriptedLLMClient(BaseLLMClient):
    """Deterministic stand-in for a live provider; never performs network I/O."""

    provider_name = "scripted_provider"
    extractor_model = "scripted-extractor"
    checker_model = "scripted-checker"

    def __init__(self, behaviours: list[str]) -> None:
        self.api_key = "sk-test-secret-never-report"
        self._behaviours = list(behaviours)
        self._call_index = 0

    def _next_behaviour(self) -> str:
        if self._call_index >= len(self._behaviours):
            raise AssertionError("ScriptedLLMClient received more calls than scripted behaviours.")
        behaviour = self._behaviours[self._call_index]
        self._call_index += 1
        return behaviour

    def extract_claims(self, wrapped_prompt: str) -> tuple[list[ProposedItem], int]:
        behaviour = self._next_behaviour()
        if behaviour == "fallback":
            raise RuntimeError("simulated provider outage: PRIVATE_PROVIDER_ERROR_DETAIL")

        if behaviour == "zero_confirmed":
            return (
                [
                    ProposedItem(
                        id="llm-missing",
                        label="Missing",
                        category="Content",
                        text="Content requirements were not specified.",
                        quote=None,
                        reason="Not stated in the client request.",
                    )
                ],
                12,
            )

        match = BUDGET_QUOTE_RX.search(wrapped_prompt)
        if match is None:
            raise AssertionError("Test dataset text did not contain the scripted budget quote.")
        quote = match.group(0)
        return (
            [
                ProposedItem(
                    id="llm-budget",
                    label="Confirmed",
                    category="Budget",
                    text=quote,
                    quote=quote,
                    reason="Budget stated verbatim.",
                )
            ],
            12,
        )

    def retry_failed_items(
        self,
        wrapped_prompt: str,
        failed_items: list[tuple[ProposedItem, list[str]]],
    ) -> tuple[list[ProposedItem], int]:
        return [item for item, _codes in failed_items], 5

    def check_claim(self, quote: str, claim: str) -> tuple[bool, int]:
        return True, 5

    def extract_reply_updates(
        self,
        open_items: list[Any],
        wrapped_reply: str,
        sentences: list[Any],
        questions: list[Any] | None = None,
    ) -> tuple[list[dict[str, Any]], int]:
        return [], 0


def _dataset(size: int = 5) -> list[dict[str, Any]]:
    return [
        {
            "id": f"case-{index:02d}",
            "text": DATASET_TEXT,
            "expected_vague_or_relative": False,
            "expected_missing_categories": [],
        }
        for index in range(1, size + 1)
    ]


def _result(behaviours: list[str]) -> BenchmarkResult:
    return run_benchmark(_dataset(), ScriptedLLMClient(behaviours))


# --- Scenario A: complete fallback -------------------------------------------------


def test_all_fallback_cases_are_invalid_and_fail_the_run() -> None:
    result = _result(["fallback"] * 5)

    assert result.total_cases == 5
    assert result.llm_backed_cases == 0
    assert result.fallback_cases == 5
    assert result.other_execution_cases == 0
    assert result.status is BenchmarkStatus.INVALID

    # Fallback metrics exist but must live in their own population, never the LLM one.
    assert result.llm_metrics.cases == 0
    assert result.llm_metrics.total_confirmed == 0
    assert result.fallback_metrics.cases == 5
    assert result.fallback_metrics.total_confirmed > 0
    assert all(case.mode == "rules_fallback" for case in result.cases)
    assert all(case.fallback_reason for case in result.cases)
    assert all("RuntimeError" in (case.fallback_reason or "") for case in result.cases)

    report = format_benchmark_report(result)
    assert "status=INVALID" in report
    assert "no live LLM evaluation occurred" in report
    assert "LLM-backed: no cases" in report
    assert "Rules fallback (deterministic) (5 cases)" in report
    assert "Fallback reasons: RuntimeError" in report
    assert "PRIVATE_PROVIDER_ERROR_DETAIL" not in report
    assert "simulated provider outage" not in report
    # The process must not exit successfully when every case fell back.
    with pytest.raises(AssertionError, match="INVALID live benchmark"):
        assert_live_execution_occurred(result)


# --- Scenario B: partial fallback --------------------------------------------------


def test_partial_fallback_is_degraded_and_keeps_metrics_separate() -> None:
    result = _result(
        ["confirmed", "confirmed", "zero_confirmed", "fallback", "fallback"]
    )

    assert result.llm_backed_cases == 3
    assert result.fallback_cases == 2
    assert result.other_execution_cases == 0
    assert result.status is BenchmarkStatus.DEGRADED

    # LLM population only contains the 3 LLM-backed cases (2 Confirmed, 1 zero-Confirmed).
    assert result.llm_metrics.cases == 3
    assert result.llm_metrics.total_confirmed == 2
    # Fallback population is reported separately and is non-empty.
    assert result.fallback_metrics.cases == 2
    assert result.fallback_metrics.total_confirmed > 0

    # The cross-mode line is an explicit sum used only for the safety invariant,
    # never attributed to live LLM performance.
    assert result.all_metrics.total_confirmed == (
        result.llm_metrics.total_confirmed + result.fallback_metrics.total_confirmed
    )

    report = format_benchmark_report(result)
    assert "status=DEGRADED" in report
    assert "LLM-backed=3" in report
    assert "rules_fallback=2" in report
    assert "LLM-backed (3 cases)" in report
    assert "Rules fallback (deterministic) (2 cases)" in report
    assert "must not be read as a single provider-only result" in report

    # DEGRADED is reported loudly but is not treated as a complete-fallback failure.
    assert_live_execution_occurred(result)


# --- Scenario C: all cases LLM-backed ----------------------------------------------


def test_all_llm_cases_are_valid() -> None:
    result = _result(
        ["confirmed", "confirmed", "zero_confirmed", "zero_confirmed", "zero_confirmed"]
    )

    assert result.llm_backed_cases == 5
    assert result.fallback_cases == 0
    assert result.other_execution_cases == 0
    assert result.status is BenchmarkStatus.VALID
    assert all(case.mode == "llm" for case in result.cases)
    assert result.llm_metrics.cases == 5
    assert result.llm_metrics.total_confirmed == 2
    assert result.llm_metrics.ungrounded_confirmed == 0
    assert result.llm_metrics.ungrounded_rate == 0.0
    assert result.fallback_metrics.cases == 0

    report = format_benchmark_report(result)
    assert "status=VALID" in report
    assert "LLM-backed=5" in report
    assert "rules_fallback=0" in report
    assert_live_execution_occurred(result)


def test_zero_confirmed_llm_response_is_still_llm_backed() -> None:
    """A legitimate LLM response with zero Confirmed items must not be read as fallback."""
    result = _result(["zero_confirmed"] * 5)

    assert result.status is BenchmarkStatus.VALID
    assert result.llm_backed_cases == 5
    assert result.fallback_cases == 0
    assert all(case.mode == "llm" for case in result.cases)

    # No Confirmed items -> the rate is not applicable, not a misleading 0% or 100%.
    assert result.llm_metrics.total_confirmed == 0
    assert result.llm_metrics.ungrounded_rate is None
    assert "0 Confirmed" in format_benchmark_report(result)
    assert "n/a" in format_benchmark_report(result)


# --- Status semantics and provider-neutral reporting -------------------------------


@pytest.mark.parametrize(
    ("total", "llm_backed", "expected"),
    [
        (0, 0, BenchmarkStatus.INVALID),
        (5, 0, BenchmarkStatus.INVALID),
        (5, 1, BenchmarkStatus.DEGRADED),
        (5, 3, BenchmarkStatus.DEGRADED),
        (5, 4, BenchmarkStatus.DEGRADED),
        (5, 5, BenchmarkStatus.VALID),
    ],
)
def test_status_classification_uses_execution_counts(
    total: int, llm_backed: int, expected: BenchmarkStatus
) -> None:
    assert classify_benchmark_status(total, llm_backed) is expected


@pytest.mark.parametrize(("total", "llm_backed"), [(-1, 0), (0, 1), (5, 6)])
def test_status_classification_rejects_impossible_counts(
    total: int, llm_backed: int
) -> None:
    with pytest.raises(ValueError):
        classify_benchmark_status(total, llm_backed)


def test_report_is_provider_neutral_and_does_not_expose_credentials() -> None:
    result = _result(["confirmed"] * 5)
    report = format_benchmark_report(result)

    assert "Live LLM Benchmark" in report
    assert "NIM" not in report
    assert "NVIDIA" not in report
    assert "provider=scripted_provider" in report
    assert "extractor=scripted-extractor" in report
    assert "checker=scripted-checker" in report
    assert "sk-test-secret-never-report" not in report


def test_mixed_provider_and_rules_output_is_reported_separately() -> None:
    class MixedLLMClient(ScriptedLLMClient):
        provider_name = "openai_compatible"

    result = run_benchmark(_dataset(1), MixedLLMClient(["confirmed"]))

    assert result.status is BenchmarkStatus.DEGRADED
    assert result.llm_backed_cases == 0
    assert result.mixed_cases == 1
    assert result.fallback_cases == 0
    assert result.other_execution_cases == 0
    assert result.cases[0].mode == MIXED_MODE
    assert result.mixed_metrics.cases == 1
    assert result.llm_metrics.cases == 0
    assert "mixed_provider_rules=1" in format_benchmark_report(result)
