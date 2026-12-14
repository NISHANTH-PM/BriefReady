"""Sentence-level verification for client follow-up replies (never mutates state until accepted)."""

from __future__ import annotations

import re

from app.llm_client import BaseLLMClient
from app.rules_extractor import (
    _INJECTION_LINE_RX,
    _MONEY_RX,
    _PAGES_COUNT_RX,
    _UNCURRENCED_BUDGET_RX,
    HEDGE_UNCERTAINTY_RX,
    REVISION_CUE_RX,
    _question_is_addressed,
    extract_reply_updates_with_rules,
)
from app.sanitiser import sanitise_input
from app.schemas import (
    BriefItem,
    MergeReplyResponse,
    ProposedItem,
    ProposedUpdate,
    QuestionItem,
    RejectedClaim,
    ReplyConflict,
    ReplySentence,
    TemporalRole,
    UnansweredQuestion,
)
from app.state_machine import format_llm_fallback_reason
from app.validators import (
    _CURRENCY_CANONICAL,
    _CURRENCY_SYMBOL_RX,
    _WRITTEN_NUM_MAP,
    HARD_DATE_RX,
    TEMPORAL_ROLES,
    _normalize_number,
    compute_quote_offsets,
    find_relative_dates,
    validate_item,
)

_SENTENCE_RX = re.compile(r"(?:[^.!?\n]|\.(?!\s|$))+[.!?]?")
_NON_CONFLICT_BUDGET_CTX_RX = re.compile(
    r"\b(?:per\s+month|monthly|annual(?:ly)?|hosting|app\s+fee|subscription|last\s+year|"
    r"previous(?:ly)?|old\s+site|spent\s+earlier|phase\s*[12])\b|/(?:mo|month|yr|year)\b",
    re.IGNORECASE,
)
_HISTORICAL_DATE_CTX_RX = re.compile(
    r"\b(?:previous|prior|past|earlier|former|old|last)\s+(?:\w+\s+){0,2}"
    r"(?:launch|event|poster|video|cut|edit|logo|asset|file|beta|store)\b"
    r"|\b(?:was|were|happened|occurred|took\s+place|finished|ended)\b",
    re.IGNORECASE,
)
_DEADLINE_CTX_RX = re.compile(
    r"\b(?:deadline|due|target|launch|go\s+live|deliver(?:y)?|finish|complete|"
    r"instead\s+of|moved|pushed|postponed|rescheduled)\b",
    re.IGNORECASE,
)
_NO_RUSH_CTX_RX = re.compile(
    r"\b(?:no\s+rush|no\s+hurry|whenever|take\s+your\s+time|not\s+urgent|flexible\s+timeline)\b",
    re.IGNORECASE,
)
_MONOLITHIC_PLATFORM_RX = re.compile(
    r"\b(Shopify|WordPress|WooCommerce|Wix|Webflow|Squarespace)\b",
    re.IGNORECASE,
)
_PLATFORM_MIGRATION_RX = re.compile(
    r"\b(?:migrat\w*|integrat\w*|connect\w*|sync\w*|headless)\b",
    re.IGNORECASE,
)
_PLATFORM_REPLACE_RX = re.compile(
    r"\b(?:switch(?:ing)?\s+to|instead\s+of|rather\s+than|replace|no\s+longer|actually)\b",
    re.IGNORECASE,
)
_APPROVER_EXTRACT_RX = re.compile(
    r"\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+approves?\b"
    r"|\b(?:approved|sign[- ]?off)\s+by\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b"
)
_NEGATION_CANCEL_RX = re.compile(
    r"\b(?:no\s+longer|cancel|drop|remove|don'?t\s+need|do\s+not\s+need|without|skip)\b",
    re.IGNORECASE,
)
_MONTH_MAP = {
    "jan": "jan", "january": "jan",
    "feb": "feb", "february": "feb",
    "mar": "mar", "march": "mar",
    "apr": "apr", "april": "apr",
    "may": "may",
    "jun": "jun", "june": "jun",
    "jul": "jul", "july": "jul",
    "aug": "aug", "august": "aug",
    "sep": "sep", "sept": "sep", "september": "sep",
    "oct": "oct", "october": "oct",
    "nov": "nov", "november": "nov",
    "dec": "dec", "december": "dec",
}
_MONTH_NUM_TO_ABBR = {
    1: "jan", 2: "feb", 3: "mar", 4: "apr", 5: "may", 6: "jun",
    7: "jul", 8: "aug", 9: "sep", 10: "oct", 11: "nov", 12: "dec",
}
_NUM_EXTRACT_RX = re.compile(
    r"\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:k|m|b|lakh|lakhs|cr|crore))?\b",
    re.IGNORECASE,
)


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

        if reply_quote and _INJECTION_LINE_RX.search(reply_quote):
            rejected_updates.append(
                RejectedClaim(
                    id=f"reply-reject-{len(rejected_updates) + 1}",
                    category=target_item.category,
                    text=proposed_text,
                    quote=reply_quote,
                    error_codes=["CLAIM_NOT_SUPPORTED"],
                    reason="Reply quote contains prompt-injection phrasing and cannot be accepted.",
                    retry_attempts=0,
                )
            )
            continue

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

        start_offset, end_offset = offsets  # type: ignore[misc]
        matched_quote = clean_text[start_offset:end_offset]

        candidate = ProposedItem(
            id=target_item.id,
            label=requested_label,  # type: ignore[arg-type]
            category=target_item.category,
            text=proposed_text,
            quote=matched_quote,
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
                    quote=matched_quote,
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
                    quote=matched_quote,
                    error_codes=list(validation.error_codes),
                    reason="Proposed reply claim was not supported by the verbatim reply sentence.",
                    retry_attempts=0,
                )
            )
            continue

        # If reply itself contains vague/relative terms or hedging, enforce Unclear (never auto-confirm).
        final_label = validation.enforced_label
        reason = str(raw.get("reason") or "Verified against exact client reply sentence.")
        if "VAGUE_TERM_CONFIRMED" in validation.error_codes:
            final_label = "Unclear"
            reason = validation.reason or "Reply still contains vague or relative phrasing."
        elif final_label == "Confirmed" and HEDGE_UNCERTAINTY_RX.search(matched_quote):
            final_label = "Unclear"
            reason = "Reply uses uncertain/tentative phrasing — kept as Unclear for confirmation."

        answered_item_ids.add(target_item.id)
        proposed_updates.append(
            ProposedUpdate(
                item_id=target_item.id,
                category=target_item.category,
                current_label=target_item.label,
                proposed_label=final_label,
                current_text=target_item.text,
                proposed_text=proposed_text,
                reply_quote=matched_quote,
                start_offset=start_offset,
                end_offset=end_offset,
                temporal_role=validation.temporal_role,
                source_question_id=_validated_source_question_id(
                    target_item.id, raw, question_snapshot, matched_quote
                ),
                verified=True,
                reason=reason,
            )
        )


