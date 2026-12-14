"""Round 3 Final tests for Contradiction Detection Engine (Req 2) and 7-Metric Evaluation System (Req 3)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from app.gap_finder import analyze_gaps_and_score
from app.llm_client import MockLLMClient
from app.renderer import build_guidance, build_questions
from app.sanitiser import sanitise_input
from app.state_machine import run_verification_pipeline
from scripts.run_evaluation import _evaluate_dataset, format_markdown_table, main as eval_main


def _analyze_mock(text: str):
    sanitised = sanitise_input(text)
    ver = run_verification_pipeline(sanitised, MockLLMClient())
    gap = analyze_gaps_and_score(
        verified_items=ver.verified_items,
        clean_text=sanitised.clean_text,
        total_proposed_quotes=ver.total_proposed_quotes,
        rejected_count=len(ver.rejected_claims),
        retry_rounds=ver.telemetry.retry_rounds,
    )
    questions = build_questions(gap.items, gap.contradictions, project_type=gap.project_type)
    guidance = build_guidance(gap.items, questions, gap.contradictions)
    return gap, questions, guidance


def test_scope_vs_simplicity_detected_even_with_three_complex_features() -> None:
    text = (
        "We just want a simple website on Webflow with e-commerce checkout, "
        "login, and an admin dashboard. Budget is $4,000, launch November 20, 2026."
    )
    gap, questions, guidance = _analyze_mock(text)
    types = [c.type for c in gap.contradictions]
    assert "scope_complexity_mismatch" in types
    c = next(x for x in gap.contradictions if x.type == "scope_complexity_mismatch")
    assert "simple" in c.quotes[0].lower()
    assert len(c.quotes) >= 2
    assert "conflicts" in c.description.lower()

    contradiction_qs = [q for q in questions if q.why == "Contradiction detected"]
    assert len(contradiction_qs) >= 1
    assert all(q.priority == "must" and q.status == "open" for q in contradiction_qs)
    assert guidance.stage_hint == "resolve_contradictions"
    assert guidance.ready_to_send is False


@pytest.mark.parametrize(
    "timeline_scope_text,expected_deadline_quote",
    [
        (
            "We need a 10-page e-commerce platform built on Shopify with login, inventory, "
            "booking, and admin dashboard delivered by Friday. Budget is $9,000.",
            "by Friday",
        ),
        (
            "Build a custom multi-vendor marketplace with checkout, user profiles, "
            "live chat, and analytics in 48 hours. Budget is $8,000.",
            "48 hours",
        ),
        (
            "Need an 8-page SaaS portal with SSO, payments, and role-based access tomorrow. Budget $6,000.",
            "tomorrow",
        ),
        (
            "Develop a 12-page corporate website with CRM integration, blog, and reporting in 2 days.",
            "2 days",
        ),
    ],
)
def test_timeline_vs_scope_detected_without_simplicity_wording(
    timeline_scope_text: str, expected_deadline_quote: str
) -> None:
    gap, questions, _ = _analyze_mock(timeline_scope_text)
    timeline_flags = [c for c in gap.contradictions if c.type == "timeline_vs_scope"]
    assert len(timeline_flags) == 1
    flag = timeline_flags[0]
    assert any(expected_deadline_quote.lower() in q.lower() for q in flag.quotes)
    assert len(flag.quotes) >= 2
    assert "conflicts" in flag.description.lower()

    q_match = [q for q in questions if q.id == f"q-{flag.id}"]
    assert len(q_match) == 1
    assert q_match[0].priority == "must"
    assert q_match[0].why == "Contradiction detected"


@pytest.mark.parametrize(
    "safe_text",
    [
        "We need a 2-page landing page with a contact form by Friday. Budget is $1,500.",
        "We want a simple 3-page website with a blog and contact form by October 18, budget $2,000.",
        "Looking for a WordPress site with blog and contact form. First draft by next Tuesday, full launch by end of the month, and we will send the logo tomorrow.",
        "We want to migrate our existing WordPress store to Shopify by November 18, 2026. Budget is $6,500.",
        "Shopify hosting is $39/month and our build budget is $4,200 for a 5-page store by December 10, 2026.",
        "Phase 1 budget is $2,500 due November 5, 2026 and Phase 2 budget is $4,000 due December 20, 2026 for a 6-page Webflow site.",
        "We ran our last site on Wix. Now we need a 5-page Squarespace site with gallery and booking. Budget is $4,000.",
    ],
)
def test_no_false_alarm_contradictions_on_normal_phased_migration_or_recurring(safe_text: str) -> None:
    gap, questions, _ = _analyze_mock(safe_text)
    assert gap.contradictions == []
    assert not any(q.why == "Contradiction detected" for q in questions)


def test_every_contradiction_generates_targeted_must_question() -> None:
    text = (
        "Keep it a super simple single-page MVP delivered in 48 hours for $400, "
        "with e-commerce checkout, multi-vendor dashboards, AI recommendations, "
        "role-based access, and live chat."
    )
    gap, questions, _ = _analyze_mock(text)
    assert len(gap.contradictions) >= 2
    c_types = {c.type for c in gap.contradictions}
    assert "scope_complexity_mismatch" in c_types
    assert "timeline_vs_scope" in c_types

    contradiction_qs = [q for q in questions if q.why == "Contradiction detected"]
    assert len(contradiction_qs) == len(gap.contradictions)
    for c in gap.contradictions:
        matched = [q for q in contradiction_qs if q.id == f"q-{c.id}"]
        assert len(matched) == 1
        assert matched[0].priority == "must"
        assert matched[0].status == "open"
        assert matched[0].source_quote is not None


def test_holdout_dataset_has_diverse_requests_and_reply_eval_scenarios() -> None:
    holdout_path = Path(__file__).resolve().parent / "eval_holdout.json"
    cases = json.loads(holdout_path.read_text(encoding="utf-8"))
    assert len(cases) >= 15

    reply_cases = [c for c in cases if isinstance(c.get("reply_eval"), dict)]
    assert len(reply_cases) >= 5

    all_scenarios = {c["reply_eval"]["scenario"] for c in reply_cases}
    assert any("conflicting" in s or "conflict" in s for s in all_scenarios)
    assert any("unanswered" in s for s in all_scenarios)
    assert any("multi_question" in s for s in all_scenarios)


def test_offline_evaluation_reports_all_7_metrics_and_honest_label(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    holdout_path = Path(__file__).resolve().parent / "eval_holdout.json"
    monkeypatch.setenv("MOCK_LLM", "true")
    monkeypatch.setenv("LLM_API_KEY", "")

    summary = _evaluate_dataset(holdout_path, offline=True)
    assert summary["offline"] is True
    assert "Offline Deterministic Harness (MOCK_LLM=true)" in summary["mode"]

    p = summary["pipeline"]
    for key in (
        "quote_validity_pct",
        "requirement_extraction_accuracy_pct",
        "unsupported_per_req",
        "vague_term_detection_accuracy_pct",
        "missing_info_recall_pct",
        "reply_matching_accuracy_pct",
        "median_latency_ms",
    ):
        assert p[key] is not None

    assert p["quote_validity_pct"] == 100.0
    assert p["unsupported_per_req"] == 0.0
    assert p["reply_matching_accuracy_pct"] >= 90.0
    assert p["contradiction_accuracy_pct"] == 100.0

    md = format_markdown_table(summary)
    assert "Offline Deterministic Harness (MOCK_LLM=true)" in md
    for label in (
        "1. Quote Validity (%)",
        "2. Requirement Extraction Accuracy (%)",
        "3. Unsupported Claims / Request",
        "4. Vague-Term Detection Accuracy (%)",
        "5. Missing-Information Recall (%)",
        "6. Reply-Matching Accuracy (%)",
        "7. Response Latency (median ms)",
    ):
        assert label in md

    monkeypatch.setattr(sys, "argv", ["run_evaluation.py", "--offline", "--dataset", str(holdout_path)])
    rc = eval_main()
    assert rc == 0
    captured = capsys.readouterr().out
    assert "Offline Deterministic Harness (MOCK_LLM=true)" in captured


def test_live_evaluation_refuses_when_mock_or_missing_key(monkeypatch: pytest.MonkeyPatch) -> None:
    holdout_path = Path(__file__).resolve().parent / "eval_holdout.json"
    monkeypatch.setenv("MOCK_LLM", "true")
    monkeypatch.setenv("LLM_API_KEY", "")
    with pytest.raises(RuntimeError, match="MOCK_LLM=false"):
        _evaluate_dataset(holdout_path, offline=False)
