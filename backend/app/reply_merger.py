"""Sentence-level verification for client follow-up replies (never mutates state until accepted)."""

from __future__ import annotations

import re

from app.llm_client import BaseLLMClient, resolve_actual_provider
from app.rules_extractor import _question_is_addressed, extract_reply_updates_with_rules
from app.sanitiser import sanitise_input
from app.schemas import (
    BriefItem,
    MergeReplyResponse,
    ProposedItem,
    ProposedUpdate,
    QuestionItem,
    RejectedClaim,
    ReplySentence,
    TemporalRole,
)
from app.validators import TEMPORAL_ROLES, compute_quote_offsets, validate_item

_SENTENCE_RX = re.compile(r"(?:[^.!?\n]|\.(?!\s|$))+[.!?]?")


def split_reply_sentences(clean_reply: str) -> list[ReplySentence]:
    """Split sanitised reply into exact substring sentences with character offsets."""
    sentences: list[ReplySentence] = []
    for match in _SENTENCE_RX.finditer(clean_reply):
        raw_seg = match.group(0)
        trimmed = raw_seg.strip()
        if len(trimmed) <= 2:
            continue
        leading_ws = len(raw_seg) - len(raw_seg.lstrip())
        start = match.start() + leading_ws
        end = start + len(trimmed)
        sentences.append(ReplySentence(text=trimmed, start_offset=start, end_offset=end))
    return sentences


def _source_question_id(
    item_id: str,
    raw_proposal: dict,
    questions: list[QuestionItem],
) -> str | None:
    linked = [
        question
        for question in questions
        if question.linked_item_id == item_id and question.status == "open"
    ]
    linked_ids = {question.id for question in linked}
    requested = str(raw_proposal.get("source_question_id") or "").strip()
    return requested if requested and requested in linked_ids else None


def _validated_source_question_id(
    item_id: str,
    raw_proposal: dict,
    questions: list[QuestionItem],
    reply_quote: str,
) -> str | None:
    """Accept suggested provenance only when one linked open question fits the quote."""
    requested = _source_question_id(item_id, raw_proposal, questions)
    if requested is None:
        return None

    addressed = [
        question
        for question in questions
        if question.status == "open"
        and question.linked_item_id == item_id
        and _question_is_addressed(question, reply_quote)
    ]
    if len(addressed) != 1 or addressed[0].id != requested:
        return None
    return requested


def _preserved_temporal_role(item: BriefItem) -> TemporalRole | None:
    """Keep only an explicitly valid role; never infer one from reply text."""
    role = item.temporal_role
    return role if role in TEMPORAL_ROLES else None


def _sentence_grounded(
    reply_quote: str,
    offsets: tuple[int, int] | None,
    sentences: list[ReplySentence],
    sentence_texts: set[str],
) -> bool:
    """Confirm quote appears within a single extracted reply sentence."""
    if offsets is None or not reply_quote:
        return False
    if reply_quote in sentence_texts or any(reply_quote in s.text for s in sentences):
        return True
    start_off, end_off = offsets
    overlapping = [
        s for s in sentences if start_off < s.end_offset and end_off > s.start_offset
    ]
    return len(overlapping) == 1 and end_off <= overlapping[0].end_offset


