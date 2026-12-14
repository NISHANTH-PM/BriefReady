"""Phase 2 verification tests: reply merge edge cases & contradiction detection (+ false alarms)."""

from __future__ import annotations

import pytest

from app.gap_finder import analyze_gaps_and_score
from app.llm_client import MockLLMClient
from app.reply_merger import merge_client_reply
from app.sanitiser import sanitise_input
from app.schemas import BriefItem, QuestionItem
from app.state_machine import run_verification_pipeline


def _analyze_mock(text: str):
    sanitised = sanitise_input(text)
    ver = run_verification_pipeline(sanitised, MockLLMClient())
    return analyze_gaps_and_score(
        verified_items=ver.verified_items,
        clean_text=sanitised.clean_text,
        total_proposed_quotes=ver.total_proposed_quotes,
        rejected_count=len(ver.rejected_claims),
        retry_rounds=ver.telemetry.retry_rounds,
    )


def test_reply_merge_handles_negation_and_changed_mind_on_confirmed_items() -> None:
    items = [
        BriefItem(
            id="c-budget",
            label="Confirmed",
            category="Budget",
            text="Budget is $500 max",
            quote="$500 max",
            start_offset=0,
            end_offset=8,
            detail_keys=["budget"],
        ),
        BriefItem(
            id="c-deadline",
            label="Confirmed",
            category="Deadline",
            text="Target date: October 18",
            quote="October 18",
            start_offset=10,
            end_offset=20,
            detail_keys=["deadline"],
            temporal_role="commitment",
        ),
    ]
    reply = "Not $500, make it $800. Actually we changed our mind, launch is November 25 instead of October 18."
    res = merge_client_reply(items, reply, MockLLMClient())

    by_id = {u.item_id: u for u in res.proposed_updates}
    assert "c-budget" in by_id
    assert by_id["c-budget"].proposed_label == "Confirmed"
    assert "$800" in by_id["c-budget"].reply_quote
    assert "c-deadline" in by_id
    assert by_id["c-deadline"].proposed_label == "Confirmed"
    assert "November 25" in by_id["c-deadline"].reply_quote


def test_reply_merge_keeps_confirmed_items_untouched_without_revision_cue() -> None:
    items = [
        BriefItem(
            id="c-budget",
            label="Confirmed",
            category="Budget",
            text="Budget is $4,500",
            quote="$4,500",
            start_offset=0,
            end_offset=6,
            detail_keys=["budget"],
        ),
        BriefItem(
            id="m-done",
            label="Missing",
            category="Definition of done",
            text="Who approves is missing",
            detail_keys=["definition_of_done"],
        ),
    ]
    res = merge_client_reply(
        items,
        "Maya Lin approves the final site. Budget covers design and build ($4,500).",
        MockLLMClient(),
    )
    by_id = {u.item_id: u for u in res.proposed_updates}
    assert "m-done" in by_id
    assert "c-budget" not in by_id


def test_reply_merge_relative_dates_and_partial_hedged_answers_stay_unclear() -> None:
    items = [
        BriefItem(
            id="m-deadline",
            label="Missing",
            category="Deadline",
            text="No deadline",
            detail_keys=["deadline"],
            temporal_role="commitment",
        ),
        BriefItem(
            id="m-budget",
            label="Missing",
            category="Budget",
            text="No budget",
            detail_keys=["budget"],
        ),
        BriefItem(
            id="m-done",
            label="Missing",
            category="Definition of done",
            text="No approver",
            detail_keys=["definition_of_done"],
        ),
    ]
    reply = (
        "Maya Lin approves the final site. "
        "Launch should be next Friday. "
        "Not sure on budget yet, maybe $3,000."
    )
    res = merge_client_reply(items, reply, MockLLMClient())
    by_id = {u.item_id: u for u in res.proposed_updates}

    assert by_id["m-done"].proposed_label == "Confirmed"
    assert by_id["m-deadline"].proposed_label == "Unclear"
    assert by_id["m-budget"].proposed_label == "Unclear"


def test_contradiction_detected_on_builtin_contradictory_sample() -> None:
    sample_text = (
        "We need a super simple 1-page MVP by Friday, with full custom e-commerce, "
        "multi-vendor dashboards, AI recommendations, and enterprise SSO. "
        "Budget is tight ($500 max) so keep it minimal."
    )
    gap = _analyze_mock(sample_text)
    assert len(gap.contradictions) >= 1
    c = gap.contradictions[0]
    assert c.type == "scope_complexity_mismatch"
    assert len(c.quotes) >= 2


@pytest.mark.parametrize(
    "non_contradictory_text",
    [
        "Migrate our existing WordPress blog to Shopify with a $4,500 budget by November 20.",
        "Shopify plan is $29/month and our project build budget is $4,500 for a 5-page store by October 18.",
        "Order placed on 2026-01-10; target launch is 2026-11-20 for our 4-page Webflow site ($3,000).",
        "Phase 1 budget is $2,000 and Phase 2 budget is $5,500 for our 6-page website.",
        "We want a simple 3-page website with a blog and contact form by October 18, budget $2,000.",
    ],
)
def test_no_false_alarm_contradictions(non_contradictory_text: str) -> None:
    gap = _analyze_mock(non_contradictory_text)
    assert gap.contradictions == []


def test_holdout_dataset_and_live_eval_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    import json
    from pathlib import Path
    from scripts.run_evaluation import _evaluate_dataset

    holdout_path = Path(__file__).resolve().parent / "eval_holdout.json"
    cases = json.loads(holdout_path.read_text(encoding="utf-8"))
    assert len(cases) >= 10
    for c in cases:
        assert "expected_confirmed_facts" in c
        assert "expected_missing_categories" in c

    monkeypatch.setenv("MOCK_LLM", "true")
    monkeypatch.setenv("LLM_API_KEY", "")
    with pytest.raises(RuntimeError, match="MOCK_LLM=false"):
        _evaluate_dataset(holdout_path)
