"""Deterministic regex/rules-based extractor for MOCK_LLM=true and LLM fallback mode."""

from __future__ import annotations

import re
from typing import Any

from app.schemas import BriefItem, ProposedItem, QuestionItem, ReplySentence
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
    r"Landing|Checkout|Product|Services|Team|Careers)\s+pages?\b",
    re.IGNORECASE,
)

_PAGE_LIST_ITEM_RX = re.compile(
    r"^(?:the\s+)?(?:home|landing|login|sign[- ]?in|sales|about(?:\s+us)?|"
    r"contact(?:\s+us)?|pricing|faq|menu|shop|blog|gallery|checkout|product|"
    r"services|team|careers)(?:\s+(?:page|screen))?$",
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
    r"Django|Flask|FastAPI|Flutter|iOS|Android|Stripe|Razorpay|YouTube|Instagram|Reels)\b",
    re.IGNORECASE,
)

_FEATURE_RX = re.compile(
    r"\b(?:monthly\s+subscription\s+flow|subscription\s+flow|subscriptions?|login|sign-?up|"
    r"(?:enterprise\s+)?sso|single\s+sign-?on|multi-vendor|ai\s+recommendations?|"
    r"payments?|checkout|blog|contact\s+form|online\s+ordering|booking(?:\s+system)?|"
    r"dashboards?|admin\s+panel|admin\s+portal|gallery|search|newsletter|e-?commerce|"
    r"role-based\s+access|multi-language|CRM\s+integration|analytics|calendar\s+sync|live\s+chat)\b",
    re.IGNORECASE,
)

_CLIENT_PROVIDES_RX = re.compile(
    r"\b(?:(?:our\s+)?internal\s+designer\s+will\s+supply\s+[^.,;\n]+|"
    r"(?:we|I|client|our\s+\w+(?:\s+\w+)?)(?:'ll|\u2019ll|\s+will)\s+"
    r"(?:send|provide|supply|share|write|handle)\s+[^.,;\n]+)",
    re.IGNORECASE,
)

_CONTENT_PROVIDER_ROLE_RX = re.compile(
    r"^(?:an?\s+|our\s+)?(?:internal\s+designer|content\s+writer|copywriter|"
    r"writer|editor|content\s+team|marketing\s+team|in[- ]house\s+team|client)$",
    re.IGNORECASE,
)

_CONTENT_MATERIAL_RX = re.compile(
    r"\b(?:content|copy|text|photos?|images?|assets?|source\s+files?|"
    r"product\s+descriptions?|brand\s+materials?)\b",
    re.IGNORECASE,
)

_APPROVER_ROLE_LIST_RX = re.compile(
    r"^(?:(?:an?\s+|our\s+)?(?:internal\s+designer|designer|tech\s+lead|"
    r"project\s+manager|founder|client|owner|team\s+lead))(?:\s*(?:,|and|&)\s*"
    r"(?:an?\s+|our\s+)?(?:internal\s+designer|designer|tech\s+lead|"
    r"project\s+manager|founder|client|owner|team\s+lead))+$",
    re.IGNORECASE,
)