def _process_raw_proposals(
    raw_proposals: list[dict],
    items_by_id: dict[str, BriefItem],
    clean_text: str,
    sentences: list[ReplySentence],
    sentence_texts: set[str],
    question_snapshot: list[QuestionItem],
    proposed_updates: list[ProposedUpdate],
    rejected_updates: list[RejectedClaim],
    answered_item_ids: set[str],
    blocked_sentence_spans: set[tuple[int, int]] | None = None,
) -> None:
    """Validate candidate reply proposals and append verified updates without duplicating items."""
    for raw in raw_proposals:
        if not isinstance(raw, dict):
            continue
        item_id = str(raw.get("item_id", ""))
        target_item = items_by_id.get(item_id)
        if target_item is None:
            # Never let fallback reassign a reply sentence that the LLM aimed at an
            # unknown or non-open item back onto a different open item.
            if blocked_sentence_spans is not None:
                out_of_scope_quote = str(raw.get("reply_quote") or "").strip()
                out_offsets = compute_quote_offsets(clean_text, out_of_scope_quote)
                if out_offsets is not None:
                    start_off, end_off = out_offsets
                    for sentence in sentences:
                        if start_off < sentence.end_offset and end_off > sentence.start_offset:
                            blocked_sentence_spans.add((sentence.start_offset, sentence.end_offset))
            continue
        if item_id in answered_item_ids:
            continue

        reply_quote = str(raw.get("reply_quote") or "").strip()
        proposed_text = str(raw.get("proposed_text") or reply_quote).strip()
        requested_label = str(raw.get("proposed_label") or "Confirmed")
        if requested_label not in {"Confirmed", "Unclear"}:
            requested_label = "Unclear"

        offsets = compute_quote_offsets(clean_text, reply_quote)
        if not _sentence_grounded(reply_quote, offsets, sentences, sentence_texts):
            rejected_updates.append(
                RejectedClaim(
                    id=f"reply-reject-{len(rejected_updates) + 1}",
                    category=target_item.category,
                    text=proposed_text,
                    quote=reply_quote or None,
                    error_codes=["QUOTE_NOT_FOUND"],
                    reason="Proposed reply quote was not found verbatim in any reply sentence.",
                    retry_attempts=0,
                )
            )
            continue

        candidate = ProposedItem(
            id=target_item.id,
            label=requested_label,  # type: ignore[arg-type]
            category=target_item.category,
            text=proposed_text,
            quote=reply_quote,
            reason=str(raw.get("reason") or ""),
            detail_keys=list(target_item.detail_keys),
            temporal_role=_preserved_temporal_role(target_item),
        )
        validation = validate_item(candidate, clean_text)

        if "NUMBER_MISMATCH" in validation.error_codes:
            rejected_updates.append(
                RejectedClaim(
                    id=f"reply-reject-{len(rejected_updates) + 1}",
                    category=target_item.category,
                    text=proposed_text,
                    quote=reply_quote,
                    error_codes=list(validation.error_codes),
                    reason="Reply claim numbers or dates did not match the verbatim reply sentence.",
                    retry_attempts=0,
                )
            )
            continue

        if "CLAIM_NOT_SUPPORTED" in validation.error_codes:
            rejected_updates.append(
                RejectedClaim(
                    id=f"reply-reject-{len(rejected_updates) + 1}",
                    category=target_item.category,
                    text=proposed_text,
                    quote=reply_quote,
                    error_codes=list(validation.error_codes),
                    reason="Proposed reply claim was not supported by the verbatim reply sentence.",
                    retry_attempts=0,
                )
            )
            continue

        # If reply itself contains vague/relative terms, enforce Unclear (never auto-confirm vague replies).
        final_label = validation.enforced_label
        reason = str(raw.get("reason") or "Verified against exact client reply sentence.")
        if "VAGUE_TERM_CONFIRMED" in validation.error_codes:
            final_label = "Unclear"
            reason = validation.reason or "Reply still contains vague or relative phrasing."

        start_offset, end_offset = offsets  # type: ignore[misc]
        answered_item_ids.add(target_item.id)
        proposed_updates.append(
            ProposedUpdate(
                item_id=target_item.id,
                category=target_item.category,
                current_label=target_item.label,
                proposed_label=final_label,
                current_text=target_item.text,
                proposed_text=proposed_text,
                reply_quote=reply_quote,
                start_offset=start_offset,
                end_offset=end_offset,
                temporal_role=validation.temporal_role,
                source_question_id=_validated_source_question_id(
                    target_item.id, raw, question_snapshot, reply_quote
                ),
                verified=True,
                reason=reason,
            )
        )


