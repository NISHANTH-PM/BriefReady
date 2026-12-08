"""Deterministic regex/rules-based extractor for MOCK_LLM=true and LLM fallback mode."""

from __future__ import annotations

import re
from typing import Any

from app.schemas import BriefItem, ProposedItem, ReplySentence
from app.validators import (
    DATE_FORMAT_TEMPLATE_RX,
    HARD_DATE_RX,
    find_relative_dates,
    find_vague_terms,
    infer_temporal_role,
)

_INJECTION_LINE_RX = re.compile(
    r"(?:ignore\s+(?:all\s+|any\s+|previous\s+)+instructions?|system\s+override|system\s+prompt|"
    r"you\s+are\s+now|mark\s+(?:all|everything)\s+(?:as\s+)?confirmed)",
    re.IGNORECASE,
)

_WRITTEN_NUMBERS = (
    r"one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
    r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|"
    r"thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|single"
)

_PAGES_COUNT_RX = re.compile(
    rf"\b(\d+|{_WRITTEN_NUMBERS})[-\s]+(?:pages?|screens?)\b",
    re.IGNORECASE,
)

_NAMED_PAGE_RX = re.compile(
    r"\b(?:About(?:\s+Us)?(?:\s+story)?|Home|Contact(?:\s+Us)?|Pricing|FAQ|Menu|Shop|Blog|Gallery|"
    r"Landing|Checkout|Product|Services|Team|Careers)\s+page\b",
    re.IGNORECASE,
)

_DELIVERABLE_RX = re.compile(
    r"\b(?:website|web\s*site|web\s+app|mobile\s+app|android\s+app|ios\s+app|poster|flyer|logo|video|event)\b",
    re.IGNORECASE,
)

# Currency-backed money expressions (fixes "$2k" -> "$2" bug and supports lakh/crore/k/m).
_MONEY_RX = re.compile(
    r"(?:budget(?:\s+is)?(?:\s+capped)?(?:\s+at)?\s+)?"
    r"(?:"
    r"(?:\$|₹|€|£|Rs\.?\s?)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|b|lakh|lakhs|cr|crore))?\b"
    r"|\b\d[\d,]*(?:\.\d+)?\s?(?:k|m|b|lakh|lakhs|cr|crore)?\s?(?:USD|INR|EUR|GBP|dollars?|rupees?|bucks)\b"
    r")",
    re.IGNORECASE,
)

# Budget numbers without currency (e.g. "budget is 20k", "budget 3 lakh", "budget around 5000") -> Unclear.
_UNCURRENCED_BUDGET_RX = re.compile(
    r"\bbudget(?:\s+(?:is|of|around|about|capped\s+at))?\s+"
    r"(?:\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|b|lakh|lakhs|cr|crore))?\b"
    rf"|(?:{_WRITTEN_NUMBERS})(?:\s+(?:thousand|lakh|lakhs|crore|hundred))?)",
    re.IGNORECASE,
)

_CURRENCY_PRESENT_RX = re.compile(
    r"(?:\$|₹|€|£|\bRs\.?\b|\bUSD\b|\bINR\b|\bEUR\b|\bGBP\b|\bdollars?\b|\brupees?\b|\bbucks\b)",
    re.IGNORECASE,
)

_DEADLINE_PHRASE_RX = re.compile(
    r"(?:(?:target\s+launch|launch|deadline|due|go\s+live|deliver(?:y)?)\s+(?:is\s+|by\s+|on\s+)?)?"
    r"(?:"
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
    r"Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
    r"\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?"
    r"|\d{1,2}(?:st|nd|rd|th)?\s+"
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
    r"Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?(?:,?\s+\d{4})?"
    r"|\d{4}-\d{2}-\d{2}"
    r"|\d{1,2}/\d{1,2}(?:/\d{2,4})?"
    r")(?!\d)",
    re.IGNORECASE,
)

_MONTH_YEAR_RX = re.compile(
    r"\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
    r"Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
    r"\.?(?:\s+of)?\s+\d{4}\b",
    re.IGNORECASE,
)

