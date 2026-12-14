"""Phase 1 tests: honest health, missing API key 503, and reply merger fallback metadata."""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from app.llm_client import BaseLLMClient
from app.main import app, get_active_llm_client, rate_limiter


def test_missing_api_key_returns_503_on_analyze_and_safe_health(monkeypatch: pytest.MonkeyPatch) -> None:
    rate_limiter.reset()
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("LLM_API_KEY", "")
    app.dependency_overrides.clear()

    client = TestClient(app)
    health = client.get("/api/health")
    assert health.status_code == 200
    health_data = health.json()
    assert health_data["status"] == "ok"
    assert health_data["llm_configured"] is False

    resp = client.post("/api/analyze", json={"text": "We need a 5-page Shopify site."})
    assert resp.status_code == 503
    assert "LLM_API_KEY" in resp.json()["detail"]


def test_merge_reply_reports_rules_fallback_mode_and_reason_on_llm_error() -> None:
    rate_limiter.reset()

    class BrokenReplyLLM(BaseLLMClient):
        provider_name = "openai_compatible"
        extractor_model = "test-model"
        checker_model = "test-checker"

        def extract_claims(self, wrapped_prompt: str):
            raise RuntimeError("unused")

        def retry_failed_items(self, wrapped_prompt: str, failed_items):
            raise RuntimeError("unused")

        def check_claim(self, quote: str, claim: str):
            return True, 10

        def extract_reply_updates(self, open_items, wrapped_reply, sentences, questions=None):
            req = httpx.Request("POST", "https://example.com/v1/chat/completions")
            resp = httpx.Response(429, request=req)
            raise httpx.HTTPStatusError("429 Too Many Requests", request=req, response=resp)

    app.dependency_overrides[get_active_llm_client] = lambda: BrokenReplyLLM()
    try:
        client = TestClient(app)
        resp = client.post(
            "/api/merge-reply",
            json={
                "items": [
                    {
                        "id": "m-deadline",
                        "label": "Missing",
                        "category": "Deadline",
                        "text": "No deadline stated",
                        "quote": None,
                        "detail_keys": ["deadline"],
                    }
                ],
                "reply": "Target launch is October 18.",
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["mode"] == "rules_fallback"
        assert "429" in (data["fallback_reason"] or "")
        assert len(data["proposed_updates"]) == 1
    finally:
        app.dependency_overrides.clear()
