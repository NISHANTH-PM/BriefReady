"""Claim-verification integrity regression tests.

These tests prove that an unavailable, failed, timed-out, or malformed claim
checker can never leave an unverified claim marked ``Confirmed``. All providers
are scripted in-process; no network calls or real credentials are used.
"""

from __future__ import annotations

import httpx
import pytest

from app.llm_client import (
    BaseLLMClient,
    CheckerResponseError,
    FailoverLLMClient,
    OpenAICompatibleLLMClient,
)
from app.sanitiser import sanitise_input
from app.schemas import BriefItem, ProposedItem, QuestionItem, ReplySentence
from app.state_machine import run_verification_pipeline

SOURCE = "We have a budget of $4,500 for the project."
CLAIM_ID = "claim-1"


def _item() -> ProposedItem:
    """A Confirmed item whose claim is grounded but not identical to its quote."""
    return ProposedItem(
        id=CLAIM_ID,
        label="Confirmed",
        category="Budget",
        text="Budget is $4,500",
        quote=SOURCE,
        detail_keys=["budget"],
    )


def _http_error(status_code: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "https://provider.invalid/chat/completions")
    response = httpx.Response(status_code, request=request)
    return httpx.HTTPStatusError(
        f"simulated {status_code}", request=request, response=response
    )


class ScriptedProvider(BaseLLMClient):
    """Provider that returns one claim and runs a scripted checker behavior."""

    def __init__(self, checker, *, label: str = "provider") -> None:
        self.provider_name = "openai_compatible"
        self.extractor_model = f"{label}-extractor"
        self.checker_model = f"{label}-checker"
        self._checker = checker
        self.extract_calls = 0
        self.checker_calls = 0
        self.retry_calls = 0

    def extract_claims(self, wrapped_prompt: str) -> tuple[list[ProposedItem], int]:
        self.extract_calls += 1
        return [_item().model_copy(deep=True)], 10

    def retry_failed_items(
        self,
        wrapped_prompt: str,
        failed_items: list[tuple[ProposedItem, list[str]]],
    ) -> tuple[list[ProposedItem], int]:
        self.retry_calls += 1
        return [item.model_copy(deep=True) for item, _ in failed_items], 5

    def check_claim(self, quote: str, claim: str) -> tuple[bool, int]:
        self.checker_calls += 1
        if isinstance(self._checker, BaseException):
            raise self._checker
        return self._checker(quote, claim)

    def extract_reply_updates(
        self,
        open_items: list[BriefItem],
        wrapped_reply: str,
        sentences: list[ReplySentence],
        questions: list[QuestionItem] | None = None,
    ) -> tuple[list[dict], int]:
        return [], 0


def _run(groq, nim=None):
    providers = [("groq", groq)]
    if nim is not None:
        providers.append(("nim", nim))
    client = FailoverLLMClient(providers)
    return run_verification_pipeline(sanitise_input(SOURCE), client), client


def _verified_claim(result):
    return next(item for item in result.verified_items if item.id == CLAIM_ID)


def _assert_never_confirmed(result) -> None:
    assert not any(item.label == "Confirmed" for item in result.verified_items)


# ---------------------------------------------------------------------------
# Positive paths: real verification still confirms claims
# ---------------------------------------------------------------------------


def test_successful_groq_verification_confirms_claim() -> None:
    groq = ScriptedProvider(lambda quote, claim: (True, 7), label="groq")
    nim = ScriptedProvider(AssertionError("NIM must not be called"), label="nim")

    result, client = _run(groq, nim)

    item = _verified_claim(result)
    assert item.label == "Confirmed"
    assert item.quote == SOURCE
    assert groq.checker_calls == 1
    assert nim.checker_calls == 0
    assert client.last_provider == "groq"
    assert result.telemetry.stopped_reason == "all_passed"
    assert [d["outcome"] for d in result.checker_diagnostics] == ["supported"]


def test_groq_failure_falls_over_to_successful_nim_verification() -> None:
    groq = ScriptedProvider(_http_error(401), label="groq")
    nim = ScriptedProvider(lambda quote, claim: (True, 9), label="nim")

    result, client = _run(groq, nim)

    item = _verified_claim(result)
    assert item.label == "Confirmed"
    assert groq.checker_calls == 1
    assert nim.checker_calls == 1
    assert client.last_provider == "nim"
    assert result.telemetry.stopped_reason == "all_passed"


def test_mock_mode_still_confirms_deterministically_valid_claims() -> None:
    from app.llm_client import MockLLMClient

    result = run_verification_pipeline(
        sanitise_input("Budget is $4,500."),
        MockLLMClient(),
    )

    assert any(item.label == "Confirmed" and item.quote for item in result.verified_items)
    assert result.telemetry.stopped_reason == "all_passed"


# ---------------------------------------------------------------------------
# Explicit rejection keeps the existing rejection semantics
# ---------------------------------------------------------------------------


def test_explicit_checker_rejection_rejects_claim_without_failover() -> None:
    groq = ScriptedProvider(lambda quote, claim: (False, 4), label="groq")
    nim = ScriptedProvider(AssertionError("NO is a verdict, not a provider failure"), label="nim")

    result, _ = _run(groq, nim)

    _assert_never_confirmed(result)
    assert [claim.id for claim in result.rejected_claims] == [CLAIM_ID]
    assert "CLAIM_NOT_SUPPORTED" in result.rejected_claims[0].error_codes
    assert nim.checker_calls == 0
    assert result.checker_diagnostics
    assert all(d["outcome"] == "rejected" for d in result.checker_diagnostics)


