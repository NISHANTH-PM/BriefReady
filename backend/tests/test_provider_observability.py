"""Privacy-safe provider metadata and configuration state tests (all providers mocked)."""

import json

import httpx
import pytest

from app import main
from app.llm_client import (
    BaseLLMClient,
    FailoverLLMClient,
    MockLLMClient,
    ObservedOpenAICompatibleLLMClient,
    OpenAICompatibleLLMClient,
    ProviderFailoverError,
    health_configuration,
    resolve_actual_provider,
)
from app.reply_merger import merge_client_reply
from app.schemas import AnalyzeRequest, BriefItem, MergeReplyRequest, ProposedItem


SOURCE = "Budget is $4,500."


def _claim() -> ProposedItem:
    return ProposedItem(
        id="llm-1", label="Confirmed", category="Budget",
        text="Budget is $4,500.", quote=SOURCE, detail_keys=["budget"],
    )


class ScriptedProvider(BaseLLMClient):
    provider_name = "openai_compatible"
    extractor_model = "scripted-extractor"
    checker_model = "scripted-checker"

    def __init__(self, *, extraction=None, error=None, tokens=10, reply_error=None, reply_output=None):
        self.extraction = [_claim()] if extraction is None else extraction
        self.error = error
        self.tokens = tokens
        self.reply_error = reply_error
        self.reply_output = reply_output

    def extract_claims(self, wrapped_prompt):
        if self.error:
            raise self.error
        return list(self.extraction), self.tokens

    def retry_failed_items(self, wrapped_prompt, failed_items):
        return [item for item, _ in failed_items], 0

    def check_claim(self, quote, claim):
        if self.error:
            raise self.error
        return True, 3

    def extract_reply_updates(self, open_items, wrapped_reply, sentences, questions=None):
        if self.reply_error:
            raise self.reply_error
        output = [{
            "item_id": open_items[0].id,
            "reply_quote": "Budget is $4,500.",
            "proposed_text": "Budget is $4,500.",
            "proposed_label": "Confirmed",
            "reason": "Supported by reply.",
        }]
        return (output if self.reply_output is None else self.reply_output), self.tokens


def _privacy_error(token_count=0):
    exc = RuntimeError("PRIVATE_EXCEPTION_DETAIL with client prompt and key")
    exc.token_usage = token_count
    return exc


def _provider_http_error(status_code, token_count=0):
    request = httpx.Request("POST", "https://provider.invalid/chat/completions")
    response = httpx.Response(status_code, request=request)
    exc = httpx.HTTPStatusError(
        "PRIVATE_EXCEPTION_DETAIL from secret endpoint", request=request, response=response
    )
    exc.token_usage = token_count
    return exc


def _api_analyze(client):
    return main.analyze_request(AnalyzeRequest(text=SOURCE), llm_client=client)


def _setup_live_env(monkeypatch, *, nim=False):
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("GROQ_API_KEY", "secret-groq-key")
    monkeypatch.setenv("NIM_API_KEY", "secret-nim-key" if nim else "")
    monkeypatch.setenv("LLM_SECONDARY_PROVIDER", "nim" if nim else "none")


def test_health_configuration_distinguishes_mock_and_missing_primary(monkeypatch):
    monkeypatch.setenv("MOCK_LLM", "true")
    assert health_configuration()["state"] == "mock"

    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.delenv("NIM_API_KEY", raising=False)
    result = health_configuration()
    assert result["state"] == "missing_primary_credentials"
    assert result["primary"] == "groq"
    assert result["secondary_configured"] is False


def test_health_configuration_reports_secondary_unavailable(monkeypatch):
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("GROQ_API_KEY", "private-groq-key")
    monkeypatch.delenv("NIM_API_KEY", raising=False)
    result = health_configuration()
    assert result["state"] == "primary_configured_secondary_unavailable"
    assert result["configured"] is True
    assert result["secondary_configured"] is False
    assert "private-groq-key" not in repr(result)


def test_health_configuration_reports_both_and_gemini(monkeypatch):
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("GROQ_API_KEY", "g-key")
    monkeypatch.setenv("NIM_API_KEY", "n-key")
    assert health_configuration()["state"] == "both_providers_configured"
    monkeypatch.setenv("LLM_PROVIDER", "gemini")
    monkeypatch.setenv("LLM_API_KEY", "legacy-key")
    assert health_configuration()["state"] == "gemini_configured"


def test_health_endpoint_reports_unknown_reachability_without_provider_call(monkeypatch):
    from app import main

    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.setattr(main, "get_llm_client", lambda: (_ for _ in ()).throw(AssertionError()))
    health = main.health_check()
    assert health.configuration_state == "missing_primary_credentials"
    assert health.reachability == "unknown"


