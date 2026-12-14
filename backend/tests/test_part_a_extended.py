"""Extended verification tests covering A1-A10 requirements."""

from __future__ import annotations

import json
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

from app.composer import compose_client_messages
from app.gap_finder import analyze_gaps_and_score, detect_project_type
from app.llm_client import (
    NIM_DEFAULT_BASE_URL,
    NIM_DEFAULT_CHECKER_MODEL,
    NIM_DEFAULT_EXTRACTOR_MODEL,
    BaseLLMClient,
    OpenAICompatibleLLMClient,
)
from app.main import app, get_active_llm_client, rate_limiter
from app.renderer import build_checklist, build_guidance, build_questions
from app.rules_extractor import extract_claims_with_rules
from app.sanitiser import sanitise_input
from app.schemas import BriefItem, QuestionItem
from app.validators import find_vague_terms


# ---------------------------------------------------------------------------
# A1 & A10: HTTP 429/5xx/bad-JSON/timeout fallback & OpenAI-compatible retries
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "exc_factory",
    [
        lambda: httpx.ReadTimeout("Simulated timeout"),
        lambda: httpx.HTTPStatusError(
            "429 Too Many Requests",
            request=httpx.Request("POST", "https://integrate.api.nvidia.com/v1/chat/completions"),
            response=httpx.Response(429),
        ),
        lambda: httpx.HTTPStatusError(
            "503 Service Unavailable",
            request=httpx.Request("POST", "https://integrate.api.nvidia.com/v1/chat/completions"),
            response=httpx.Response(503),
        ),
        lambda: ValueError("Malformed JSON from LLM"),
    ],
)
def test_api_analyze_falls_back_to_rules_without_500_on_llm_errors(exc_factory) -> None:
    class BrokenLLM(BaseLLMClient):
        provider_name = "openai_compatible"
        extractor_model = NIM_DEFAULT_EXTRACTOR_MODEL
        checker_model = NIM_DEFAULT_CHECKER_MODEL

        def extract_claims(self, wrapped_prompt: str):
            raise exc_factory()

        def retry_failed_items(self, wrapped_prompt: str, failed_items):
            raise exc_factory()

        def check_claim(self, quote: str, claim: str):
            raise exc_factory()

        def extract_reply_updates(self, open_items, wrapped_reply, sentences, questions=None):
            raise exc_factory()

    rate_limiter.configure(30, 60)
    app.dependency_overrides[get_active_llm_client] = lambda: BrokenLLM()
    try:
        client = TestClient(app)
        resp = client.post(
            "/api/analyze",
            json={"text": "Need a 5-page Shopify site. Budget is $4,500. Launch October 18."},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["meta"]["mode"] == "rules_fallback"
        assert data["meta"]["fallback_reason"]
        assert len(data["items"]) >= 3
        assert "messages" in data and set(data["messages"].keys()) == {"whatsapp", "sms", "email"}
        assert "guidance" in data
    finally:
        app.dependency_overrides.clear()


def test_a10_nim_defaults_and_429_backoff_plus_json_repair(monkeypatch: pytest.MonkeyPatch) -> None:
    client = OpenAICompatibleLLMClient(api_key="test-key", max_http_retries=2)
    assert client.base_url == NIM_DEFAULT_BASE_URL
    assert client.extractor_model == NIM_DEFAULT_EXTRACTOR_MODEL
    assert client.checker_model == NIM_DEFAULT_CHECKER_MODEL

    monkeypatch.setattr("app.llm_client.time.sleep", lambda *_args, **_kwargs: None)

    calls = {"count": 0}

    def fake_post(self, url, headers=None, json=None):
        calls["count"] += 1
        req = httpx.Request("POST", url)
        if calls["count"] == 1:
            return httpx.Response(429, request=req, json={"error": "rate_limited"})
        if calls["count"] == 2:
            return httpx.Response(502, request=req, json={"error": "bad_gateway"})
        if calls["count"] == 3:
            # Return malformed JSON to trigger JSON-repair retry
            return httpx.Response(
                200,
                request=req,
                json={"choices": [{"message": {"content": "not valid json at all"}}], "usage": {"total_tokens": 25}},
            )
        # 4th call is the repair call
        return httpx.Response(
            200,
            request=req,
            json={
                "choices": [
                    {
                        "message": {
                            "content": '[{"id":"i1","label":"Confirmed","category":"Budget","text":"Budget is $4,500","quote":"$4,500","detail_keys":["budget"]}]'
                        }
                    }
                ],
                "usage": {"total_tokens": 30},
            },
        )

    with patch.object(httpx.Client, "post", fake_post):
        items, tokens = client.extract_claims("<client_request_data>Budget is $4,500</client_request_data>")
    assert calls["count"] == 4
    assert len(items) == 1
    assert items[0].quote == "$4,500"
    assert tokens == 55


# ---------------------------------------------------------------------------
# A3: 3 lakh, ordinals, conflicting budgets/dates, Hinglish vague terms
# ---------------------------------------------------------------------------


def test_a3_3_lakh_ordinals_and_hinglish_vague_terms() -> None:
    text = (
        "We need a mobile app by the first of next month. "
        "Budget is 3 lakh without currency symbol, and ₹3 lakh with symbol. "
        "Make it good, awesome, pop, and thoda simple sa."
    )
    items = extract_claims_with_rules(text)
    quotes = [i.quote or "" for i in items]
    assert any("3 lakh" in q for q in quotes)
    assert any("first of next month" in q.lower() for q in quotes)

    vague_terms = {h["term"].lower() for h in find_vague_terms(text)}
    assert {"good", "awesome", "pop", "thoda", "simple sa"}.issubset(vague_terms)


def test_a3_conflicting_budgets_and_dates() -> None:
    text = (
        "We need a 4-page site. Budget is $2,000 for the build, "
        "and another budget is $5,500. Launch October 18 or maybe December 1."
    )
    sanitised = sanitise_input(text)
    items = extract_claims_with_rules(sanitised.clean_text)
    from app.llm_client import MockLLMClient
    from app.state_machine import run_verification_pipeline

    ver = run_verification_pipeline(sanitised, MockLLMClient())
    gap = analyze_gaps_and_score(ver.verified_items, sanitised.clean_text, ver.total_proposed_quotes)
    types = {c.type for c in gap.contradictions}
    assert "conflicting_budget" in types
    assert "conflicting_deadline" in types


# ---------------------------------------------------------------------------
# A4: Per-item confidence & readiness bands
# ---------------------------------------------------------------------------


def test_a4_per_item_confidence_levels() -> None:
    text = "Need a 5-page Shopify site. Budget is $4,500. Make it modern and cool."
    sanitised = sanitise_input(text)
    from app.llm_client import MockLLMClient
    from app.state_machine import run_verification_pipeline

    ver = run_verification_pipeline(sanitised, MockLLMClient())
    gap = analyze_gaps_and_score(ver.verified_items, sanitised.clean_text, ver.total_proposed_quotes)
    confirmed = [i for i in gap.items if i.label == "Confirmed"]
    unclear = [i for i in gap.items if i.label == "Unclear"]
    missing = [i for i in gap.items if i.label == "Missing"]

    assert confirmed and all(0.75 <= i.confidence <= 1.0 for i in confirmed)
    assert unclear and all(0.2 <= i.confidence <= 0.7 for i in unclear)
    assert missing and all(i.confidence == 0.0 for i in missing)


# ---------------------------------------------------------------------------
# A5: All 6 project types
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("prompt", "expected_type", "expected_slot"),
    [
        ("Build a 5-page Shopify website with contact form", "website", "pages"),
        ("Design an A3 poster for our college fest", "poster", "dimensions_format"),
        ("Build a Flutter iOS and Android mobile app", "app", "pages"),
        ("Edit a 60s promo video for YouTube Reels", "video", "duration_format"),
        ("Design a minimalist vector logo and brand mark", "logo", "brand_style"),
        ("Plan a 200-person annual tech conference event", "event", "event_scope"),
    ],
)
def test_a5_all_six_project_types(prompt: str, expected_type: str, expected_slot: str) -> None:
    detected = detect_project_type(prompt)
    assert detected == expected_type
    checklist = build_checklist([], project_type=detected)
    assert expected_slot in {c.key for c in checklist}