# ---------------------------------------------------------------------------
# Unavailable / invalid / timed-out verification must never confirm
# ---------------------------------------------------------------------------


def test_both_providers_failing_downgrades_claim_to_unclear() -> None:
    groq = ScriptedProvider(_http_error(503), label="groq")
    nim = ScriptedProvider(_http_error(503), label="nim")

    result, client = _run(groq, nim)

    item = _verified_claim(result)
    assert item.label == "Unclear"
    assert item.downgraded is True
    assert item.quote == SOURCE
    assert item.start_offset is not None and item.end_offset is not None
    assert "unverified" in item.reason.lower()
    assert "CLAIM_PROVIDER_UNAVAILABLE" in result.telemetry.error_codes
    assert result.telemetry.stopped_reason == "checker_unverified"
    assert result.rejected_claims == []
    assert client.last_provider is None
    assert result.checker_diagnostics[0]["outcome"] == "provider_unavailable"


def test_checker_timeout_downgrades_claim_to_unclear() -> None:
    groq = ScriptedProvider(httpx.ReadTimeout("simulated timeout"), label="groq")
    nim = ScriptedProvider(httpx.ReadTimeout("simulated timeout"), label="nim")

    result, _ = _run(groq, nim)

    item = _verified_claim(result)
    assert item.label == "Unclear"
    assert "CLAIM_CHECKER_TIMEOUT" in result.telemetry.error_codes
    assert result.checker_diagnostics[0]["outcome"] == "timeout"
    _assert_never_confirmed(result)


def test_malformed_checker_output_is_invalid_not_rejected_or_confirmed() -> None:
    groq = ScriptedProvider(CheckerResponseError("unrecognized verdict"), label="groq")
    nim = ScriptedProvider(CheckerResponseError("unrecognized verdict"), label="nim")

    result, _ = _run(groq, nim)

    item = _verified_claim(result)
    assert item.label == "Unclear"
    assert "CLAIM_CHECKER_INVALID_RESPONSE" in result.telemetry.error_codes
    assert result.checker_diagnostics[0]["outcome"] == "invalid_response"
    # Invalid output is not an explicit rejection, so it is downgraded rather than rejected.
    assert result.rejected_claims == []
    _assert_never_confirmed(result)


def test_malformed_primary_output_fails_over_to_valid_nim_verification() -> None:
    groq = ScriptedProvider(CheckerResponseError("unrecognized verdict"), label="groq")
    nim = ScriptedProvider(lambda quote, claim: (True, 6), label="nim")

    result, client = _run(groq, nim)

    assert _verified_claim(result).label == "Confirmed"
    assert nim.checker_calls == 1
    assert client.last_provider == "nim"


def test_checker_budget_exhaustion_downgrades_without_calling_checker() -> None:
    groq = ScriptedProvider(lambda quote, claim: (True, 7), label="groq")
    client = FailoverLLMClient([("groq", groq)])

    result = run_verification_pipeline(
        sanitise_input(SOURCE),
        client,
        max_tokens=1,
    )

    item = _verified_claim(result)
    assert item.label == "Unclear"
    assert groq.checker_calls == 0
    assert "CLAIM_CHECKER_BUDGET_EXHAUSTED" in result.telemetry.error_codes
    assert result.telemetry.stopped_reason == "budget_exhausted"
    assert [d["outcome"] for d in result.checker_diagnostics] == ["budget_exhausted"]
    _assert_never_confirmed(result)


@pytest.mark.parametrize(
    "failure",
    [
        RuntimeError("unknown checker fault"),
        httpx.ReadTimeout("timeout"),
        httpx.ConnectError("connection failed"),
        CheckerResponseError("malformed"),
        _http_error(500),
    ],
    ids=["runtime", "timeout", "transport", "malformed", "http-500"],
)
def test_no_failure_mode_can_leave_a_claim_confirmed(failure: BaseException) -> None:
    groq = ScriptedProvider(failure, label="groq")
    nim = ScriptedProvider(failure, label="nim")

    result, _ = _run(groq, nim)

    _assert_never_confirmed(result)
    assert all(item.quote for item in result.verified_items)
    assert result.telemetry.error_codes


# ---------------------------------------------------------------------------
# Parser contract: only YES/NO verdicts are accepted
# ---------------------------------------------------------------------------


def test_check_claim_parser_accepts_yes_and_no(monkeypatch: pytest.MonkeyPatch) -> None:
    client = OpenAICompatibleLLMClient(api_key="test-key-not-real")

    monkeypatch.setattr(client, "_chat", lambda **_kwargs: ("YES", 3))
    assert client.check_claim("quote", "claim") == (True, 3)

    monkeypatch.setattr(client, "_chat", lambda **_kwargs: ("NO.", 4))
    assert client.check_claim("quote", "claim") == (False, 4)


@pytest.mark.parametrize("verdict", ["", "MAYBE", "I cannot answer", "YESSS", "**YES**"])
def test_check_claim_parser_rejects_unrecognized_verdicts(
    monkeypatch: pytest.MonkeyPatch,
    verdict: str,
) -> None:
    client = OpenAICompatibleLLMClient(api_key="test-key-not-real")
    monkeypatch.setattr(client, "_chat", lambda **_kwargs: (verdict, 2))

    with pytest.raises(CheckerResponseError):
        client.check_claim("quote", "claim")


def test_check_claim_treats_malformed_provider_payload_as_invalid_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = OpenAICompatibleLLMClient(api_key="test-key-not-real")

    def _broken_chat(**_kwargs):
        raise KeyError("choices")

    monkeypatch.setattr(client, "_chat", _broken_chat)

    with pytest.raises(CheckerResponseError):
        client.check_claim("quote", "claim")