def test_mock_client_attribution_is_not_live_provider():
    client = MockLLMClient()
    assert client.provider_name == "mock"
    assert not isinstance(client, FailoverLLMClient)


def test_reply_merge_reports_mock_attribution():
    item = BriefItem(id="b1", label="Unclear", category="budget", text="Budget")
    response = merge_client_reply([item], "The budget is $500.", MockLLMClient())
    assert response.meta["provider"] == "mock"
    assert isinstance(response.meta["token_usage"]["total_tokens"], int)


def test_reply_merge_rules_fallback_has_rules_attribution():
    class FailedReplyClient(MockLLMClient):
        def extract_reply_updates(self, *args, **kwargs):
            raise RuntimeError("private response text must never be returned")

    item = BriefItem(id="b1", label="Unclear", category="budget", text="Budget")
    response = merge_client_reply([item], "The budget is $500.", FailedReplyClient())
    assert response.meta["provider"] == "rules"
    assert response.meta["fallback_reason"] == "provider_error"
    assert "private response text" not in repr(response.meta)


def _mock_chat(monkeypatch, *, reply_output=None):
    def chat(client, model, system_prompt, user_prompt, temperature=0.0, max_tokens=1200):
        if model == client.checker_model:
            return "YES", 3
        if "reply_sentences" in user_prompt:
            payload = reply_output or [{
                "item_id": "b1", "reply_quote": "Budget is $4,500.",
                "proposed_text": "Budget is $4,500.", "proposed_label": "Confirmed",
                "source_question_id": None,
            }]
            return json.dumps(payload), 11
        return json.dumps([_claim().model_dump()]), 11

    monkeypatch.setattr(OpenAICompatibleLLMClient, "_chat", chat)


def _observed(provider):
    return ObservedOpenAICompatibleLLMClient(
        api_key="fake-test-key", base_url="https://provider.invalid/v1",
        extractor_model="extractor", checker_model="checker", provider=provider,
    )


@pytest.mark.parametrize("provider", ["groq", "nim"])
def test_api_single_provider_analysis_uses_actual_observed_provider(monkeypatch, provider):
    _setup_live_env(monkeypatch)
    monkeypatch.setenv("LLM_PRIMARY_PROVIDER", provider)
    monkeypatch.setenv(f"{provider.upper()}_API_KEY", f"fake-{provider}-key")
    _mock_chat(monkeypatch)
    result = _api_analyze(_observed(provider))
    assert result.meta.primary_provider == provider
    assert result.meta.actual_provider == provider
    assert result.meta.provider == provider
    assert result.meta.rules_fallback_used is False
    assert result.meta.provider_attempts
    assert result.meta.provider_attempts[0]["provider"] == provider
    assert result.meta.provider_attempts[0]["latency_ms"] >= 0


def test_api_groq_to_nim_analysis_reports_nim_and_aggregates_attempt_tokens(monkeypatch):
    _setup_live_env(monkeypatch, nim=True)
    groq = ScriptedProvider(error=_provider_http_error(503, 5))
    nim = ScriptedProvider(tokens=10)
    result = _api_analyze(FailoverLLMClient([("groq", groq), ("nim", nim)]))
    assert result.meta.primary_provider == "groq"
    assert result.meta.secondary_provider == "nim"
    assert result.meta.actual_provider == result.meta.provider == "nim"
    assert [(a["provider"], a["outcome"]) for a in result.meta.provider_attempts[:2]] == [
        ("groq", "server_error"), ("nim", "success")
    ]
    assert result.meta.provider_attempts[0]["tokens"] == 5
    assert result.meta.provider_attempts[0]["status_code"] == 503
    assert result.meta.provider_attempts[0]["latency_ms"] >= 0
    assert result.meta.token_usage["total_tokens"] == sum(
        attempt["tokens"] for attempt in result.meta.provider_attempts
    )


def test_api_provider_output_supplemented_by_rules_is_reported_as_mixed(monkeypatch):
    from app import state_machine

    _setup_live_env(monkeypatch)
    monkeypatch.setenv("LLM_PRIMARY_PROVIDER", "groq")
    source = "Budget is $4,500. Need a contact form."
    rules_item = ProposedItem(
        id="rules-feature",
        label="Confirmed",
        category="Feature",
        text="A contact form is required.",
        quote="contact form",
        detail_keys=["features"],
    )
    monkeypatch.setattr(
        state_machine, "extract_claims_with_rules", lambda _text: [rules_item]
    )
    provider = ScriptedProvider()
    result = main.analyze_request(
        AnalyzeRequest(text=source),
        llm_client=FailoverLLMClient([("groq", provider)]),
    )

    assert result.meta.mode == "mixed"
    assert result.meta.rules_supplemented is True
    assert result.meta.rules_fallback_used is False
    assert result.meta.actual_provider == result.meta.provider == "groq"
    assert result.meta.provider_attempts
    assert result.meta.token_usage["total_tokens"] >= 10
    assert any(item.category == "Feature" for item in result.items)