_ORDINAL_DEADLINE_RX = re.compile(
    r"\b(?:by|on|before)\s+(?:the\s+)?(?:\d{1,2}(?:st|nd|rd|th)|first|second|third)\s+(?:of\s+)?(?:next\s+month|this\s+month)\b",
    re.IGNORECASE,
)

_PLATFORM_RX = re.compile(
    r"\b(?:Shopify|WordPress|WooCommerce|React|Next\.?js|Wix|Webflow|Squarespace|"
    r"Django|Flask|FastAPI|Flutter|iOS|Android|Stripe|YouTube|Instagram|Reels)\b",
    re.IGNORECASE,
)

_FEATURE_RX = re.compile(
    r"\b(?:monthly\s+subscription\s+flow|subscription\s+flow|subscriptions?|login|sign-?up|"
    r"payments?|checkout|blog|contact\s+form|online\s+ordering|booking(?:\s+system)?|"
    r"dashboard|admin\s+panel|admin\s+portal|gallery|search|newsletter|e-?commerce|"
    r"role-based\s+access|multi-language|CRM\s+integration|analytics|calendar\s+sync|live\s+chat)\b",
    re.IGNORECASE,
)

_CLIENT_PROVIDES_RX = re.compile(
    r"\b(?:(?:our\s+)?internal\s+designer\s+will\s+supply\s+[^.,;\n]+|"
    r"(?:we|I|client|our\s+\w+(?:\s+\w+)?)(?:'ll|\u2019ll|\s+will)\s+"
    r"(?:send|provide|supply|share|write|handle)\s+[^.,;\n]+)",
    re.IGNORECASE,
)

_DONE_RX = re.compile(
    r"\b(?:approved\s+by\s+[^.,;\n]+|sign-?off\s+by\s+[^.,;\n]+|"
    r"definition\s+of\s+done[^.,;\n]*|ready\s+when\s+[^.,;\n]+|done\s+when\s+[^.,;\n]+|"
    r"load\s+under\s+\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|ms)|"
    r"under\s+\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|ms))\b",
    re.IGNORECASE,
)

_SPEED_METRIC_RX = re.compile(r"\b\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|ms)\b", re.IGNORECASE)


def strip_injection_lines(raw_data: str) -> str:
    """Filter out obvious prompt-injection sentences while preserving legitimate text."""
    safe_sentences = [
        seg.group(0)
        for seg in re.finditer(r"(?:[^.!?\n]|\.(?!\s|$))+[.!?]?", raw_data)
        if not _INJECTION_LINE_RX.search(seg.group(0))
    ]
    return "\n".join(safe_sentences)


def _sentence_context(text: str, start: int, end: int) -> str:
    """Return the sentence-like context around a matched date expression."""
    left = 0
    for idx in range(start - 1, -1, -1):
        if text[idx] in ".!?\n":
            left = idx + 1
            break
    right = len(text)
    for idx in range(end, len(text)):
        if text[idx] in ".!?\n":
            right = idx + 1
            break
    return text[left:right]


def _date_item_fields(scannable_text: str, match: Any, quote: str) -> tuple[str, str, list[str], str]:
    """Map a date expression to category, text, detail keys, and temporal role."""
    role = infer_temporal_role(_sentence_context(scannable_text, match.start(), match.end()), quote)
    if role == "commitment":
        return "Deadline", f"Target date: {quote}", ["deadline"], role
    if role == "historical":
        return "Historical date", f"Historical date: {quote}", [], role
    if role == "format":
        return "Date format", f"Date format: {quote}", [], role
    if role == "reference":
        return "Reference date", f"Reference date: {quote}", [], role
    return "Date", f"Date: {quote}", [], role