_PAYER_SIGNAL_RX = re.compile(
    r"\b(?:paid\s+by|pay(?:s|ing)?\s+(?:for|the)|we\s+cover|client\s+covers|"
    r"our\s+budget\s+covers)\b",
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

_PLATFORM_CHOICE_RX = re.compile(
    r"\b(?:use|uses|using|choose|chooses|choosing|select|selects|selected|adopt|adopts|"
    r"built\s+on|build\s+on|builds\s+on|building\s+on|run\s+on|runs\s+on|running\s+on|"
    r"deploy\s+on|deployed\s+on|host\s+on|hosted\s+on|publish\s+on|published\s+on)\b"
    r"|\b(?:platform|technology\s+stack|tech\s+stack)\s+(?:is|will\s+be|should\s+be)\b",
    re.IGNORECASE,
)

_PLATFORM_NAME_RX = re.compile(
    r"\b(?:Shopify|WordPress|WooCommerce|React|Next\.?js|Wix|Webflow|Squarespace|Django|"
    r"Flask|FastAPI|Flutter|iOS|Android|Stripe|Razorpay|YouTube|Instagram(?:\s+Reels)?|Recharge|Skio|"
    r"plugin|tool)\b",
    re.IGNORECASE,
)

_FAST_VAGUE_TERMS = {"fast", "faster", "quick", "quickly", "soon", "speedy", "responsive"}
_BUDGET_AMOUNT_PREFIX_RX = re.compile(
    r"\b(?:(?:our|the|approved|estimated|project|total)\s+)?"
    r"(?:budget(?:\s+(?:range|cap|amount))?|(?:project|total)\s+(?:cost|price)|"
    r"cost|costs|price|prices|fee|fees|spend|spending|allocate|allocation|"
    r"cap|range|amount|invest|investment)\b"
    r"(?:\s+(?:is|of|at|would\s+be|around|about|approximately|approx\.?|roughly|"
    r"up\s+to|capped\s+at|between)){0,5}[\s:=,-]*$",
    re.IGNORECASE,
)
_BUDGET_AMOUNT_SUFFIX_RX = re.compile(
    r"^\s+(?:project\s+)?budget(?:\s+(?:range|cap|amount))?\s*[.,!?;:]?\s*$",
    re.IGNORECASE,
)
_NON_MONETARY_QUANTITY_UNIT_RX = re.compile(
    r"^\s*(?:of\s+)?(?:pages?|screens?|revisions?|items?|products?|features?|users?|"
    r"hours?|minutes?|days?|weeks?|months?|people|staff|designs?|logos?|sections?|"
    r"flows?|rounds?|deliverables?|seats?|locations?)\b",
    re.IGNORECASE,
)
_HISTORICAL_EVENT_RX = re.compile(
    r"\b(?:previous|prior|past|earlier|former|old|last)\s+(?:\w+\s+){0,2}"
    r"(?:launch|event|poster|video|cut|edit|logo|asset|file|beta|store)\b"
    r"|\b(?:launch|event|poster|video|cut|edit|logo|asset|file|beta|store)\s+"
    r"(?:was|were|happened|occurred|took\s+place|finished|ended)\b"
    r"|\b(?:launched|occurred|happened|took\s+place)\b",
    re.IGNORECASE,
)
_AUDIENCE_ANSWER_RX = re.compile(
    r"\b(?:(?:our|the)\s+)?(?:target\s+)?(?:audience|market|customer\s+(?:group|segment)|"
    r"user\s+(?:group|base)|demographic)\s+(?:is|are|will\s+be)\s+"
    r"(?P<answer>[^.!?;]+)"
    r"|\b(?:our\s+)?intended\s+customers?\s+(?:is|are|will\s+be)\s+"
    r"(?P<answer_customers>[^.!?;]+)"
    r"|\b(?:the\s+)?(?:product|app|service)\s+is\s+"
    r"(?:designed|built|intended)\s+for\s+(?P<answer_design>[^.!?;]+)"
    r"|\b(?:we|i|our\s+team|the\s+(?:product|app|service))\s+"
    r"(?:want|plan|aim|intend)\s+to\s+(?:reach|serve|target)\s+"
    r"(?P<answer_alt>[^.!?;]+)",
    re.IGNORECASE,
)
_AUDIENCE_GROUP_RX = re.compile(
    r"\b(?:customers?|clients?|users?|consumers?|shoppers?|buyers?|retailers?|"
    r"wholesalers?|business(?:es)?|companies|enterprises?|startups?|organisations?|"
    r"organizations?|stores?|shops?|teams?|professionals?|developers?|founders?|"
    r"students?|teachers?|parents?|families|children|adults?|patients?|households?|"
    r"men|women|people|creators?|designers?|agencies|nonprofits?|"
    r"roasters?|cafes?|restaurants?|salons?|clinics?|studios?|schools?|"
    r"universit(?:y|ies)|colleges?|vendors?|sellers?|freelancers?|makers?|"
    r"readers?|listeners?|viewers?|members?|subscribers?|athletes?|runners?|"
    r"gamers?|travelers?|travellers?|hosts?|guests?|artists?|musicians?|"
    r"photographers?|consultants?|contractors?|builders?|owners?)\b",
    re.IGNORECASE,
)
_UNCERTAIN_AUDIENCE_RX = re.compile(
    r"^(?:still\s+)?(?:unknown|undecided|unclear|not\s+decided|not\s+sure|tbd|"
    r"maybe|perhaps|possibly|probably|likely)\b",
    re.IGNORECASE,
)


def _budget_answer_has_amount(reply_sentence: str) -> bool:
    """Require monetary context, rejecting nearby non-money counts such as page totals."""
    stripped = reply_sentence.strip(" \t.,!?;:")
    if _MONEY_RX.fullmatch(stripped):
        return True

    for match in _MONEY_RX.finditer(reply_sentence):
        following = reply_sentence[match.end() : match.end() + 32]
        if not _NON_MONETARY_QUANTITY_UNIT_RX.match(following):
            return True

    amount_spans = [
        match.span()
        for match in re.finditer(r"\b\d[\d,]*(?:\.\d+)?\b", reply_sentence)
    ]
    for start, end in amount_spans:
        following = reply_sentence[end : end + 32]
        if _NON_MONETARY_QUANTITY_UNIT_RX.match(following):
            continue
        if _BUDGET_AMOUNT_SUFFIX_RX.fullmatch(following):
            return True
        preceding = reply_sentence[max(0, start - 72) : start]
        if _BUDGET_AMOUNT_PREFIX_RX.search(preceding):
            return True
    return False


_PAGE_LIST_PREFIX_RX = re.compile(
    r"^(?:(?:pages?|screens?|required\s+pages?|included\s+pages?)\s*[:\-]\s*|"
    r"(?:we\s+need|include|add)\s+)",
    re.IGNORECASE,
)


def _has_page_answer(reply_sentence: str) -> bool:
    """Recognize explicit page names, including short comma/and-separated lists."""
    if _NAMED_PAGE_RX.search(reply_sentence):
        return True
    cleaned = _PAGE_LIST_PREFIX_RX.sub("", reply_sentence.strip())
    parts = [
        part.strip(" \t.,;:!?-\"'")
        for part in re.split(r"\s*(?:,|;|\band\b)\s*", cleaned, flags=re.IGNORECASE)
    ]
    parts = [p for p in parts if p]
    if len(parts) == 1:
        return bool(_PAGE_LIST_ITEM_RX.fullmatch(parts[0]))
    return len(parts) > 1 and all(_PAGE_LIST_ITEM_RX.fullmatch(part) for part in parts)


def _question_is_addressed(question: QuestionItem, reply_sentence: str) -> bool:
    """Return true only when reply text contains a conservative answer cue for this question."""
    question_text = question.text.lower()
    reply_text = reply_sentence.lower()

    # Audience wording needs an audience answer cue; incidental words such as "target"
    # cannot establish provenance (for example, in a target launch date).
    asks_audience = bool(
        re.search(
            r"\b(?:audience|target\s+market|customer\s+(?:group|segment)|user\s+(?:group|base)|"
            r"demographic)\b|\bwho\b.{0,100}\b(?:reach|serve|use)\b|"
            r"\bwho\s+(?:is|are)\b.{0,100}\bfor\b|"
            r"\bwho\s+will\b.{0,60}\bbe\b.{0,100}\bfor\b",
            question_text,
        )
    )
    if asks_audience:
        answer = _AUDIENCE_ANSWER_RX.search(reply_sentence)
        if not answer:
            return False
        answer_text = next(
            (group for group in answer.groups() if group is not None), ""
        ).strip()
        # A grammatical construction alone is insufficient: its value must name
        # a customer/user/business/demographic group, not a date, duration, goal,
        # or other arbitrary phrase.
        if (
            not answer_text
            or _UNCERTAIN_AUDIENCE_RX.search(answer_text)
            or not _AUDIENCE_GROUP_RX.search(answer_text)
        ):
            return False
        preceding = reply_sentence[: answer.start()]
        if re.search(r"\b(?:maybe|perhaps|might|not\s+sure)\b[^.!?;]*$", preceding, re.I):
            return False
        return True

    # Money is a direct answer to a budget question; fee mentions without an amount are not.
    if re.search(r"\b(?:budget|cost|price|fee|cap|range|amount)\b", question_text):
        return _budget_answer_has_amount(reply_sentence)

    # A platform name in a fee sentence is not a choice of platform or technology stack.
    if re.search(
        r"\b(?:platform|tool|technology\s+stack|tech\s+stack|built\s+on|published)\b",
        question_text,
    ):
        named_platform = _PLATFORM_NAME_RX.search(reply_sentence)
        bare_platform_answer = bool(
            _PLATFORM_NAME_RX.fullmatch(reply_sentence.strip(" \t.,!?;:"))
        )
        return bool(
            named_platform
            and (bare_platform_answer or _PLATFORM_CHOICE_RX.search(reply_sentence))
        )

    asks_content_provider = bool(
        re.search(r"\b(?:content|copy)\b", question_text)
        and re.search(r"\b(?:who|provide|provider|supply|supplies)\b", question_text)
    )
    if asks_content_provider:
        role_answer = reply_sentence.strip(" \t.,;:!?-\"'")
        return bool(
            _CONTENT_PROVIDER_ROLE_RX.fullmatch(role_answer)
            or (
                _CLIENT_PROVIDES_RX.search(reply_sentence)
                and _CONTENT_MATERIAL_RX.search(reply_sentence)
            )
        )

    # A calendar value must be tied to the event the question asks about.
    if re.search(r"\b(?:when|date|deadline|calendar|launch|event|due|go\s+live)\b", question_text):
        asks_future_event = bool(
            re.search(
                r"\b(?:next|upcoming|future|planned|target)\b",
                question_text,
            )
        )
        asks_historical_event = bool(
            re.search(
                r"\b(?:previous|prior|past|historical|earlier|former|old|last)\b",
                question_text,
            )
            or (
                not asks_future_event
                and re.search(r"\b(?:was|did|occurred|happened)\b", question_text)
            )
        )
        if _HISTORICAL_EVENT_RX.search(reply_sentence) and (
            asks_future_event or not asks_historical_event
        ):
            return False
        has_date = bool(
            HARD_DATE_RX.search(reply_sentence)
            or find_relative_dates(reply_sentence)
            or any(term["is_timeline"] for term in find_vague_terms(reply_sentence))
        )
        if not has_date:
            return False
        date_match = HARD_DATE_RX.search(reply_sentence)
        if date_match:
            remainder = (
                reply_sentence[: date_match.start()] + reply_sentence[date_match.end() :]
            )
            if not remainder.strip(" \t,.;:!?-"):
                return True
        event_terms = {
            token
            for token in ("launch", "event", "poster", "video", "cut", "edit", "logo", "asset", "file", "beta", "store")
            if re.search(rf"\b{token}\b", question_text)
        }
        if event_terms:
            return any(
                re.search(rf"\b{re.escape(token)}\b", reply_text) for token in event_terms
            )
        return bool(
            re.search(
                r"\b(?:deadline|due|target|launch|go\s+live|deliver(?:y)?|finish|complete|by)\b",
                reply_text,
            )
        )

    # A vague-term question needs the term being clarified, except for explicit speed
    # terms answered with a measurable speed metric.
    quoted_term = re.search(r"[\"“”']([^\"“”']+)[\"“”']", question.text)
    if quoted_term:
        term = quoted_term.group(1).strip().lower()
        if term and re.search(rf"\b{re.escape(term)}\b", reply_text):
            return True
        if term in _FAST_VAGUE_TERMS and (
            _SPEED_METRIC_RX.search(reply_sentence)
            or (term in {"soon", "quick", "quickly"} and find_relative_dates(reply_sentence))
        ):
            return True
        return False

    if re.search(r"\b(?:feature|features|functionality|user\s+flows?)\b", question_text):
        return bool(_FEATURE_RX.search(reply_sentence))
    if re.search(r"\b(?:pages?|screens?)\b", question_text):
        return _has_page_answer(reply_sentence)
    if re.search(r"\b(?:approv\w*|signs?[- ]?off|acceptance|finished|release-ready)\b", question_text):
        return bool(
            _DONE_RX.search(reply_sentence)
            or re.search(r"\b(?:approves?|approval|approved|signs?[- ]?off|acceptance)\b", reply_sentence, re.IGNORECASE)
            or (
                re.search(r"\b(?:who|approv\w*)\b", question_text)
                and _APPROVER_ROLE_LIST_RX.fullmatch(
                    reply_sentence.strip(" \t.,;:!?-\"'")
                )
            )
        )

    # Unknown question types have no safe deterministic answer contract. Leave them
    # unprovenanced instead of treating a shared keyword as evidence of an answer.
    return False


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


REVISION_CUE_RX = re.compile(
    r"\b(?:not\s+[^.,;!?]+,\s*(?:make\s+it|it'?s|budget\s+is|actually)|"
    r"instead\s+of|changed\s+(?:our|my)\s+mind|actually|make\s+it|"
    r"switch(?:ing)?\s+to|replace|no\s+longer|cancel|drop|remove|rather\s+than)\b",
    re.IGNORECASE,
)

HEDGE_UNCERTAINTY_RX = re.compile(
    r"\b(?:not\s+sure|unsure|maybe|might|still\s+deciding|tbd|pending|tentative(?:ly)?|undecided)\b",
    re.IGNORECASE,
)


_FORMAT_SPEC_RX = re.compile(
    r"\b(?:A[0-6]|letter|legal|print\s+pdf|16:9|9:16|4:5|1:1|4K|1080p|720p|"
    r"\d+(?:\.\d+)?\s?[x×]\s?\d+(?:\.\d+)?\s?(?:in|inch|inches|cm|mm|px)?|"
    r"\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|min|mins|minutes))\b",
    re.IGNORECASE,
)
_VAGUE_LEAD_LABEL_RX = re.compile(r"^\s*([a-z][a-z\- ]{2,20})\s*(?::|means?\b)", re.IGNORECASE)


def _extract_vague_term_for_item(
    item: BriefItem,
    linked_questions: list[QuestionItem],
) -> tuple[str, bool]:
    vague = find_vague_terms(item.quote or "")
    if vague:
        return vague[0]["term"], bool(vague[0]["is_timeline"])
    if len(linked_questions) == 1:
        quoted = re.search(r"[\"“”']([^\"“”']+)[\"“”']", linked_questions[0].text)
        if quoted:
            q_term = quoted.group(1).strip()
            q_vague = find_vague_terms(q_term)
            if q_vague:
                return q_vague[0]["term"], bool(q_vague[0]["is_timeline"])
            return q_term, False
    return "", False


def extract_reply_updates_with_rules(
    open_items: list[BriefItem],
    sentences: list[ReplySentence],
    questions: list[QuestionItem] | None = None,
) -> list[dict[str, Any]]:
    """Deterministically propose updates to open items (or explicitly revised confirmed items) from reply sentences."""
    sentence_texts = [s.text for s in sentences if not _INJECTION_LINE_RX.search(s.text)]
    proposals: list[dict[str, Any]] = []
    claimed_sentences: set[str] = set()

    for item in open_items:
        is_confirmed_item = item.label == "Confirmed"
        candidate_sentences = (
            [s for s in sentence_texts if REVISION_CUE_RX.search(s)]
            if is_confirmed_item
            else sentence_texts
        )
        if not candidate_sentences:
            continue

        linked_questions = [
            question
            for question in questions or []
            if question.status == "open" and question.linked_item_id == item.id
        ]
        cat_lower = item.category.lower()
        scored_candidates: list[tuple[int, int, str, str]] = []

        def add_candidate(score: int, label: str, sent: str, idx: int) -> None:
            bonus = 0
            if any(_question_is_addressed(q, sent) for q in linked_questions):
                bonus += 25
            if sent not in claimed_sentences:
                bonus += 5
            scored_candidates.append((score + bonus, -idx, label, sent))

        if cat_lower in {"date", "deadline", "timeline"} or "deadline" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                if HARD_DATE_RX.search(s):
                    is_hist_sent = bool(_HISTORICAL_EVENT_RX.search(s))
                    if is_hist_sent and item.temporal_role != "historical":
                        add_candidate(10, "Confirmed", s, idx)
                    elif infer_temporal_role(s, s) == "commitment":
                        add_candidate(25, "Confirmed", s, idx)
                    else:
                        add_candidate(20, "Confirmed", s, idx)
                elif find_relative_dates(s) or any(t["is_timeline"] for t in find_vague_terms(s)):
                    add_candidate(10, "Unclear", s, idx)

        elif cat_lower in {"budget", "budget covers"} or "budget" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                if _budget_answer_has_amount(s):
                    lbl = "Unclear" if find_vague_terms(s) else "Confirmed"
                    add_candidate(20 if lbl == "Confirmed" else 15, lbl, s, idx)
                elif re.search(r"\b(?:includ\w*|cover\w*|separate\w*|fees?|plans?)\b", s, re.I):
                    lbl = "Unclear" if find_vague_terms(s) else "Confirmed"
                    add_candidate(10, lbl, s, idx)

        elif cat_lower in {"scope", "page", "pages"} or "pages" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                if _has_page_answer(s):
                    add_candidate(20, "Confirmed", s, idx)

        elif cat_lower in {"content", "client provides", "content owner"} or "content_owner" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                if _CLIENT_PROVIDES_RX.search(s) and _CONTENT_MATERIAL_RX.search(s):
                    add_candidate(20, "Confirmed", s, idx)
                elif _CONTENT_PROVIDER_ROLE_RX.fullmatch(s.strip(" \t.,;:!?-\"'")):
                    add_candidate(10, "Unclear", s, idx)

        elif cat_lower in {"platform", "tooling"} or "platform" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                if _PLATFORM_NAME_RX.search(s) and (
                    _PLATFORM_CHOICE_RX.search(s)
                    or _PLATFORM_NAME_RX.fullmatch(s.strip(" \t.,!?;:"))
                ):
                    add_candidate(25, "Confirmed", s, idx)
                elif _PLATFORM_RX.search(s) or re.search(r"\b(?:recharge|skio|stripe|plugin|tool)\b", s, re.I):
                    add_candidate(12, "Confirmed", s, idx)

        elif cat_lower == "definition of done" or "definition_of_done" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                if _DONE_RX.search(s) or re.search(
                    r"\b(?:approves?|approval|approved|sign[- ]?off|acceptance|ready when|done when)\b",
                    s,
                    re.I,
                ):
                    add_candidate(20, "Confirmed", s, idx)
                elif _APPROVER_ROLE_LIST_RX.fullmatch(s.strip(" \t.,;:!?-\"'")):
                    add_candidate(10, "Unclear", s, idx)

        elif cat_lower == "feature" or "features" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                if _FEATURE_RX.search(s):
                    add_candidate(20, "Confirmed", s, idx)

        elif cat_lower in {"audience", "target audience"} or "audience" in item.detail_keys:
            for idx, s in enumerate(candidate_sentences):
                ans = _AUDIENCE_ANSWER_RX.search(s)
                if ans:
                    ans_text = next((g for g in ans.groups() if g is not None), "").strip()
                    if ans_text and _AUDIENCE_GROUP_RX.search(ans_text) and not _UNCERTAIN_AUDIENCE_RX.search(ans_text):
                        preceding = s[: ans.start()]
                        hedged = bool(re.search(r"\b(?:maybe|perhaps|might|not\s+sure)\b[^.!?;]*$", preceding, re.I))
                        add_candidate(12 if hedged else 22, "Unclear" if hedged else "Confirmed", s, idx)
                elif _AUDIENCE_GROUP_RX.search(s) and HEDGE_UNCERTAINTY_RX.search(s):
                    add_candidate(10, "Unclear", s, idx)

        elif cat_lower in {"format", "dimensions", "duration"} or any(
            k in item.detail_keys for k in ("dimensions_format", "duration_format", "deliverables_format")
        ):
            for idx, s in enumerate(candidate_sentences):
                if _FORMAT_SPEC_RX.search(s):
                    add_candidate(20, "Confirmed", s, idx)

        elif cat_lower == "vague term":
            term, is_time = _extract_vague_term_for_item(item, linked_questions)
            term_lower = term.lower()
            for idx, s in enumerate(candidate_sentences):
                if is_time and HARD_DATE_RX.search(s):
                    add_candidate(20, "Confirmed", s, idx)
                elif term and re.search(rf"\b{re.escape(term)}\b", s, re.I):
                    add_candidate(25, "Confirmed", s, idx)
                elif not is_time and _SPEED_METRIC_RX.search(s) and (
                    term_lower in _FAST_VAGUE_TERMS or not term_lower
                ):
                    add_candidate(20, "Confirmed", s, idx)
                elif re.search(r"\b(?:means?|such as|for example|e\.g\.|benchmark|reference)\b", s, re.I):
                    lead_match = _VAGUE_LEAD_LABEL_RX.match(s)
                    if lead_match and term_lower and lead_match.group(1).strip().lower() != term_lower:
                        continue
                    add_candidate(10, "Confirmed", s, idx)

        if not scored_candidates:
            continue

        scored_candidates.sort(reverse=True)
        _, _, proposed_label, matched_sentence = scored_candidates[0]
        claimed_sentences.add(matched_sentence)

        if HEDGE_UNCERTAINTY_RX.search(matched_sentence):
            proposed_label = "Unclear"
        if (
            cat_lower in {"platform", "tooling"}
            and len(linked_questions) == 1
            and re.search(r"\bwho\s+pays?\b", linked_questions[0].text, re.I)
            and not _PAYER_SIGNAL_RX.search(matched_sentence)
        ):
            proposed_label = "Unclear"
        source_question_id = None
        if len(linked_questions) == 1 and _question_is_addressed(
            linked_questions[0], matched_sentence
        ):
            source_question_id = linked_questions[0].id
        proposals.append(
            {
                "item_id": item.id,
                "proposed_label": proposed_label,
                "proposed_text": matched_sentence,
                "reply_quote": matched_sentence,
                "source_question_id": source_question_id,
                "reason": (
                    "Client reply revises a previously stated detail."
                    if is_confirmed_item
                    else "Client reply directly addresses this linked question."
                    if source_question_id
                    else "The reply matched this item, but did not clearly answer one linked question."
                ),
            }
        )

    return proposals