def _extract_money_values(text: str) -> list[tuple[str, str | None]]:
    """Extract normalized (amount, currency) pairs from non-recurring budget expressions."""
    values: list[tuple[str, str | None]] = []
    seen_spans: list[tuple[int, int]] = []
    for rx in (_MONEY_RX, _UNCURRENCED_BUDGET_RX):
        for match in rx.finditer(text):
            if any(not (match.end() <= s or match.start() >= e) for s, e in seen_spans):
                continue
            ctx = text[max(0, match.start() - 36) : min(len(text), match.end() + 36)]
            if _NON_CONFLICT_BUDGET_CTX_RX.search(ctx):
                continue
            snippet = match.group(0)
            nums = _NUM_EXTRACT_RX.findall(snippet)
            if not nums:
                continue
            seen_spans.append((match.start(), match.end()))
            curr_match = _CURRENCY_SYMBOL_RX.search(snippet)
            currency = (
                _CURRENCY_CANONICAL.get(curr_match.group(1).lower())
                if curr_match
                else None
            )
            values.append((_normalize_number(nums[0]), currency))
    return values


def _extract_canonical_dates(text: str) -> list[tuple[str, int, str | None]]:
    """Extract normalized (month_key, day, year) tuples from hard dates."""
    dates: list[tuple[str, int, str | None]] = []
    for match in HARD_DATE_RX.finditer(text):
        token = match.group(0).strip()
        iso = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", token)
        if iso:
            year, month_num, day = iso.group(1), int(iso.group(2)), int(iso.group(3))
            dates.append((_MONTH_NUM_TO_ABBR.get(month_num, str(month_num)), day, year))
            continue
        slash = re.fullmatch(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?", token)
        if slash:
            m_num, d_num, year = int(slash.group(1)), int(slash.group(2)), slash.group(3)
            dates.append((_MONTH_NUM_TO_ABBR.get(m_num, str(m_num)), d_num, year))
            continue
        month_first = re.search(r"([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?", token)
        if month_first:
            mon = _MONTH_MAP.get(month_first.group(1).lower(), month_first.group(1)[:3].lower())
            dates.append((mon, int(month_first.group(2)), month_first.group(3)))
            continue
        day_first = re.search(r"(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?(?:,?\s+(\d{4}))?", token)
        if day_first:
            mon = _MONTH_MAP.get(day_first.group(2).lower(), day_first.group(2)[:3].lower())
            dates.append((mon, int(day_first.group(1)), day_first.group(3)))
    return dates


def _extract_page_counts(text: str) -> list[int]:
    counts: list[int] = []
    for match in _PAGES_COUNT_RX.finditer(text):
        raw_num = match.group(1).lower()
        norm = _WRITTEN_NUM_MAP.get(raw_num, raw_num)
        if norm.isdigit():
            counts.append(int(norm))
    return counts


def _detect_reply_conflicts(
    unchanged_items: list[BriefItem],
    sentences: list[ReplySentence],
    proposed_updates: list[ProposedUpdate],
    has_revision_cue: bool,
) -> list[ReplyConflict]:
    """Detect conflicts where the client reply contradicts already-Confirmed brief items."""
    safe_sentences = [s for s in sentences if not _INJECTION_LINE_RX.search(s.text)]
    confirmed_items = [item for item in unchanged_items if item.label == "Confirmed"]
    if not confirmed_items or not safe_sentences:
        return []

    conflicts: list[ReplyConflict] = []
    conflicted_item_ids: set[str] = set()

    def add_conflict(item: BriefItem, reply_quote: str, explanation: str) -> None:
        if item.id in conflicted_item_ids:
            return
        conflicted_item_ids.add(item.id)
        conflicts.append(
            ReplyConflict(
                id=f"conflict-{item.id}",
                item_id=item.id,
                category=item.category,
                existing_value=item.text,
                existing_quote=item.quote or item.reply_quote,
                reply_quote=reply_quote,
                explanation=explanation,
                is_explicit_revision=bool(REVISION_CUE_RX.search(reply_quote)),
            )
        )

    for item in confirmed_items:
        cat_lower = item.category.lower()
        existing_src = item.quote or item.reply_quote or item.text

        # 1. Budget conflict
        if cat_lower in {"budget", "budget covers"} or "budget" in item.detail_keys:
            existing_money = _extract_money_values(existing_src) or _extract_money_values(item.text)
            if existing_money:
                existing_nums = {num for num, _ in existing_money}
                existing_currencies = {curr for _, curr in existing_money if curr is not None}
                for s in safe_sentences:
                    reply_money = _extract_money_values(s.text)
                    if not reply_money:
                        continue
                    differs_num = any(num not in existing_nums for num, _ in reply_money)
                    differs_curr = any(
                        curr is not None and existing_currencies and curr not in existing_currencies
                        for _, curr in reply_money
                    )
                    if differs_num or differs_curr:
                        add_conflict(
                            item,
                            s.text,
                            f'Reply states "{s.text}" which conflicts with confirmed budget "{item.quote or item.text}".',
                        )
                        break

        # 2. Commitment deadline conflict
        elif item.temporal_role == "commitment" and (
            cat_lower in {"deadline", "date", "timeline"} or "deadline" in item.detail_keys
        ):
            existing_dates = _extract_canonical_dates(existing_src) or _extract_canonical_dates(item.text)
            if existing_dates:
                existing_md = {(m, d) for m, d, _ in existing_dates}
                existing_years = {(m, d, y) for m, d, y in existing_dates if y is not None}
                for s in safe_sentences:
                    if _HISTORICAL_DATE_CTX_RX.search(s.text):
                        continue
                    is_bare_date = bool(HARD_DATE_RX.fullmatch(s.text.strip(" .!?")))
                    if not (_DEADLINE_CTX_RX.search(s.text) or is_bare_date):
                        continue
                    reply_dates = _extract_canonical_dates(s.text)
                    if reply_dates:
                        differs_date = any(
                            (m, d) not in existing_md
                            or (y is not None and existing_years and (m, d, y) not in existing_years)
                            for m, d, y in reply_dates
                        )
                        if differs_date:
                            add_conflict(
                                item,
                                s.text,
                                f'Reply states "{s.text}" which conflicts with confirmed deadline "{item.quote or item.text}".',
                            )
                            break
                    elif find_relative_dates(s.text) or _NO_RUSH_CTX_RX.search(s.text):
                        add_conflict(
                            item,
                            s.text,
                            f'Reply introduces an unspecific/conflicting timeline ("{s.text}") against confirmed deadline "{item.quote or item.text}".',
                        )
                        break

        # 3. Competing monolithic platform conflict
        elif cat_lower == "platform" or "platform" in item.detail_keys:
            existing_platforms = {m.group(1).lower() for m in _MONOLITHIC_PLATFORM_RX.finditer(existing_src)}
            if existing_platforms:
                for s in safe_sentences:
                    reply_platforms = {m.group(1).lower() for m in _MONOLITHIC_PLATFORM_RX.finditer(s.text)}
                    if not reply_platforms or reply_platforms.issubset(existing_platforms):
                        continue
                    if _PLATFORM_MIGRATION_RX.search(s.text) and not _PLATFORM_REPLACE_RX.search(s.text):
                        continue
                    add_conflict(
                        item,
                        s.text,
                        f'Reply specifies a conflicting platform ("{s.text}") against confirmed platform "{item.quote or item.text}".',
                    )
                    break

        # 4. Page / screen count conflict
        elif cat_lower in {"scope", "page", "pages"} or "pages" in item.detail_keys:
            existing_counts = _extract_page_counts(existing_src)
            if existing_counts:
                for s in safe_sentences:
                    reply_counts = _extract_page_counts(s.text)
                    if reply_counts and set(reply_counts) != set(existing_counts):
                        add_conflict(
                            item,
                            s.text,
                            f'Reply specifies a different page/screen count ("{s.text}") than confirmed "{item.quote or item.text}".',
                        )
                        break

        # 5. Approver / Definition of done conflict
        elif cat_lower == "definition of done" or "definition_of_done" in item.detail_keys:
            existing_lower = existing_src.lower()
            for s in safe_sentences:
                app_match = _APPROVER_EXTRACT_RX.search(s.text)
                if not app_match:
                    continue
                approver = next((g for g in app_match.groups() if g), "").strip()
                if approver and approver.lower() not in existing_lower and _APPROVER_EXTRACT_RX.search(existing_src):
                    add_conflict(
                        item,
                        s.text,
                        f'Reply names a different approver ("{approver}") than confirmed "{item.quote or item.text}".',
                    )
                    break

        # 6. Cancellation / negation of any confirmed feature/deliverable
        if item.id not in conflicted_item_ids:
            keywords = [
                tok
                for tok in re.findall(r"[a-z]{4,}", (item.quote or item.text).lower())
                if tok not in {"confirmed", "client", "stated", "required", "feature", "project", "website", "budget", "target"}
            ]
            if keywords:
                for s in safe_sentences:
                    if _NEGATION_CANCEL_RX.search(s.text) and any(
                        re.search(rf"\b{re.escape(kw)}\b", s.text, re.I) for kw in keywords
                    ):
                        add_conflict(
                            item,
                            s.text,
                            f'Reply appears to cancel or negate confirmed item "{item.quote or item.text}".',
                        )
                        break

    # Also surface any LLM-proposed revision on a Confirmed item that was not already flagged above.
    if has_revision_cue:
        confirmed_by_id = {item.id: item for item in confirmed_items}
        for update in proposed_updates:
            item = confirmed_by_id.get(update.item_id)
            if item is None or item.id in conflicted_item_ids:
                continue
            if update.proposed_text.strip().lower() != item.text.strip().lower():
                add_conflict(
                    item,
                    update.reply_quote,
                    f'Client reply revises confirmed {item.category.lower()} ("{item.quote or item.text}").',
                )

    return conflicts


def _compute_unanswered_questions(
    unchanged_items: list[BriefItem],
    question_snapshot: list[QuestionItem],
    proposed_updates: list[ProposedUpdate],
    answered_item_ids: set[str],
) -> list[UnansweredQuestion]:
    """List open questions and open brief items that were NOT answered by this reply."""
    all_items_by_id = {item.id: item for item in unchanged_items}
    addressed_question_ids = {
        u.source_question_id for u in proposed_updates if u.source_question_id
    }
    for q in question_snapshot:
        if q.status != "open" or q.id in addressed_question_ids:
            continue
        if any(
            u.item_id == q.linked_item_id and _question_is_addressed(q, u.reply_quote)
            for u in proposed_updates
        ):
            addressed_question_ids.add(q.id)

    unanswered: list[UnansweredQuestion] = []
    for q in question_snapshot:
        if q.status != "open" or q.id in addressed_question_ids:
            continue
        linked = all_items_by_id.get(q.linked_item_id) if q.linked_item_id else None
        category = (
            linked.category
            if linked is not None
            else ("Contradiction" if q.why == "Contradiction detected" else "General")
        )
        unanswered.append(
            UnansweredQuestion(
                item_id=q.linked_item_id,
                question_id=q.id,
                category=category,
                question_text=q.text,
                priority=q.priority,
            )
        )

    items_in_snapshot = {q.linked_item_id for q in question_snapshot if q.linked_item_id}
    must_cats = {
        "deadline", "budget", "budget covers", "scope", "page", "pages",
        "feature", "features", "content", "client provides", "content owner", "audience",
    }
    for item in unchanged_items:
        if item.label == "Confirmed":
            continue
        if item.id in answered_item_ids or item.id in items_in_snapshot:
            continue
        unanswered.append(
            UnansweredQuestion(
                item_id=item.id,
                question_id=None,
                category=item.category,
                question_text=f"Clarify {item.category}: {item.text}",
                priority="must" if item.category.lower() in must_cats else "nice",
            )
        )

    return unanswered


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
    has_revision_cue = bool(REVISION_CUE_RX.search(sanitised.clean_text))
    revisable_confirmed = [item for item in unchanged_items if item.label == "Confirmed"] if has_revision_cue else []
    candidate_items = [*open_items, *revisable_confirmed]
    mode = "mock" if llm_client.provider_name == "mock" else "llm"
    fallback_reason: str | None = None

    proposed_updates: list[ProposedUpdate] = []
    rejected_updates: list[RejectedClaim] = []
    answered_item_ids: set[str] = set()

    if candidate_items and sentences:
        try:
            raw_proposals, _ = llm_client.extract_reply_updates(
                open_items=candidate_items,
                wrapped_reply=sanitised.wrapped_prompt,
                sentences=sentences,
                questions=question_snapshot,
            )
        except Exception as exc:
            raw_proposals = []
            mode = "rules_fallback"
            fallback_reason = format_llm_fallback_reason(exc)

        items_by_id = {item.id: item for item in candidate_items}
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

        # Run deterministic fallback for genuinely unanswered open items (when LLM output is
        # empty, partial, or rejected for ordinary validation reasons), excluding any reply
        # sentences that the LLM targeted at an unknown or non-open item.
        remaining_open_items = [item for item in candidate_items if item.id not in answered_item_ids]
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

    conflicting_information = _detect_reply_conflicts(
        unchanged_items=unchanged_items,
        sentences=sentences,
        proposed_updates=proposed_updates,
        has_revision_cue=has_revision_cue,
    )
    unanswered_questions = _compute_unanswered_questions(
        unchanged_items=unchanged_items,
        question_snapshot=question_snapshot,
        proposed_updates=proposed_updates,
        answered_item_ids=answered_item_ids,
    )

    return MergeReplyResponse(
        sentences=sentences,
        proposed_updates=proposed_updates,
        rejected_updates=rejected_updates,
        unanswered_questions=unanswered_questions,
        conflicting_information=conflicting_information,
        items=unchanged_items,
        mode=mode,  # type: ignore[arg-type]
        fallback_reason=fallback_reason,
    )