def merge_client_reply(
    items: list[BriefItem],
    raw_reply: str,
    llm_client: BaseLLMClient,
    questions: list[QuestionItem] | None = None,
) -> MergeReplyResponse:
    """Propose verified updates from a client reply without mutating input items."""
    question_snapshot = questions or []
    # Deep-copy input items to guarantee zero state mutation until user explicitly accepts.
    unchanged_items = [
        item.model_copy(
            deep=True,
            update={"temporal_role": _preserved_temporal_role(item)},
        )
        for item in items
    ]
    sanitised = sanitise_input(raw_reply)
    sentences = split_reply_sentences(sanitised.clean_text)
    sentence_texts = {s.text for s in sentences}

    open_items = [item for item in unchanged_items if item.label != "Confirmed"]
    if not open_items or not sentences:
        return MergeReplyResponse(
            sentences=sentences,
            proposed_updates=[],
            rejected_updates=[],
            items=unchanged_items,
            meta={"provider": "none", "actual_provider": "none",
                  "rules_fallback_used": False, "provider_attempts": []},
        )

    llm_failed = False
    try:
        raw_proposals, reply_tokens = llm_client.extract_reply_updates(
            open_items=open_items,
            wrapped_reply=sanitised.wrapped_prompt,
            sentences=sentences,
            questions=question_snapshot,
        )
    except Exception as exc:
        llm_failed = True
        reply_tokens = int(getattr(exc, "token_usage", 0) or 0)
        raw_proposals = []

    items_by_id = {item.id: item for item in open_items}
    proposed_updates: list[ProposedUpdate] = []
    rejected_updates: list[RejectedClaim] = []
    answered_item_ids: set[str] = set()
    blocked_sentence_spans: set[tuple[int, int]] = set()

    _process_raw_proposals(
        raw_proposals=raw_proposals,
        items_by_id=items_by_id,
        clean_text=sanitised.clean_text,
        sentences=sentences,
        sentence_texts=sentence_texts,
        question_snapshot=question_snapshot,
        proposed_updates=proposed_updates,
        rejected_updates=rejected_updates,
        answered_item_ids=answered_item_ids,
        blocked_sentence_spans=blocked_sentence_spans,
    )
    llm_verified_update_count = len(proposed_updates)

    # Run deterministic fallback for genuinely unanswered open items (when LLM output is
    # empty, partial, or rejected for ordinary validation reasons), excluding any reply
    # sentences that the LLM targeted at an unknown or non-open item.
    remaining_open_items = [item for item in open_items if item.id not in answered_item_ids]
    fallback_sentences = [
        s
        for s in sentences
        if (s.start_offset, s.end_offset) not in blocked_sentence_spans
    ]
    if remaining_open_items and fallback_sentences:
        fallback_proposals = extract_reply_updates_with_rules(
            remaining_open_items, fallback_sentences, question_snapshot
        )
        _process_raw_proposals(
            raw_proposals=fallback_proposals,
            items_by_id=items_by_id,
            clean_text=sanitised.clean_text,
            sentences=sentences,
            sentence_texts=sentence_texts,
            question_snapshot=question_snapshot,
            proposed_updates=proposed_updates,
            rejected_updates=rejected_updates,
            answered_item_ids=answered_item_ids,
        )

    rules_fallback_used = bool(llm_failed or (remaining_open_items and fallback_sentences))
    rules_only_result = llm_failed or (
        llm_client.provider_name != "mock"
        and rules_fallback_used
        and llm_verified_update_count == 0
    )
    actual_provider = resolve_actual_provider(llm_client, rules_fallback=rules_only_result)

    return MergeReplyResponse(
        sentences=sentences,
        proposed_updates=proposed_updates,
        rejected_updates=rejected_updates,
        items=unchanged_items,
        meta={
            "provider": actual_provider,
            "actual_provider": actual_provider,
            "rules_fallback_used": rules_fallback_used,
            "fallback_reason": "provider_error" if llm_failed else None,
            "token_usage": {"total_tokens": reply_tokens},
            "provider_attempts": [
                {"provider": a.provider, "operation": a.operation, "outcome": a.outcome,
                 "status_code": a.status_code, "latency_ms": a.latency_ms,
                 "tokens": a.tokens, "error_type": a.error_type}
                for a in getattr(llm_client, "all_provider_attempts", ())
            ],
        },
    )