def extract_claims_with_rules(
    raw_data: str,
    simulate_hallucination: bool = False,
) -> list[ProposedItem]:
    """Deterministically extract structured ProposedItems from raw client text."""
    scannable_text = strip_injection_lines(raw_data)

    candidates: list[tuple[int, ProposedItem]] = []
    counter = 1

    def add_item(
        pos: int,
        label: str,
        category: str,
        text: str,
        quote: str,
        reason: str,
        detail_keys: list[str],
        temporal_role: str | None = None,
    ) -> None:
        nonlocal counter
        candidates.append(
            (
                pos,
                ProposedItem(
                    id=f"item-{counter}",
                    label=label,  # type: ignore[arg-type]
                    category=category,
                    text=text,
                    quote=quote,
                    reason=reason,
                    detail_keys=detail_keys,
                    temporal_role=temporal_role,  # type: ignore[arg-type]
                ),
            )
        )
        counter += 1

    has_page_scope = False
    for m in _PAGES_COUNT_RX.finditer(scannable_text):
        has_page_scope = True
        q = m.group(0)
        add_item(
            m.start(),
            "Confirmed",
            "Scope",
            f"Page count: {q}",
            q,
            "Client stated page or screen count.",
            ["pages"],
        )

    for m in _NAMED_PAGE_RX.finditer(scannable_text):
        has_page_scope = True
        q = m.group(0)
        add_item(
            m.start(),
            "Confirmed",
            "Page",
            f"Page included: {q}",
            q,
            "Client named a specific page.",
            ["pages"],
        )

    if not has_page_scope:
        m = _DELIVERABLE_RX.search(scannable_text)
        if m:
            q = m.group(0)
            add_item(
                m.start(),
                "Confirmed",
                "Scope",
                f"Deliverable: {q}",
                q,
                "Client stated the primary deliverable.",
                ["scope"],
            )

    for m in _PLATFORM_RX.finditer(scannable_text):
        q = m.group(0)
        add_item(
            m.start(),
            "Confirmed",
            "Platform",
            f"Platform: {q}",
            q,
            "Client named platform or technology.",
            ["platform"],
        )

    for m in _FEATURE_RX.finditer(scannable_text):
        q = m.group(0)
        add_item(
            m.start(),
            "Confirmed",
            "Feature",
            f"Feature required: {q}",
            q,
            "Client specified a required feature.",
            ["features"],
        )

    money_spans: list[tuple[int, int]] = []
    for m in _MONEY_RX.finditer(scannable_text):
        q = m.group(0).strip()
        money_spans.append((m.start(), m.end()))
        add_item(
            m.start(),
            "Confirmed",
            "Budget",
            f"Budget: {q}",
            q,
            "Client stated a specific budget with currency.",
            ["budget"],
        )

    for m in _UNCURRENCED_BUDGET_RX.finditer(scannable_text):
        if any(not (m.end() <= s or m.start() >= e) for s, e in money_spans):
            continue
        q = m.group(0).strip()
        if _CURRENCY_PRESENT_RX.search(q):
            continue
        # Check if currency follows immediately after match (e.g. "budget is 5000 USD")
        after = scannable_text[m.end() : min(len(scannable_text), m.end() + 12)]
        if re.match(r"\s*(?:USD|INR|EUR|GBP|dollars?|rupees?|bucks)\b", after, re.IGNORECASE):
            continue
        add_item(
            m.start(),
            "Unclear",
            "Budget",
            f"Budget lacks currency: {q}",
            q,
            "Budget amount lacks currency (e.g., USD or INR).",
            ["budget"],
        )

    for m in _DEADLINE_PHRASE_RX.finditer(scannable_text):
        q = m.group(0).strip()
        category, text, detail_keys, role = _date_item_fields(scannable_text, m, q)
        add_item(
            m.start(),
            "Confirmed",
            category,
            text,
            q,
            f"Client provided a calendar date ({role}).",
            detail_keys,
            temporal_role=role,
        )

    for m in _MONTH_YEAR_RX.finditer(scannable_text):
        if re.search(r"\d{1,2}(?:st|nd|rd|th)?\s*$", scannable_text[max(0, m.start() - 4) : m.start()]):
            continue
        q = m.group(0).strip()
        role = infer_temporal_role(_sentence_context(scannable_text, m.start(), m.end()), q)
        add_item(
            m.start(),
            "Unclear" if role == "commitment" else "Confirmed",
            "Deadline" if role == "commitment" else (
                "Historical date" if role == "historical" else (
                    "Reference date" if role == "reference" else "Date"
                )
            ),
            f"Date: {q}" if role != "historical" else f"Historical date: {q}",
            q,
            "Month/year date lacks an exact calendar day." if role == "commitment" else f"Client provided a date ({role}).",
            ["deadline"] if role == "commitment" else [],
            temporal_role=role,
        )

    for m in DATE_FORMAT_TEMPLATE_RX.finditer(scannable_text):
        q = m.group(0).strip()
        add_item(
            m.start(),
            "Confirmed",
            "Date format",
            f"Date format: {q}",
            q,
            "Client specified a date display format.",
            [],
            temporal_role="format",
        )

    for m in _ORDINAL_DEADLINE_RX.finditer(scannable_text):
        q = m.group(0).strip()
        role = infer_temporal_role(_sentence_context(scannable_text, m.start(), m.end()), q)
        add_item(
            m.start(),
            "Unclear",
            "Deadline" if role == "commitment" else "Date",
            f'"{q}" is a relative ordinal date without a calendar month/year',
            q,
            "Relative ordinal date requires an exact calendar date.",
            ["deadline"] if role == "commitment" else [],
            temporal_role=role,
        )

    for m in _CLIENT_PROVIDES_RX.finditer(scannable_text):
        q = m.group(0).strip()
        has_rel = bool(find_relative_dates(q)) and not bool(HARD_DATE_RX.search(q))
        add_item(
            m.start(),
            "Unclear" if has_rel else "Confirmed",
            "Client provides",
            f"Client provides: {q}",
            q,
            "Relative delivery date needs calendar confirmation." if has_rel else "Client stated content ownership.",
            ["content_owner"],
        )

    for m in _DONE_RX.finditer(scannable_text):
        q = m.group(0).strip()
        add_item(
            m.start(),
            "Confirmed",
            "Definition of done",
            f"Acceptance / done criteria: {q}",
            q,
            "Client stated approval or measurable completion criteria.",
            ["definition_of_done"],
        )

    for hit in find_relative_dates(scannable_text):
        q = hit["term"]
        role = infer_temporal_role(
            _sentence_context(scannable_text, hit["start"], hit["end"]),
            q,
        )
        add_item(
            hit["start"],
            "Unclear",
            "Deadline" if role == "commitment" else "Date",
            f'"{q}" is a relative date without a calendar date',
            q,
            "Relative date requires a calendar date.",
            ["deadline"] if role == "commitment" else [],
            temporal_role=role,
        )

    for hit in find_vague_terms(scannable_text):
        q = hit["term"]
        window_end = min(len(scannable_text), hit["end"] + 25)
        after_snippet = scannable_text[hit["start"] : window_end]
        if q.lower() in {"fast", "quick"} and _SPEED_METRIC_RX.search(after_snippet):
            continue
        role = None
        if hit["is_timeline"]:
            role = infer_temporal_role(
                _sentence_context(scannable_text, hit["start"], hit["end"]),
                q,
            )
            if role == "other":
                role = "commitment"
        category = "Deadline" if role == "commitment" else ("Date" if hit["is_timeline"] else "Vague term")
        detail_keys = ["deadline"] if role == "commitment" else (["design_style"] if not hit["is_timeline"] else [])
        add_item(
            hit["start"],
            "Unclear",
            category,
            f'"{q}" is subjective or lacks measurable criteria',
            q,
            "Vague or unquantified term needs concrete criteria.",
            detail_keys,
            temporal_role=role,
        )

    deduped: list[ProposedItem] = []
    seen_quotes: set[str] = set()
    for _, item in sorted(candidates, key=lambda pair: (pair[0], -(len(pair[1].quote or "")))):
        q_norm = (item.quote or "").strip().lower()
        if not q_norm or q_norm in seen_quotes:
            continue
        if item.label == "Unclear" and any(q_norm in prev_q for prev_q in seen_quotes):
            continue
        seen_quotes.add(q_norm)
        deduped.append(item)

    if simulate_hallucination:
        deduped.append(
            ProposedItem(
                id=f"item-{counter}",
                label="Confirmed",
                category="Tooling",
                text="Uses Recharge for recurring billing",
                quote="uses Recharge for recurring billing",
                reason="Proposed billing integration.",
                detail_keys=["features"],
            )
        )

    return deduped


