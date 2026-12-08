"""Reply merging must preserve temporal roles without inferring commitments."""

from __future__ import annotations

from app.llm_client import MockLLMClient
from app.reply_merger import merge_client_reply
from app.schemas import BriefItem, QuestionItem


class ExplicitReplyLLM(MockLLMClient):
    def extract_reply_updates(self, open_items, wrapped_reply, sentences, questions=None):
        return [
            {
                "item_id": "m-deadline",
                "proposed_label": "Confirmed",
                "proposed_text": "Launch is October 18.",
                "reply_quote": "Launch is October 18.",
                "source_question_id": "q-deadline",
                "reason": "Reply provides a launch date.",
            }
        ], 10


def _deadline_item(temporal_role: str | None) -> BriefItem:
    return BriefItem(
        id="m-deadline",
        label="Unclear",
        category="Deadline",
        text="Launch date to be confirmed",
        quote="Launch date to be confirmed",
        detail_keys=["deadline"],
        temporal_role=temporal_role,  # type: ignore[arg-type]
    )


def _question() -> QuestionItem:
    return QuestionItem(
        id="q-deadline",
        priority="must",
        status="open",
        text="What is the launch date?",
        linked_item_id="m-deadline",
        source_quote=None,
    )


def _merge(item: BriefItem):
    return merge_client_reply(
        [item],
        "Launch is October 18.",
        ExplicitReplyLLM(),
        questions=[_question()],
    )


def test_commitment_role_is_preserved_after_date_reply() -> None:
    response = _merge(_deadline_item("commitment"))

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].temporal_role == "commitment"
    assert response.proposed_updates[0].proposed_label == "Confirmed"


def test_historical_role_is_preserved() -> None:
    response = _merge(_deadline_item("historical"))

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].temporal_role == "historical"


def test_reference_role_is_preserved() -> None:
    response = _merge(_deadline_item("reference"))

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].temporal_role == "reference"


def test_missing_role_and_explicit_date_does_not_become_commitment() -> None:
    response = _merge(_deadline_item(None))

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].temporal_role is None
    assert response.proposed_updates[0].proposed_label == "Unclear"


def test_invalid_role_cannot_become_commitment() -> None:
    item = _deadline_item(None)
    item.temporal_role = "bogus"  # type: ignore[assignment]
    response = _merge(item)

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].temporal_role is None
    assert response.proposed_updates[0].proposed_label == "Unclear"
    assert response.items[0].temporal_role is None
