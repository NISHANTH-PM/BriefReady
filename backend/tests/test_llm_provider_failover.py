"""Mocked tests for the Groq-primary / NIM-secondary provider failover layer.

No test in this module performs network I/O: ``httpx.Client.post`` is replaced
with an in-process scripted handler and ``time.sleep`` is disabled.
"""

from __future__ import annotations

import json
from typing import Callable

import httpx
import pytest

from app.llm_client import (
    GROQ_DEFAULT_BASE_URL,
    FailoverLLMClient,
    MockLLMClient,
    OpenAICompatibleLLMClient,
    ProviderConfig,
    ProviderFailoverError,
    get_llm_client,
    resolve_provider_config,
    validate_llm_startup_config,
)
from app.sanitiser import sanitise_input
from app.schemas import ProposedItem
from app.state_machine import run_verification_pipeline

GROQ_URL = "https://api.groq.com/openai/v1"
NIM_URL = "https://integrate.api.nvidia.com/v1"
GROQ_HOST = "api.groq.com"
NIM_HOST = "integrate.api.nvidia.com"

VALID_EXTRACTION = json.dumps(
    [
        {
            "id": "i1",
            "label": "Confirmed",
            "category": "Budget",
            "text": "Budget is $4,500",
            "quote": "$4,500",
            "detail_keys": ["budget"],
        }
    ]
)

PROVIDER_ENV_VARS = [
    "MOCK_LLM",
    "LLM_PROVIDER",
    "LLM_PRIMARY_PROVIDER",
    "LLM_SECONDARY_PROVIDER",
    "LLM_API_KEY",
    "LLM_BASE_URL",
    "EXTRACTOR_MODEL",
    "CHECKER_MODEL",
    "GROQ_API_KEY",
    "GROQ_BASE_URL",
    "GROQ_EXTRACTOR_MODEL",
    "GROQ_CHECKER_MODEL",
    "NIM_API_KEY",
    "NIM_BASE_URL",
    "NIM_EXTRACTOR_MODEL",
    "NIM_CHECKER_MODEL",
]

Handler = Callable[[str], httpx.Response]


@pytest.fixture(autouse=True)
def _clear_provider_env(monkeypatch: pytest.MonkeyPatch) -> None:
    # app.main calls load_dotenv() during collection, so explicitly isolate every test.
    for name in PROVIDER_ENV_VARS:
        monkeypatch.delenv(name, raising=False)


class FakeHTTP:
    """Route requests by hostname and record the calls that were made."""

    def __init__(self, handlers: dict[str, Handler]) -> None:
        self.handlers = handlers
        self.calls: list[tuple[str, str | None]] = []

    def handle(self, url: str, headers=None, json=None) -> httpx.Response:
        host = httpx.URL(url).host or ""
        self.calls.append((host, (json or {}).get("model")))
        handler = self.handlers.get(host)
        if handler is None:
            raise AssertionError(f"Unexpected HTTP host in test: {host}")
        return handler(url)

    @property
    def hosts(self) -> list[str]:
        return [host for host, _ in self.calls]


def _response(url: str, status: int, content: str | None = None, tokens: int = 0) -> httpx.Response:
    request = httpx.Request("POST", url)
    if content is None:
        return httpx.Response(status, request=request, json={"error": "simulated"})
    return httpx.Response(
        status,
        request=request,
        json={
            "choices": [{"message": {"content": content}}],
            "usage": {"total_tokens": tokens},
        },
    )


def _install(monkeypatch: pytest.MonkeyPatch, handlers: dict[str, Handler]) -> FakeHTTP:
    fake = FakeHTTP(handlers)

    def fake_post(_client: httpx.Client, url: str, headers=None, json=None):
        return fake.handle(url, headers=headers, json=json)

    monkeypatch.setattr(httpx.Client, "post", fake_post)
    monkeypatch.setattr("app.llm_client.time.sleep", lambda *_args, **_kwargs: None)
    return fake


def _ok_extraction(url: str) -> httpx.Response:
    return _response(url, 200, VALID_EXTRACTION, tokens=42)


def _ok_yes(url: str) -> httpx.Response:
    return _response(url, 200, "YES", tokens=3)


def _status(code: int) -> Handler:
    return lambda url: _response(url, code)


def _timeout(url: str) -> httpx.Response:
    raise httpx.ReadTimeout("simulated provider timeout")


def _openai_client(base_url: str, model: str, retries: int = 2) -> OpenAICompatibleLLMClient:
    return OpenAICompatibleLLMClient(
        api_key="test-key-not-real",
        base_url=base_url,
        extractor_model=model,
        checker_model=model,
        timeout_seconds=1.0,
        max_http_retries=retries,
    )


