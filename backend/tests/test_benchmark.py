"""Integrity tests for the reproducible Round 3 evaluation."""

from __future__ import annotations

from typing import Any

from app.llm_client import MockLLMClient
from app.schemas import ProposedItem
from evaluation.runner import (
    _case_counts,
    _provider_attempt_metrics,
    _run_single_call_baseline,
    aggregate_analysis,
    aggregate_replies,
    classify_execution_mode,
    load_datasets,
    nearest_rank_percentile,
    rate,
    run_evaluation,
)
from evaluation.runner import format_markdown_report


def test_rates_and_percentiles_handle_empty_denominators() -> None:
    assert rate(0, 0) == {"value": None, "numerator": 0, "denominator": 0}
    assert rate(1, 0)["value"] is None
    assert nearest_rank_percentile([], 0.95) is None
    assert nearest_rank_percentile([8.0, 2.0, 4.0, 6.0], 0.50) == 4.0
    assert nearest_rank_percentile([8.0, 2.0, 4.0, 6.0], 0.95) == 8.0


def test_empty_datasets_are_invalid_not_perfect_scores() -> None:
    result = run_evaluation(
        client_factory=MockLLMClient,
        mode="mock",
        brief_cases=[],
        reply_cases=[],
    )

    assert result["status"] == "INVALID"
    metrics = result["metrics"]["analysis"]["current_multi_step"][
        "all_modes_cross_mode_only"
    ]
    assert metrics["case_counts"]["total"] == 0
    assert metrics["quote_validity_rate"]["value"] is None
    assert metrics["contradiction_detection"]["precision"]["value"] is None
    assert result["metrics"]["reply_merging"]["all_modes_cross_mode_only"][
        "reply_matching_precision"
    ]["value"] is None


def test_failed_and_skipped_cases_stay_in_case_counts_and_recall_denominators() -> None:
    observations = [
        {
            "case_id": "failed-positive",
            "status": "failed",
            "execution_mode": "failed",
            "expected_contradiction": True,
            "contradiction_detected": False,
            "expected_missing_categories": ["Budget"],
            "predicted_missing_categories": [],
            "predictions": [],
            "quote_checks": [],
        },
        {
            "case_id": "skipped-negative",
            "status": "skipped",
            "execution_mode": "skipped",
            "expected_contradiction": False,
            "contradiction_detected": False,
            "expected_missing_categories": [],
            "predicted_missing_categories": [],
            "predictions": [],
            "quote_checks": [],
        },
    ]
    metrics = aggregate_analysis(observations)["all_modes_cross_mode_only"]

    assert _case_counts(observations) == {
        "successful": 0,
        "failed": 1,
        "skipped": 1,
        "total": 2,
    }
    assert metrics["contradiction_detection"]["recall"] == {
        "value": 0.0,
        "numerator": 0,
        "denominator": 1,
    }
    assert metrics["missing_information_detection"]["recall"]["value"] == 0.0


def test_reply_metric_calculations_use_expected_and_candidate_pair_denominators() -> None:
    metrics = aggregate_replies(
        [
            {
                "case_id": "confusion",
                "status": "success",
                "execution_mode": "mock",
                "expected_item_ids": ["right"],
                "predicted_item_ids": ["right", "wrong"],
                "candidate_item_ids": ["right", "wrong", "missed-negative"],
                "expected_labels": {"right": "Unclear"},
                "predicted_labels": {"right": "Unclear", "wrong": "Confirmed"},
                "partial_item_ids": ["right"],
                "evidence_validity": [True, False],
                "tags": ["partial"],
                "latency_ms": 1.0,
                "total_tokens": 0,
                "provider_attempt_count": 0,
                "provider_failover_count": 0,
                "retry_count": 0,
            }
        ]
    )["all_modes_cross_mode_only"]

    assert metrics["reply_matching_precision"] == {
        "value": 0.5,
        "numerator": 1,
        "denominator": 2,
    }
    assert metrics["reply_matching_recall"]["value"] == 1.0
    assert metrics["false_match_rate"]["value"] == 0.5
    assert metrics["partial_answer_coverage"]["value"] == 1.0
    assert metrics["partial_answer_unclear_label_accuracy"]["value"] == 1.0
    assert metrics["provenance_correctness"] == {
        "value": 0.5,
        "numerator": 1,
        "denominator": 2,
    }


