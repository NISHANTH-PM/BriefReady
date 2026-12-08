"""Regression tests for temporal roles and deadline evidence."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.gap_finder import analyze_gaps_and_score
from app.llm_client import MockLLMClient
from app.main import app, get_active_llm_client, rate_limiter
from app.renderer import build_brief_fields, build_checklist, build_questions
from app.sanitiser import sanitise_input
from app.schemas import BriefItem, ProposedItem
from app.state_machine import run_verification_pipeline
from app.validators import validate_item


def _analyze_text(text: str):
    sanitised = sanitise_input(text)
    verification = run_verification_pipeline(sanitised, MockLLMClient())
    gap = analyze_gaps_and_score(
        verification.verified_items,
        sanitised.clean_text,
        verification.total_proposed_quotes,
        len(verification.rejected_claims),
        verification.telemetry.retry_rounds,
    )
    return verification, gap


def test_a_commitment_with_explicit_calendar_date_covers_deadline() -> None:
    _, gap = _analyze_text("Deliver the website by October 18.")

    commitments = [item for item in gap.items if item.temporal_role == "commitment"]
    assert len(commitments) == 1
    assert commitments[0].label == "Confirmed"
    assert commitments[0].quote == "October 18"

    assert not any(item.id == "missing-deadline" for item in gap.items)
    assert build_brief_fields(gap.items)["deadline"].confirmed is True
    deadline_check = next(item for item in build_checklist(gap.items) if item.key == "deadline")
    assert deadline_check.status == "confirmed"


def test_b_vague_commitment_is_unclear_and_does_not_cover_deadline() -> None:
    _, gap = _analyze_text("We need to launch soon.")

    commitment = next(item for item in gap.items if item.temporal_role == "commitment")
    assert commitment.label == "Unclear"
    assert any(item.id == "missing-deadline" for item in gap.items)
    assert build_brief_fields(gap.items)["deadline"].confirmed is False
    assert any("exact calendar date" in question.text.lower() for question in build_questions(gap.items))


def test_c_historical_date_is_not_deadline_evidence() -> None:
    _, gap = _analyze_text("Our previous launch was in June 2024.")

    historical = next(item for item in gap.items if item.temporal_role == "historical")
    assert historical.label == "Confirmed"
    assert any(item.id == "missing-deadline" for item in gap.items)
    assert build_brief_fields(gap.items)["deadline"].confirmed is False


def test_d_date_format_is_not_deadline_evidence() -> None:
    _, gap = _analyze_text("Use DD/MM/YYYY for displayed dates.")

    formats = [item for item in gap.items if item.temporal_role == "format"]
    assert formats
    assert all(item.quote == "DD/MM/YYYY" for item in formats)
    assert any(item.id == "missing-deadline" for item in gap.items)
    assert build_brief_fields(gap.items)["deadline"].confirmed is False


def test_e_reference_date_is_not_deadline_evidence() -> None:
    _, gap = _analyze_text("The order was placed on October 18.")

    reference = next(item for item in gap.items if item.temporal_role == "reference")
    assert reference.quote == "October 18"
    assert any(item.id == "missing-deadline" for item in gap.items)
    assert build_brief_fields(gap.items)["deadline"].confirmed is False


def test_f_missing_temporal_role_is_conservative() -> None:
    text = "Deliver the website by October 18."
    candidate = ProposedItem(
        id="date-without-role",
        label="Confirmed",
        category="Deadline",
        text="Deliver the website by October 18",
        quote="October 18",
        detail_keys=["deadline"],
    )
    result = validate_item(candidate, text)
    assert result.valid is False
    assert "MISSING_TEMPORAL_ROLE" in result.error_codes
    assert result.enforced_label == "Unclear"

    manually_confirmed = BriefItem(
        id="date-without-role",
        label="Confirmed",
        category="Deadline",
        text="Deliver the website by October 18",
        quote="October 18",
        start_offset=text.index("October 18"),
        end_offset=text.index("October 18") + len("October 18"),
        detail_keys=["deadline"],
        temporal_role=None,
    )
    gap = analyze_gaps_and_score([manually_confirmed], text, total_proposed_quotes=1)
    assert any(item.id == "missing-deadline" for item in gap.items)
    assert build_brief_fields(gap.items)["deadline"].confirmed is False


def test_g_model_generated_date_does_not_replace_source_quote() -> None:
    text = "Deliver the website by October 18."
    candidate = ProposedItem(
        id="generated-date",
        label="Confirmed",
        category="Deadline",
        text="Deliver the website by December 20",
        quote="October 18",
        detail_keys=["deadline"],
        temporal_role="commitment",
    )
    result = validate_item(candidate, text)
    assert result.valid is False
    assert "NUMBER_MISMATCH" in result.error_codes


def test_h_non_date_vagueness_and_api_role_exposure() -> None:
    vague = ProposedItem(
        id="vague",
        label="Confirmed",
        category="Vague term",
        text="Make it modern",
        quote="modern",
        detail_keys=["design_style"],
    )
    result = validate_item(vague, "Make it modern.")
    assert "VAGUE_TERM_CONFIRMED" in result.error_codes
    assert result.enforced_label == "Unclear"
    assert result.temporal_role is None

    rate_limiter.configure(30, 60)
    app.dependency_overrides[get_active_llm_client] = lambda: MockLLMClient()
    try:
        response = TestClient(app).post(
            "/api/analyze",
            json={"text": "Deliver the website by October 18. Make it modern."},
        )
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    data = response.json()
    deadline = next(item for item in data["items"] if item["temporal_role"] == "commitment")
    assert deadline["quote"] == "October 18"
    assert all(
        item["temporal_role"] is None
        for item in data["items"]
        if item["category"] not in {"Date", "Deadline", "Historical date", "Reference date", "Date format"}
    )