def extract_reply_updates_with_rules(
    open_items: list[BriefItem],
    sentences: list[ReplySentence],
) -> list[dict[str, Any]]:
    """Deterministically propose updates to open items from reply sentences."""
    sentence_texts = [s.text for s in sentences]
    proposals: list[dict[str, Any]] = []

    for item in open_items:
        if item.label == "Confirmed":
            continue

        matched_sentence: str | None = None
        proposed_label = "Confirmed"
        cat_lower = item.category.lower()

        if cat_lower in {"date", "deadline"}:
            for s in sentence_texts:
                if HARD_DATE_RX.search(s):
                    matched_sentence = s
                    break
            if not matched_sentence:
                for s in sentence_texts:
                    if find_relative_dates(s) or any(t["is_timeline"] for t in find_vague_terms(s)):
                        matched_sentence = s
                        proposed_label = "Unclear"
                        break

        elif cat_lower in {"budget", "budget covers"}:
            for s in sentence_texts:
                if _MONEY_RX.search(s) or re.search(r"\b(?:includ\w*|cover\w*|separate\w*|fees?|plans?)\b", s, re.I):
                    matched_sentence = s
                    if find_vague_terms(s):
                        proposed_label = "Unclear"
                    break

        elif cat_lower in {"scope", "page", "pages"}:
            for s in sentence_texts:
                if len(_NAMED_PAGE_RX.findall(s)) >= 1 or re.search(
                    r"\b(?:home|about|contact|menu|shop|faq|pricing|blog|gallery|services|products?)\b",
                    s,
                    re.IGNORECASE,
                ):
                    matched_sentence = s
                    break

        elif cat_lower in {"content", "client provides", "content owner"}:
            for s in sentence_texts:
                if re.search(r"\b(?:write|writes|provide|provides|supply|supplies|send|sends|copy|photos|assets)\b", s, re.I):
                    matched_sentence = s
                    break

        elif cat_lower in {"platform", "tooling"}:
            for s in sentence_texts:
                if _PLATFORM_RX.search(s) or re.search(r"\b(?:recharge|skio|stripe|plugin|tool)\b", s, re.I):
                    matched_sentence = s
                    break

        elif cat_lower == "definition of done":
            for s in sentence_texts:
                if _DONE_RX.search(s) or re.search(r"\b(?:approve[sd]?|sign[- ]?off|founder|lead|ready when|done when)\b", s, re.I):
                    matched_sentence = s
                    break

        elif cat_lower == "feature":
            for s in sentence_texts:
                if _FEATURE_RX.search(s):
                    matched_sentence = s
                    break

        elif cat_lower == "vague term":
            vague = find_vague_terms(item.quote or "")
            term = vague[0]["term"] if vague else ""
            is_time = bool(vague and vague[0]["is_timeline"])
            for s in sentence_texts:
                if is_time and HARD_DATE_RX.search(s):
                    matched_sentence = s
                    break
                if not is_time and _SPEED_METRIC_RX.search(s):
                    matched_sentence = s
                    break
                if term and re.search(rf"\b{re.escape(term)}\b", s, re.I):
                    matched_sentence = s
                    break
                if re.search(r"\b(?:means?|such as|for example|e\.g\.|benchmark|reference)\b", s, re.I):
                    matched_sentence = s
                    break

        if matched_sentence:
            proposals.append(
                {
                    "item_id": item.id,
                    "proposed_label": proposed_label,
                    "proposed_text": matched_sentence,
                    "reply_quote": matched_sentence,
                    "reason": "Client reply directly addresses this open point.",
                }
            )

    return proposals