def test_execution_modes_never_promote_mock_or_rules_fallback_to_live() -> None:
    assert classify_execution_mode("mock", "llm") == "mock"
    assert classify_execution_mode("mock", "rules_fallback") == "rules_fallback"
    assert classify_execution_mode("live", "mock") == "mock"
    assert classify_execution_mode("live", "rules_fallback") == "rules_fallback"
    assert classify_execution_mode("live", "llm") == "live_llm"
    assert classify_execution_mode("live", "mixed") == "mixed"
    assert classify_execution_mode("live", "llm", rules_fallback_used=True) == "rules_fallback"


def test_provider_attempt_metrics_report_only_observed_attempts() -> None:
    attempts = [
        {"operation": "extract_claims", "provider": "primary", "outcome": "timeout"},
        {"operation": "extract_claims", "provider": "secondary", "outcome": "success"},
    ]

    assert _provider_attempt_metrics("live", attempts) == (2, 1)
    assert _provider_attempt_metrics("live", None) == (None, None)
    assert _provider_attempt_metrics("mock", None) == (0, 0)


def test_provider_failure_is_reported_as_rules_fallback_not_live() -> None:
    class FallbackClient(MockLLMClient):
        provider_name = "openai_compatible"

        def extract_claims(self, wrapped_prompt: str) -> tuple[list[ProposedItem], int]:
            raise RuntimeError("scripted provider unavailable")

        def extract_reply_updates(
            self,
            open_items: list[Any],
            wrapped_reply: str,
            sentences: list[Any],
            questions: list[Any] | None = None,
        ) -> tuple[list[dict[str, Any]], int]:
            raise RuntimeError("scripted provider unavailable")

    briefs, replies = load_datasets()
    result = run_evaluation(
        client_factory=FallbackClient,
        mode="live",
        brief_cases=briefs[:1],
        reply_cases=replies[:1],
    )

    assert result["status"] == "INVALID"
    assert result["per_case"]["analysis_pipeline"][0]["execution_mode"] == "rules_fallback"
    assert result["per_case"]["single_call_baseline"][0]["status"] == "failed"
    assert result["per_case"]["reply_merging"][0]["execution_mode"] == "rules_fallback"
    assert (
        result["metrics"]["analysis"]["current_multi_step"]["by_execution_mode"][
            "live_llm"
        ]["case_counts"]["total"]
        == 0
    )


def test_single_call_baseline_calls_extractor_once_and_skips_checker_and_retries() -> None:
    class CountingClient(MockLLMClient):
        def __init__(self) -> None:
            super().__init__()
            self.extract_calls = 0
            self.check_calls = 0
            self.retry_calls = 0

        def extract_claims(self, wrapped_prompt: str) -> tuple[list[ProposedItem], int]:
            self.extract_calls += 1
            return super().extract_claims(wrapped_prompt)

        def check_claim(self, quote: str, claim: str) -> tuple[bool, int]:
            self.check_calls += 1
            return super().check_claim(quote, claim)

        def retry_failed_items(
            self,
            wrapped_prompt: str,
            failed_items: list[tuple[ProposedItem, list[str]]],
        ) -> tuple[list[ProposedItem], int]:
            self.retry_calls += 1
            return super().retry_failed_items(wrapped_prompt, failed_items)

    client = CountingClient()
    result = _run_single_call_baseline(
        {
            "id": "baseline-one-call",
            "text": "The project budget is $4,500.",
        },
        client,
        "mock",
    )

    assert result["status"] == "success"
    assert result["execution_mode"] == "mock"
    assert client.extract_calls == 1
    assert client.check_calls == 0
    assert client.retry_calls == 0