# ---------------------------------------------------------------------------
# A6 & A7: Composer post-check & guidance
# ---------------------------------------------------------------------------


def test_a6_composer_excludes_unclear_and_missing_from_recap() -> None:
    items = [
        BriefItem(id="c1", label="Confirmed", category="Budget", text="Budget: $4,500", quote="$4,500", detail_keys=["budget"], confidence=0.95),
        BriefItem(id="u1", label="Unclear", category="Vague term", text="Vague: modern", quote="modern", detail_keys=["design_style"], confidence=0.45),
        BriefItem(id="m1", label="Missing", category="Deadline", text="No launch date", quote=None, detail_keys=["deadline"], confidence=0.0),
    ]
    questions = [
        QuestionItem(id="q1", linked_item_id="m1", text="What is your target launch date?", priority="must", status="open")
    ]
    msgs = compose_client_messages(items, questions, project_type="website")
    wa_recap = msgs.whatsapp.split("*Quick questions")[0]
    assert "Budget: $4,500" in wa_recap
    assert "Vague: modern" not in wa_recap
    assert "No launch date" not in wa_recap
    assert "What is your target launch date?" in msgs.whatsapp
    assert len(msgs.sms) <= 320
    assert "Subject:" in msgs.email

    guidance = build_guidance(items, questions)
    assert guidance.must_ask_remaining == 1
    assert guidance.ready_to_send is False
    assert guidance.priority_order == ["m1"]


# ---------------------------------------------------------------------------
# A9: /api/health flags
# ---------------------------------------------------------------------------


def test_api_health_flags() -> None:
    client = TestClient(app)
    resp = client.get("/api/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["fallback_available"] is True
    assert data["fallback_mode"] == "rules_fallback"
    assert "llm_configured" in data
    assert "provider" in data
    assert "extractor_model" in data
    assert "checker_model" in data


def test_empty_llm_output_supplements_with_rules_fallback() -> None:
    """Empty LLM output is reported as rules fallback when rules supply the claims."""
    class EmptyLLM(BaseLLMClient):
        provider_name = "openai_compatible"
        extractor_model = NIM_DEFAULT_EXTRACTOR_MODEL
        checker_model = NIM_DEFAULT_CHECKER_MODEL

        def extract_claims(self, wrapped_prompt: str):
            return [], 15

        def retry_failed_items(self, wrapped_prompt: str, failed_items):
            return [], 0

        def check_claim(self, quote: str, claim: str):
            return True, 5

        def extract_reply_updates(self, open_items, wrapped_reply, sentences, questions=None):
            return [], 0

    from app.state_machine import run_verification_pipeline

    text = "bhai ek simple website bana do jaldi, budget 20k hai"
    sanitised = sanitise_input(text)
    ver = run_verification_pipeline(sanitised, EmptyLLM())
    assert ver.mode == "rules_fallback"
    assert ver.fallback_reason == "empty_llm_output"
    assert len(ver.verified_items) >= 2
    assert any(i.label == "Unclear" and "20k" in (i.quote or "") for i in ver.verified_items)
    assert any(i.label == "Unclear" and "simple" in (i.quote or "").lower() for i in ver.verified_items)