def test_api_both_provider_failures_use_rules_and_redact_full_response(monkeypatch, caplog):
    _setup_live_env(monkeypatch, nim=True)
    client = FailoverLLMClient([
        ("groq", ScriptedProvider(error=_privacy_error(4))),
        ("nim", ScriptedProvider(error=_privacy_error(6))),
    ])
    result = _api_analyze(client)
    assert result.meta.mode == "rules_fallback"
    assert result.meta.actual_provider == result.meta.provider == "rules"
    assert result.meta.rules_fallback_used is True
    assert result.meta.fallback_reason == "ProviderFailoverError"
    assert result.meta.provider_attempts
    assert result.meta.token_usage["total_tokens"] == sum(
        attempt["tokens"] for attempt in result.meta.provider_attempts
    )
    response_dump = result.model_dump_json()
    metadata_dump = result.meta.model_dump_json()
    for secret in ("secret-groq-key", "secret-nim-key", "PRIVATE_EXCEPTION_DETAIL", SOURCE):
        assert secret not in metadata_dump
    assert "secret-groq-key" not in response_dump
    assert "secret-nim-key" not in response_dump
    assert "PRIVATE_EXCEPTION_DETAIL" not in response_dump
    assert "PRIVATE_EXCEPTION_DETAIL" not in caplog.text


def test_api_empty_llm_output_is_rules_fallback_with_grounded_claims(monkeypatch):
    _setup_live_env(monkeypatch)
    provider = ScriptedProvider(extraction=[], tokens=8)
    result = _api_analyze(FailoverLLMClient([("groq", provider)]))
    assert result.meta.mode == "rules_fallback"
    assert result.meta.fallback_reason == "empty_llm_output"
    assert result.meta.actual_provider == result.meta.provider == "rules"
    assert result.meta.rules_fallback_used is True
    assert result.meta.provider_attempts[0]["operation"] == "extract_claims"
    assert result.meta.provider_attempts[0]["outcome"] == "success"
    assert any(item.quote and item.start_offset is not None for item in result.items)
    assert all(item.start_offset is None or SOURCE[item.start_offset:item.end_offset] == item.quote
               for item in result.items)


def _merge_request():
    return MergeReplyRequest(
        items=[BriefItem(id="b1", label="Unclear", category="Budget", text="Budget")],
        reply=SOURCE,
    )


def test_api_single_provider_reply_merge_uses_actual_provider(monkeypatch):
    _setup_live_env(monkeypatch)
    _mock_chat(monkeypatch)
    result = main.merge_reply_endpoint(_merge_request(), llm_client=_observed("groq"))
    assert result.meta["provider"] == result.meta["actual_provider"] == "groq"
    assert result.meta["rules_fallback_used"] is False
    assert result.meta["provider_attempts"][0]["provider"] == "groq"


def test_api_reply_merge_failover_and_both_fail_rules_attribution(monkeypatch):
    _setup_live_env(monkeypatch, nim=True)
    client = FailoverLLMClient([
        ("groq", ScriptedProvider(reply_error=_privacy_error(2))),
        ("nim", ScriptedProvider(tokens=11)),
    ])
    result = main.merge_reply_endpoint(_merge_request(), llm_client=client)
    assert result.meta["provider"] == result.meta["actual_provider"] == "nim"
    assert [attempt["provider"] for attempt in result.meta["provider_attempts"]] == ["groq", "nim"]

    failed = FailoverLLMClient([
        ("groq", ScriptedProvider(reply_error=_privacy_error(2))),
        ("nim", ScriptedProvider(reply_error=_privacy_error(3))),
    ])
    fallback = main.merge_reply_endpoint(_merge_request(), llm_client=failed)
    assert fallback.meta["provider"] == fallback.meta["actual_provider"] == "rules"
    assert fallback.meta["rules_fallback_used"] is True
    assert "PRIVATE_EXCEPTION_DETAIL" not in fallback.meta.__repr__()


def test_api_reply_merge_empty_llm_output_attributes_rules_only_result(monkeypatch):
    _setup_live_env(monkeypatch)
    client = FailoverLLMClient([("groq", ScriptedProvider(reply_output=[], tokens=7))])
    result = main.merge_reply_endpoint(_merge_request(), llm_client=client)
    assert result.meta["rules_fallback_used"] is True
    if result.proposed_updates:
        assert result.meta["provider"] == result.meta["actual_provider"] == "rules"