def test_aggregates_are_reproducible_from_saved_per_case_records() -> None:
    briefs, replies = load_datasets()
    result = run_evaluation(
        client_factory=MockLLMClient,
        mode="mock",
        brief_cases=briefs[:3],
        reply_cases=replies[:3],
    )
    saved = result["per_case"]

    assert result["metrics"]["analysis"]["current_multi_step"] == aggregate_analysis(
        saved["analysis_pipeline"]
    )
    assert result["metrics"]["analysis"]["single_call_baseline"] == aggregate_analysis(
        saved["single_call_baseline"]
    )
    assert result["metrics"]["reply_merging"] == aggregate_replies(
        saved["reply_merging"]
    )


def test_greennest_and_reply_regressions_are_included_and_scored() -> None:
    result = run_evaluation(client_factory=MockLLMClient, mode="mock")
    cases = {
        case["case_id"]: case for case in result["per_case"]["reply_merging"]
    }

    assert result["dataset"]["brief_case_count"] == 18
    assert result["dataset"]["reply_case_count"] >= 10
    assert cases["greennest-mobile-2-5s"]["predicted_labels"] == {
        "gn-mobile": "Confirmed"
    }
    assert cases["greennest-mobile-2-5s"]["predicted_question_ids"] == {
        "gn-mobile": "q-mobile"
    }
    assert cases["greennest-kickoff-business-days"]["predicted_labels"] == {
        "gn-kickoff": "Unclear"
    }
    assert cases["greennest-kickoff-business-days"]["predicted_question_ids"] == {
        "gn-kickoff": "q-kickoff"
    }
    assert cases["greennest-unrelated-figma-date"]["predicted_item_ids"] == []
    assert cases["numbered-answers-out-of-order"]["predicted_labels"] == {
        "site-pages": "Confirmed",
        "content-owner": "Unclear",
    }
    assert cases["business-days-first-draft-delivery"]["predicted_labels"] == {
        "delivery": "Unclear"
    }
    assert cases["similar-word-speed-is-not-premium"]["predicted_item_ids"] == ["fast"]
    assert cases["greennest-mobile-2-5s"]["evidence_validity"] == [True]


def test_mock_report_never_claims_live_checker_accuracy_or_false_confirmed_rate() -> None:
    result = run_evaluation(
        client_factory=MockLLMClient,
        mode="mock",
        brief_cases=load_datasets()[0][:1],
        reply_cases=[],
    )
    metrics = result["metrics"]["analysis"]["current_multi_step"][
        "by_execution_mode"
    ]["mock"]

    assert result["requested_mode"] == "mock"
    assert result["provider"] == ["mock"]
    assert metrics["false_confirmed_rate"]["value"] is None
    assert metrics["unsupported_claims_per_request"]["value"] is None
    assert metrics["performance"]["input_tokens"] is None
    assert metrics["performance"]["output_tokens"] is None
    assert metrics["performance"]["estimated_cost_usd"] is None
    report = format_markdown_report(result)
    assert "run-integrity classification only" in report
    assert "Mock results are not live-provider performance" in report


def test_reports_do_not_copy_input_or_reply_text() -> None:
    private_text = "Synthetic input must never be copied into report output."
    private_reply = "Synthetic reply must never be copied into report output."
    result = run_evaluation(
        client_factory=MockLLMClient,
        mode="mock",
        brief_cases=[{"id": "redaction-check", "text": private_text}],
        reply_cases=[
            {
                "id": "reply-redaction-check",
                "tags": [],
                "items": [
                    {
                        "id": "content",
                        "label": "Missing",
                        "category": "Content",
                        "text": "Missing",
                    }
                ],
                "questions": [],
                "reply": private_reply,
                "expected_labels": {},
                "partial_item_ids": [],
            }
        ],
    )
    serialized = format_markdown_report(result) + str(result)

    assert private_text not in serialized
    assert private_reply not in serialized