def _orchestrator(retries: int = 2) -> FailoverLLMClient:
    return FailoverLLMClient(
        [
            ("groq", _openai_client(GROQ_URL, "groq-extractor", retries)),
            ("nim", _openai_client(NIM_URL, "nim-extractor", retries)),
        ]
    )


def _wrapped() -> str:
    return "<client_request_data>Budget is $4,500</client_request_data>"


# ---------------------------------------------------------------------------
# 1. Primary success short-circuits the secondary provider
# ---------------------------------------------------------------------------


def test_groq_success_does_not_invoke_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _ok_extraction, NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator()

    items, tokens = orchestrator.extract_claims(_wrapped())

    assert fake.hosts == [GROQ_HOST]
    assert [model for _, model in fake.calls] == ["groq-extractor"]
    assert tokens == 42
    assert len(items) == 1 and items[0].label == "Confirmed"
    assert orchestrator.last_provider == "groq"
    assert [attempt.outcome for attempt in orchestrator.provider_attempts] == ["success"]


# ---------------------------------------------------------------------------
# 2-5. Primary transient/auth failures fail over to NIM
# ---------------------------------------------------------------------------


def test_groq_401_fails_over_to_nim_without_retrying_groq(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _status(401), NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator()

    items, tokens = orchestrator.extract_claims(_wrapped())

    assert fake.hosts == [GROQ_HOST, NIM_HOST]
    assert tokens == 42
    assert len(items) == 1
    assert orchestrator.last_provider == "nim"
    attempts = orchestrator.provider_attempts
    assert [(a.provider, a.outcome, a.status_code) for a in attempts] == [
        ("groq", "auth_error", 401),
        ("nim", "success", None),
    ]


def test_groq_429_retries_bounded_then_fails_over_to_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _status(429), NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator(retries=2)

    items, tokens = orchestrator.extract_claims(_wrapped())

    assert fake.hosts == [GROQ_HOST, GROQ_HOST, GROQ_HOST, NIM_HOST]
    assert tokens == 42
    assert len(items) == 1
    assert orchestrator.last_provider == "nim"
    assert orchestrator.provider_attempts[0].outcome == "rate_limited"
    assert orchestrator.provider_attempts[0].status_code == 429


def test_groq_503_retries_bounded_then_fails_over_to_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _status(503), NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator(retries=2)

    items, _ = orchestrator.extract_claims(_wrapped())

    assert fake.hosts == [GROQ_HOST, GROQ_HOST, GROQ_HOST, NIM_HOST]
    assert len(items) == 1
    assert orchestrator.provider_attempts[0].outcome == "server_error"
    assert orchestrator.last_provider == "nim"


def test_groq_timeout_retries_bounded_then_fails_over_to_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _timeout, NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator(retries=2)

    items, _ = orchestrator.extract_claims(_wrapped())

    assert fake.hosts == [GROQ_HOST, GROQ_HOST, GROQ_HOST, NIM_HOST]
    assert len(items) == 1
    assert orchestrator.provider_attempts[0].outcome == "timeout"
    assert orchestrator.last_provider == "nim"


def test_groq_malformed_output_recovers_on_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    def _malformed(url: str) -> httpx.Response:
        return _response(url, 200, "this is not json", tokens=25)

    fake = _install(monkeypatch, {GROQ_HOST: _malformed, NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator()

    items, _ = orchestrator.extract_claims(_wrapped())

    # One malformed completion plus one repair attempt on Groq, then NIM.
    assert fake.hosts == [GROQ_HOST, GROQ_HOST, NIM_HOST]
    assert len(items) == 1
    assert orchestrator.provider_attempts[0].outcome == "malformed_output"
    assert orchestrator.last_provider == "nim"


def test_groq_schema_failure_fails_over_to_nim_and_keeps_tokens(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _bad_schema(url: str) -> httpx.Response:
        return _response(
            url,
            200,
            json.dumps([{"id": "x", "label": "BOGUS", "category": "Budget", "text": "x"}]),
            tokens=10,
        )

    _install(monkeypatch, {GROQ_HOST: _bad_schema, NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator()

    items, tokens = orchestrator.extract_claims(_wrapped())

    assert len(items) == 1
    assert orchestrator.provider_attempts[0].outcome == "schema_error"
    # Tokens spent on the failed Groq schema attempt are still aggregated.
    assert tokens == 52


# ---------------------------------------------------------------------------
# 6-7. Exhausted providers raise one structured, bounded failure
# ---------------------------------------------------------------------------


def test_nim_failure_propagates_structured_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _status(401), NIM_HOST: _status(503)})
    orchestrator = _orchestrator(retries=2)

    with pytest.raises(ProviderFailoverError) as excinfo:
        orchestrator.extract_claims(_wrapped())

    error = excinfo.value
    assert error.operation == "extract_claims"
    assert [attempt.provider for attempt in error.attempts] == ["groq", "nim"]
    assert [attempt.outcome for attempt in error.attempts] == ["auth_error", "server_error"]
    assert error.token_usage == 0
    assert "nim=server_error(503)" in str(error)
    assert "test-key-not-real" not in str(error)
    assert fake.hosts == [GROQ_HOST, NIM_HOST, NIM_HOST, NIM_HOST]
    assert orchestrator.last_provider is None


def test_both_providers_failing_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _status(500), NIM_HOST: _status(500)})
    orchestrator = _orchestrator(retries=2)

    with pytest.raises(ProviderFailoverError) as excinfo:
        orchestrator.extract_claims(_wrapped())

    # 3 attempts per provider (initial + 2 bounded retries), then stop.
    assert len(fake.calls) == 6
    assert [attempt.provider for attempt in excinfo.value.attempts] == ["groq", "nim"]
    assert len(excinfo.value.attempts) == 2


# ---------------------------------------------------------------------------
# 8. Deterministic ordering
# ---------------------------------------------------------------------------


def test_provider_ordering_is_deterministic(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, {GROQ_HOST: _status(401), NIM_HOST: _status(401)})
    orchestrator = _orchestrator()

    assert orchestrator.provider_names == ("groq", "nim")

    with pytest.raises(ProviderFailoverError) as excinfo:
        orchestrator.extract_claims(_wrapped())

    assert [attempt.provider for attempt in excinfo.value.attempts] == ["groq", "nim"]


# ---------------------------------------------------------------------------
# 9. Configuration precedence and no silent NIM primary
# ---------------------------------------------------------------------------


def test_prefixed_provider_config_wins_over_legacy_aliases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_API_KEY", "legacy-key")
    monkeypatch.setenv("LLM_BASE_URL", "https://legacy.example/v1")
    monkeypatch.setenv("EXTRACTOR_MODEL", "legacy-extractor")
    monkeypatch.setenv("CHECKER_MODEL", "legacy-checker")
    monkeypatch.setenv("GROQ_API_KEY", "groq-key")
    monkeypatch.setenv("GROQ_BASE_URL", GROQ_URL)
    monkeypatch.setenv("GROQ_EXTRACTOR_MODEL", "groq-extractor")
    monkeypatch.setenv("GROQ_CHECKER_MODEL", "groq-checker")

    config = resolve_provider_config("groq", is_primary=True)

    assert config == ProviderConfig(
        name="groq",
        api_key="groq-key",
        base_url=GROQ_URL,
        extractor_model="groq-extractor",
        checker_model="groq-checker",
    )


def test_provider_config_repr_redacts_api_key() -> None:
    config = ProviderConfig(
        name="groq",
        api_key="super-secret-key",
        base_url=GROQ_URL,
        extractor_model="groq-extractor",
        checker_model="groq-checker",
    )

    assert "super-secret-key" not in repr(config)
    assert config.api_key == "super-secret-key"


def test_legacy_aliases_apply_only_to_primary(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_API_KEY", "legacy-key")
    monkeypatch.setenv("LLM_BASE_URL", "https://legacy.example/v1")
    monkeypatch.setenv("EXTRACTOR_MODEL", "legacy-extractor")
    monkeypatch.setenv("CHECKER_MODEL", "legacy-checker")

    primary = resolve_provider_config("groq", is_primary=True)
    secondary = resolve_provider_config("nim", is_primary=False)

    assert primary.api_key == "legacy-key"
    assert primary.base_url == "https://legacy.example/v1"
    assert primary.extractor_model == "legacy-extractor"
    assert secondary.api_key == ""
    assert secondary.base_url == NIM_URL
    assert secondary.extractor_model.startswith("nvidia/")


def test_missing_primary_config_does_not_select_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("NIM_API_KEY", "nim-key")
    monkeypatch.setenv("NIM_BASE_URL", NIM_URL)

    with pytest.raises(RuntimeError, match="GROQ_API_KEY"):
        get_llm_client()
    with pytest.raises(RuntimeError, match="GROQ_API_KEY"):
        validate_llm_startup_config()


def test_legacy_nim_base_url_is_not_silently_treated_as_groq(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("LLM_API_KEY", "legacy-key")
    monkeypatch.setenv("LLM_BASE_URL", NIM_URL)

    with pytest.raises(RuntimeError, match="LLM_PRIMARY_PROVIDER=nim"):
        get_llm_client()


def test_invalid_primary_base_url_fails_configuration(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("GROQ_API_KEY", "groq-key")
    monkeypatch.setenv("GROQ_BASE_URL", "not-an-absolute-url")

    with pytest.raises(RuntimeError, match="GROQ_BASE_URL"):
        get_llm_client()


def test_factory_builds_ordered_failover_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("LLM_PRIMARY_PROVIDER", "groq")
    monkeypatch.setenv("LLM_SECONDARY_PROVIDER", "nim")
    monkeypatch.setenv("GROQ_API_KEY", "groq-key")
    monkeypatch.setenv("GROQ_BASE_URL", GROQ_URL)
    monkeypatch.setenv("GROQ_EXTRACTOR_MODEL", "groq-extractor")
    monkeypatch.setenv("GROQ_CHECKER_MODEL", "groq-checker")
    monkeypatch.setenv("NIM_API_KEY", "nim-key")
    monkeypatch.setenv("NIM_BASE_URL", NIM_URL)
    monkeypatch.setenv("NIM_EXTRACTOR_MODEL", "nim-extractor")
    monkeypatch.setenv("NIM_CHECKER_MODEL", "nim-checker")

    client = get_llm_client()

    assert isinstance(client, FailoverLLMClient)
    assert client.provider_names == ("groq", "nim")
    assert client.provider_name == "openai_compatible"


def test_factory_returns_single_client_without_secondary_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MOCK_LLM", "false")
    monkeypatch.setenv("GROQ_API_KEY", "groq-key")
    monkeypatch.setenv("GROQ_BASE_URL", GROQ_URL)

    client = get_llm_client()

    assert isinstance(client, OpenAICompatibleLLMClient)
    assert client.provider_name == "openai_compatible"
    assert client.base_url == GROQ_URL


def test_mock_mode_remains_available_without_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MOCK_LLM", "true")

    client = get_llm_client()
    validate_llm_startup_config()

    assert isinstance(client, MockLLMClient)
    assert client.provider_name == "mock"


# ---------------------------------------------------------------------------
# All operations use the same failover policy
# ---------------------------------------------------------------------------


def test_check_claim_fails_over_to_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _status(401), NIM_HOST: _ok_yes})
    orchestrator = _orchestrator()

    supported, tokens = orchestrator.check_claim("Budget is $4,500", "Budget is $4,500")

    assert supported is True
    assert tokens == 3
    assert fake.hosts == [GROQ_HOST, NIM_HOST]
    assert orchestrator.last_provider == "nim"


def test_retry_failed_items_fails_over_to_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(monkeypatch, {GROQ_HOST: _status(429), NIM_HOST: _ok_extraction})
    orchestrator = _orchestrator(retries=1)
    failed = [
        (
            ProposedItem(
                id="item-1",
                label="Unclear",
                category="Budget",
                text="Budget is $4,500",
                quote="$4,500",
                detail_keys=["budget"],
            ),
            ["QUOTE_NOT_FOUND"],
        )
    ]

    items, tokens = orchestrator.retry_failed_items(_wrapped(), failed)

    assert fake.hosts == [GROQ_HOST, GROQ_HOST, NIM_HOST]
    assert tokens == 42
    assert len(items) == 1
    assert orchestrator.last_provider == "nim"


def test_extract_reply_updates_fails_over_to_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _install(
        monkeypatch,
        {GROQ_HOST: _status(503), NIM_HOST: lambda url: _response(url, 200, "[]", tokens=5)},
    )
    orchestrator = _orchestrator(retries=1)

    proposals, tokens = orchestrator.extract_reply_updates([], _wrapped(), [])

    assert fake.hosts == [GROQ_HOST, GROQ_HOST, NIM_HOST]
    assert proposals == []
    assert tokens == 5
    assert orchestrator.last_provider == "nim"


# ---------------------------------------------------------------------------
# Structured failure integrates with the existing rules fallback
# ---------------------------------------------------------------------------


def test_pipeline_falls_back_to_rules_when_all_providers_fail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install(monkeypatch, {GROQ_HOST: _status(401), NIM_HOST: _status(401)})
    sanitised = sanitise_input(
        "Need a 5-page Shopify site. Budget is $4,500. Launch October 18."
    )

    result = run_verification_pipeline(sanitised, _orchestrator())

    assert result.mode == "rules_fallback"
    assert result.fallback_reason is not None
    assert result.fallback_reason.startswith("ProviderFailoverError")
    assert result.verified_items
