"""Reply provenance tests: proposals must stay tied to their item and question."""

from __future__ import annotations

from app.llm_client import MockLLMClient
from app.reply_merger import merge_client_reply
from app.schemas import BriefItem, QuestionItem


def _deadline_item() -> BriefItem:
    return BriefItem(
        id="m-deadline",
        label="Missing",
        category="Deadline",
        text="No deadline stated",
        detail_keys=["deadline"],
        temporal_role="commitment",
    )


def _question(question_id: str, linked_item_id: str) -> QuestionItem:
    return QuestionItem(
        id=question_id,
        priority="must",
        status="open",
        text="What is the launch date?",
        linked_item_id=linked_item_id,
        source_quote=None,
    )


def test_explicit_question_provenance_is_preserved() -> None:
    class ExplicitQuestionLLM(MockLLMClient):
        def extract_reply_updates(self, open_items, wrapped_reply, sentences):
            return [
                {
                    "item_id": "m-deadline",
                    "proposed_label": "Confirmed",
                    "proposed_text": "Launch is October 18.",
                    "reply_quote": "Launch is October 18.",
                    "source_question_id": "q-deadline",
                    "reason": "Reply answers the deadline question.",
                }
            ], 10

    response = merge_client_reply(
        [_deadline_item()],
        "Launch is October 18.",
        ExplicitQuestionLLM(),
        questions=[
            _question("q-other", "other-item"),
            _question("q-deadline", "m-deadline"),
        ],
    )

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].source_question_id == "q-deadline"
    assert response.proposed_updates[0].temporal_role == "commitment"


def test_missing_question_provenance_is_not_guessed() -> None:
    response = merge_client_reply(
        [_deadline_item()],
        "Launch is October 18.",
        MockLLMClient(),
        questions=[_question("q-deadline", "m-deadline")],
    )

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].source_question_id is None


def test_unrelated_source_question_is_not_attached() -> None:
    class UnrelatedQuestionLLM(MockLLMClient):
        def extract_reply_updates(self, open_items, wrapped_reply, sentences):
            return [
                {
                    "item_id": "m-deadline",
                    "proposed_label": "Confirmed",
                    "proposed_text": "Launch is October 18.",
                    "reply_quote": "Launch is October 18.",
                    "source_question_id": "q-other",
                    "reason": "Reply addresses the deadline.",
                }
            ], 10

    response = merge_client_reply(
        [_deadline_item()],
        "Launch is October 18.",
        UnrelatedQuestionLLM(),
        questions=[_question("q-other", "other-item")],
    )

    assert len(response.proposed_updates) == 1
    assert response.proposed_updates[0].source_question_id is None


def test_reply_cannot_update_an_item_outside_the_open_snapshot() -> None:
    class UnknownItemLLM(MockLLMClient):
        def extract_reply_updates(self, open_items, wrapped_reply, sentences):
            return [
                {
                    "item_id": "not-open",
                    "proposed_label": "Confirmed",
                    "proposed_text": "Launch is October 18.",
                    "reply_quote": "Launch is October 18.",
                    "reason": "Attempted unrelated update.",
                }
            ], 10

    response = merge_client_reply(
        [_deadline_item()],
        "Launch is October 18.",
        UnknownItemLLM(),
        questions=[_question("q-deadline", "m-deadline")],
    )

    assert response.proposed_updates == []
