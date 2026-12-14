"""Project-type-aware taxonomy checker, deterministic contradiction detector, and metrics calculator."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.schemas import BriefItem, ContradictionFlag, Metrics
from app.validators import _normalize_number, has_explicit_calendar_date, is_deadline_evidence

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

_SIMPLICITY_RX = re.compile(
    r"\b(?:simple|minimal|basic|1-page|single-page|one-page|barebones|bare-bones)\b",
    re.IGNORECASE,
)
_TIGHT_DEADLINE_RX = re.compile(
    r"\b(?:tomorrow|today|tonight|asap|urgent|this\s+week|next\s+week|in\s+[1-5]\s+days?|"
    r"48\s+hours?|72\s+hours?|24\s+hours?|few\s+days|jaldi|"
    r"by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b",
    re.IGNORECASE,
)
_SHORT_DELIVERY_RX = re.compile(
    r"\b(?:tomorrow|today|tonight|24\s+hours?|48\s+hours?|72\s+hours?|"
    r"(?:in|within)\s+[1-5]\s+days?|[1-5]\s+days?|"
    r"(?:in\s+)?(?:a\s+)?(?:few|couple(?:\s+of)?)\s+days?|"
    r"by\s+(?:this\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|"
    r"by\s+end\s+of\s+(?:the\s+)?week|this\s+week)\b",
    re.IGNORECASE,
)
_NON_DELIVERY_TIMELINE_CTX_RX = re.compile(
    r"\b(?:send|supply|provide|share|upload|email|draft|first\s+draft|wireframes?|mockups?|"
    r"feedback|review|call|meeting|demo|reply|get\s+back|respond|assets?|logo|photos?|copy)\b",
    re.IGNORECASE,
)
_PAST_DURATION_AFTER_RX = re.compile(r"^\s*(?:ago|earlier|before|prior)\b", re.IGNORECASE)
_URGENT_RX = re.compile(r"\b(?:asap|urgent|immediately|today|tomorrow|jaldi|right\s+away)\b", re.IGNORECASE)
_NO_RUSH_RX = re.compile(
    r"\b(?:no\s+rush|no\s+hurry|whenever|take\s+your\s+time|not\s+urgent|flexible\s+timeline)\b",
    re.IGNORECASE,
)
_FEATURE_SCAN_RX = re.compile(
    r"\b(?:subscriptions?|login|auth(?:entication)?|(?:enterprise\s+)?sso|single\s+sign-?on|"
    r"payments?|payment\s+gateway|checkout|blog|contact\s+form|online\s+ordering|booking|dashboards?|"
    r"admin\s+(?:panel|portal)|gallery|search|newsletter|e-?commerce|multi-vendor|marketplace|"
    r"ai\s+recommendations?|role-based\s+access|rbac|multi-language|crm|analytics|"
    r"calendar\s+sync|live\s+chat|inventory|notifications?|user\s+profiles?|user\s+management|"
    r"cms|reporting|two-factor|2fa|audit\s+logs?|webhooks?|billing|invoicing|erp|"
    r"api\s+integrations?|real-?time\s+sync)\b",
    re.IGNORECASE,
)
_LIGHTWEIGHT_FEATURE_RX = re.compile(
    r"^(?:blog|contact\s+form|gallery|newsletter|search)$",
    re.IGNORECASE,
)
_PAGES_COUNT_SCAN_RX = re.compile(
    r"\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
    r"fifteen|twenty|thirty|single)[-\s]+(?:pages?|screens?)\b",
    re.IGNORECASE,
)
_WRITTEN_COUNT_MAP = {
    "one": 1, "single": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "eleven": 11, "twelve": 12, "fifteen": 15, "twenty": 20, "thirty": 30,
}
_NON_CONFLICT_BUDGET_CTX_RX = re.compile(
    r"\b(?:per\s+month|monthly|annual(?:ly)?|hosting|app\s+fee|subscription|last\s+year|"
    r"previous(?:ly)?|old\s+site|spent\s+earlier|phase\s*[123]|retainer|maintenance)\b|/(?:mo|month|yr|year)\b",
    re.IGNORECASE,
)
_PHASED_DATE_CTX_RX = re.compile(
    r"\b(?:phase\s*[123]|milestone|draft|beta|kickoff|review|last\s+year|previous(?:ly)?)\b",
    re.IGNORECASE,
)
_CURRENCY_UNIT_RX = re.compile(
    r"(\$|₹|€|£|\bUSD\b|\bINR\b|\bRs\.?\b|\bEUR\b|\bGBP\b|\bdollars?\b|\brupees?\b)",
    re.IGNORECASE,
)
_NUMBER_RX = re.compile(
    r"\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:k|m|b|lakh|lakhs|cr|crore))?\b",
    re.IGNORECASE,
)
_MONTH_DAY_RX = re.compile(
    r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}",
    re.IGNORECASE,
)

_PROJECT_TYPE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("poster", re.compile(r"\b(?:poster|flyer|banner|brochure|leaflet|print\s+design|a3|a4)\b", re.IGNORECASE)),
    ("video", re.compile(r"\b(?:video|reel|reels|youtube\s+video|promo\s+video|commercial|animation|motion\s+graphics|storyboard)\b", re.IGNORECASE)),
    ("logo", re.compile(r"\b(?:logo|brand\s+identity|brand\s+mark|monogram|wordmark)\b", re.IGNORECASE)),
    ("event", re.compile(r"\b(?:event|conference|workshop|meetup|fest|wedding|seminar|hackathon)\b", re.IGNORECASE)),
    ("app", re.compile(r"\b(?:mobile\s+app|ios\s+app|android\s+app|flutter|react\s+native|app\s+store|play\s+store)\b", re.IGNORECASE)),
    ("website", re.compile(r"\b(?:website|web\s*site|storefront|shopify|wordpress|webflow|wix|squarespace|landing\s+page|e-?commerce)\b", re.IGNORECASE)),
]

_PROJECT_TAXONOMIES: dict[str, list[dict[str, Any]]] = {
    "poster": [
        {
            "key": "dimensions_format",
            "category": "Format",
            "label": "Size & Format",
            "priority": "must",
            "aliases": ["Format", "Scope", "Size", "Dimensions"],
            "missing_claim": "Poster dimensions, print/digital format, and orientation are not specified",
            "question": "What exact dimensions (e.g., A3, 18x24 in) and format (print PDF, Instagram) do you need?",
        },
        {
            "key": "content_owner",
            "category": "Content",
            "label": "Copy & Assets",
            "priority": "must",
            "aliases": ["Content", "Client provides", "Content owner"],
            "missing_claim": "Who provides the headline copy, event details, and brand/logo assets is not stated",
            "question": "Who will provide the exact text/copy, logos, and images for the poster?",
        },
        {
            "key": "deadline",
            "category": "Deadline",
            "label": "Deadline",
            "priority": "must",
            "aliases": ["Deadline", "Date", "Timeline"],
            "missing_claim": "No target delivery date is stated",
            "question": "What is the exact calendar deadline for the final poster files?",
        },
        {
            "key": "budget",
            "category": "Budget",
            "label": "Budget",
            "priority": "must",
            "aliases": ["Budget", "Budget covers"],
            "missing_claim": "No project budget or cap is stated",
            "question": "What is the approved budget range or cap for this poster?",
        },
        {
            "key": "definition_of_done",
            "category": "Definition of done",
            "label": "Approval",
            "priority": "nice",
            "aliases": ["Definition of done", "Approval", "Acceptance"],
            "missing_claim": "Who approves the final design and revision limit are not stated",
            "question": "Who signs off on the final poster, and how many revision rounds are expected?",
        },
    ],
    "app": [
        {
            "key": "pages",
            "category": "Scope",
            "label": "Screens & Flows",
            "priority": "must",
            "aliases": ["Scope", "Page", "Pages", "Screens"],
            "missing_claim": "App screens or core user flows are not specified",
            "question": "Which key screens and user flows should the app include?",
        },
        {
            "key": "features",
            "category": "Feature",
            "label": "Features",
            "priority": "must",
            "aliases": ["Feature", "Features", "Deliverable", "Tooling"],
            "missing_claim": "Required app features or integrations are not specified",
            "question": "Which core features (auth, push notifications, payments, offline) are required?",
        },
        {
            "key": "platform",
            "category": "Platform",
            "label": "Target OS",
            "priority": "must",
            "aliases": ["Platform", "Platform and size", "Tech stack"],
            "missing_claim": "Target mobile platform (iOS, Android, or cross-platform) is not specified",
            "question": "Should this be built for iOS, Android, or both (e.g., React Native / Flutter)?",
        },
        {
            "key": "content_owner",
            "category": "Content",
            "label": "Content & Store Assets",
            "priority": "must",
            "aliases": ["Content", "Client provides", "Content owner"],
            "missing_claim": "Who provides UI copy, brand assets, and App Store/Play Store accounts is not stated",
            "question": "Who will provide the copy, brand assets, and developer store accounts?",
        },
        {
            "key": "deadline",
            "category": "Deadline",
            "label": "Deadline",
            "priority": "must",
            "aliases": ["Deadline", "Date", "Timeline"],
            "missing_claim": "No target launch date is stated",
            "question": "What is the target calendar date for beta or store launch?",
        },
        {
            "key": "budget",
            "category": "Budget",
            "label": "Budget",
            "priority": "must",
            "aliases": ["Budget", "Budget covers"],
            "missing_claim": "No project budget or cap is stated",
            "question": "What is the approved budget range or cap for this app?",
        },
        {
            "key": "definition_of_done",
            "category": "Definition of done",
            "label": "Definition of done",
            "priority": "nice",
            "aliases": ["Definition of done", "Approval", "Acceptance"],
            "missing_claim": "Approval owner and release acceptance criteria are not stated",
            "question": "Who approves the final build, and what counts as release-ready?",
        },
    ],
    "video": [
        {
            "key": "duration_format",
            "category": "Format",
            "label": "Duration & Aspect Ratio",
            "priority": "must",
            "aliases": ["Format", "Scope", "Duration"],
            "missing_claim": "Video duration, aspect ratio (16:9 / 9:16), and resolution are not specified",
            "question": "What video length and aspect ratio (e.g., 60s 16:9 or 30s vertical 9:16) do you need?",
        },
        {
            "key": "content_owner",
            "category": "Content",
            "label": "Script & Footage",
            "priority": "must",
            "aliases": ["Content", "Client provides", "Content owner"],
            "missing_claim": "Who provides the script, voiceover, and raw footage is not stated",
            "question": "Will you provide the script, raw footage, and voiceover, or should we produce them?",
        },
        {
            "key": "platform",
            "category": "Platform",
            "label": "Distribution Channel",
            "priority": "nice",
            "aliases": ["Platform", "Tech stack"],
            "missing_claim": "Target distribution channel (YouTube, Reels, ads) is not specified",
            "question": "Where will this video be published (YouTube, Instagram Reels, paid ads)?",
        },
        {
            "key": "deadline",
            "category": "Deadline",
            "label": "Deadline",
            "priority": "must",
            "aliases": ["Deadline", "Date", "Timeline"],
            "missing_claim": "No target delivery date is stated",
            "question": "What is the exact calendar deadline for the final video cut?",
        },
        {
            "key": "budget",
            "category": "Budget",
            "label": "Budget",
            "priority": "must",
            "aliases": ["Budget", "Budget covers"],
            "missing_claim": "No project budget or cap is stated",
            "question": "What is the approved budget range or cap for this video?",
        },
        {
            "key": "definition_of_done",
            "category": "Definition of done",
            "label": "Approval",
            "priority": "nice",
            "aliases": ["Definition of done", "Approval", "Acceptance"],
            "missing_claim": "Who approves the final cut is not stated",
            "question": "Who signs off on the final edit?",
        },
    ],
    "logo": [
        {
            "key": "brand_style",
            "category": "Style",
            "label": "Brand & Style",
            "priority": "must",
            "aliases": ["Style", "Scope", "Vague term"],
            "missing_claim": "Brand name, industry, and concrete style references are not specified",
            "question": "What is the exact brand name, and can you share 2-3 reference logos you like?",
        },
        {
            "key": "deliverables_format",
            "category": "Deliverable",
            "label": "Deliverables",
            "priority": "must",
            "aliases": ["Deliverable", "Format", "Feature", "Features"],
            "missing_claim": "Required logo file formats and variations are not specified",
            "question": "Which deliverables do you need (SVG/PNG, light/dark variants, brand guidelines)?",
        },
        {
            "key": "deadline",
            "category": "Deadline",
            "label": "Deadline",
            "priority": "must",
            "aliases": ["Deadline", "Date", "Timeline"],
            "missing_claim": "No target delivery date is stated",
            "question": "What is the target calendar date for the final logo files?",
        },
        {
            "key": "budget",
            "category": "Budget",
            "label": "Budget",
            "priority": "must",
            "aliases": ["Budget", "Budget covers"],
            "missing_claim": "No project budget or cap is stated",
            "question": "What is the approved budget range or cap for this logo?",
        },
        {
            "key": "definition_of_done",
            "category": "Definition of done",
            "label": "Approval",
            "priority": "nice",
            "aliases": ["Definition of done", "Approval", "Acceptance"],
            "missing_claim": "Who approves the final logo is not stated",
            "question": "Who approves the final logo, and how many concept/revision rounds are expected?",
        },
    ],
    "event": [
        {
            "key": "event_scope",
            "category": "Scope",
            "label": "Event Scope & Deliverables",
            "priority": "must",
            "aliases": ["Scope", "Feature", "Features", "Deliverable"],
            "missing_claim": "Specific event deliverables and scope are not specified",
            "question": "Which specific deliverables do you need for the event (stage, signage, digital, AV)?",
        },
        {
            "key": "content_owner",
            "category": "Content",
            "label": "Event Details & Assets",
            "priority": "must",
            "aliases": ["Content", "Client provides", "Content owner"],
            "missing_claim": "Who provides speaker/schedule details and sponsor logos is not stated",
            "question": "Who will provide the event schedule, venue specs, and sponsor logos?",
        },
        {
            "key": "deadline",
            "category": "Deadline",
            "label": "Event & Delivery Date",
            "priority": "must",
            "aliases": ["Deadline", "Date", "Timeline"],
            "missing_claim": "No exact event date or delivery deadline is stated",
            "question": "What is the exact event date and final asset delivery deadline?",
        },
        {
            "key": "budget",
            "category": "Budget",
            "label": "Budget",
            "priority": "must",
            "aliases": ["Budget", "Budget covers"],
            "missing_claim": "No event budget or cap is stated",
            "question": "What is the approved budget range or cap?",
        },
        {
            "key": "definition_of_done",
            "category": "Definition of done",
            "label": "Approval",
            "priority": "nice",
            "aliases": ["Definition of done", "Approval", "Acceptance"],
            "missing_claim": "Who signs off on final event deliverables is not stated",
            "question": "Who approves the final event materials?",
        },
    ],
}


def detect_project_type(clean_text: str) -> str:
    """Deterministically classify project type from client text."""
    if not clean_text:
        return "website"
    scores: dict[str, int] = {}
    for ptype, rx in _PROJECT_TYPE_PATTERNS:
        matches = rx.findall(clean_text)
        if matches:
            scores[ptype] = len(matches)
    if not scores:
        return "website"
    # Prefer specific non-website types if they have >= website matches
    best_type = max(scores.items(), key=lambda kv: kv[1])[0]
    return best_type


@lru_cache(maxsize=1)
def load_gap_taxonomy() -> list[dict[str, Any]]:
    """Load the fixed 7-category website checklist taxonomy from data/gap_taxonomy.json."""
    path = DATA_DIR / "gap_taxonomy.json"
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    return list(data.get("taxonomy", []))


def get_taxonomy_for_project_type(project_type: str = "website") -> list[dict[str, Any]]:
    """Return project-type-aware slot taxonomy."""
    if project_type in _PROJECT_TAXONOMIES:
        return _PROJECT_TAXONOMIES[project_type]
    return load_gap_taxonomy()


@dataclass
class GapAnalysisResult:
    """Output of taxonomy gap checking, contradiction detection, and scoring."""

    items: list[BriefItem]
    contradictions: list[ContradictionFlag]
    metrics: Metrics
    project_type: str = "website"


def _item_matches_taxonomy(
    item: BriefItem,
    entry: dict[str, Any],
    clean_text: str | None = None,
) -> bool:
    if entry["key"] == "deadline":
        return is_deadline_evidence(item, clean_text)
    if entry["key"] in item.detail_keys:
        return True
    aliases = {alias.lower() for alias in entry.get("aliases", [])}
    return item.category.lower() in aliases


def _extract_max_page_count(clean_text: str) -> tuple[int, str | None]:
    """Return the highest multi-page/screen count found in clean_text and its quote."""
    max_pages = 0
    best_quote: str | None = None
    for match in _PAGES_COUNT_SCAN_RX.finditer(clean_text):
        raw_num = match.group(1).lower()
        val = int(raw_num) if raw_num.isdigit() else _WRITTEN_COUNT_MAP.get(raw_num, 0)
        if val > max_pages:
            max_pages = val
            best_quote = match.group(0)
    return max_pages, best_quote


def _find_short_delivery_deadlines(clean_text: str) -> list[str]:
    """Find short delivery deadlines while ignoring content-handoff/draft/past-duration contexts."""
    hits: list[str] = []
    for match in _SHORT_DELIVERY_RX.finditer(clean_text):
        after = clean_text[match.end() : min(len(clean_text), match.end() + 20)]
        if _PAST_DURATION_AFTER_RX.match(after):
            continue
        sent_start = max(
            clean_text.rfind(".", 0, match.start()),
            clean_text.rfind("!", 0, match.start()),
            clean_text.rfind("?", 0, match.start()),
            clean_text.rfind("\n", 0, match.start()),
        ) + 1
        prefix = clean_text[max(sent_start, match.start() - 50) : match.start()]
        if _NON_DELIVERY_TIMELINE_CTX_RX.search(prefix):
            continue
        hits.append(match.group(0))
    return hits


def _budget_currency_code(text: str) -> str | None:
    """Extract canonical currency code from quote/text if present."""
    match = _CURRENCY_UNIT_RX.search(text)
    if not match:
        return None
    tok = match.group(1).lower()
    if tok in {"$", "usd", "dollar", "dollars"}:
        return "USD"
    if tok in {"₹", "inr", "rs", "rs.", "rupee", "rupees"}:
        return "INR"
    if tok in {"€", "eur"}:
        return "EUR"
    if tok in {"£", "gbp"}:
        return "GBP"
    return None


def _item_context_window(item: BriefItem, clean_text: str, radius: int = 42) -> str:
    if item.start_offset is not None and item.end_offset is not None:
        return clean_text[max(0, item.start_offset - radius) : min(len(clean_text), item.end_offset + radius)]
    return item.quote or ""


def _detect_contradictions(items: list[BriefItem], clean_text: str) -> list[ContradictionFlag]:
    contradictions: list[ContradictionFlag] = []

    simplicity_matches = list(_SIMPLICITY_RX.finditer(clean_text))
    feature_items = [
        i for i in items if i.category.lower() in {"feature", "features"} or "features" in i.detail_keys
    ]
    scope_items = [
        i for i in items if i.category.lower() in {"scope", "page", "pages"} or "pages" in i.detail_keys
    ]
    distinct_feature_matches = list(_FEATURE_SCAN_RX.finditer(clean_text))
    distinct_features = list(dict.fromkeys(m.group(0).lower() for m in distinct_feature_matches))
    feature_quotes_from_scan = list(dict.fromkeys(m.group(0) for m in distinct_feature_matches))
    complex_features = [f for f in distinct_features if not _LIGHTWEIGHT_FEATURE_RX.match(f)]
    complex_item_count = sum(
        1 for i in feature_items if not _LIGHTWEIGHT_FEATURE_RX.match((i.quote or "").strip())
    )
    feature_count = max(len(feature_items), len(distinct_features))
    complex_feature_count = max(complex_item_count, len(complex_features))
    max_pages, page_quote = _extract_max_page_count(clean_text)
    tight_deadline = _TIGHT_DEADLINE_RX.search(clean_text)

    feature_quotes = [i.quote for i in feature_items if i.quote] or feature_quotes_from_scan
    scope_summary_parts: list[str] = []
    if max_pages >= 2:
        scope_summary_parts.append(f"{max_pages} pages/screens")
    if feature_count > 0:
        sample = ", ".join(distinct_features[:3])
        scope_summary_parts.append(f"{feature_count} features ({sample})")
    scope_summary = " and ".join(scope_summary_parts) or "extensive multi-feature scope"

    # 1. Scope-vs-simplicity mismatch (keep first for downstream consumers).
    if simplicity_matches and (feature_count >= 5 or complex_feature_count >= 3):
        simplicity_quote = simplicity_matches[0].group(0)
        involved_ids = [i.id for i in feature_items]
        quotes = [simplicity_quote] + feature_quotes[:3]
        if tight_deadline:
            desc = (
                f'Requested "{simplicity_quote}" scope conflicts with {feature_count} features '
                f'({", ".join(distinct_features[:4])}) and a tight deadline ("{tight_deadline.group(0)}") — '
                "a minimal single-pass build cannot realistically deliver all of these."
            )
            quotes.append(tight_deadline.group(0))
        else:
            desc = (
                f'Requested "{simplicity_quote}" scope conflicts with {feature_count} complex/distinct features '
                f'({", ".join(distinct_features[:4])}) — these require non-trivial architecture and QA.'
            )
        contradictions.append(
            ContradictionFlag(
                id="contradiction-scope-complexity",
                type="scope_complexity_mismatch",
                description=desc,
                item_ids=involved_ids,
                quotes=list(dict.fromkeys(quotes)),
            )
        )

    # 2. Timeline-vs-scope conflict (works even when "simple" is NOT stated).
    short_deadlines = _find_short_delivery_deadlines(clean_text)
    extensive_scope = (
        complex_feature_count >= 3
        or feature_count >= 4
        or max_pages >= 8
        or (max_pages >= 5 and feature_count >= 2)
    )
    if short_deadlines and extensive_scope:
        deadline_quote = short_deadlines[0]
        short_deadline_items = [
            i
            for i in items
            if i.quote
            and any(sd.lower() in i.quote.lower() or i.quote.lower() in sd.lower() for sd in short_deadlines)
        ]
        involved_ids = list(
            dict.fromkeys([i.id for i in short_deadline_items] + [i.id for i in scope_items] + [i.id for i in feature_items])
        )
        quotes = [deadline_quote]
        if page_quote:
            quotes.append(page_quote)
        quotes.extend(feature_quotes[:3])
        contradictions.append(
            ContradictionFlag(
                id="contradiction-timeline-scope",
                type="timeline_vs_scope",
                description=(
                    f'Short delivery deadline ("{deadline_quote}") conflicts with extensive scope '
                    f"({scope_summary}) — completing implementation, integration, and QA in that window is unrealistic."
                ),
                item_ids=involved_ids,
                quotes=list(dict.fromkeys(q for q in quotes if q)),
            )
        )

    # 3. Conflicting budgets (avoids false alarms on recurring/historical/phased spend) + budget-vs-scope check.
    budget_items = [i for i in items if i.category.lower() == "budget" and i.quote]
    budget_values: list[tuple[str, BriefItem]] = []
    for item in budget_items:
        quote = item.quote or ""
        ctx = _item_context_window(item, clean_text, radius=42)
        if _NON_CONFLICT_BUDGET_CTX_RX.search(ctx):
            continue
        nums = _NUMBER_RX.findall(quote)
        if nums:
            budget_values.append((_normalize_number(nums[0]), item))

    if len({val for val, _ in budget_values}) > 1:
        for _, item in budget_values:
            item.label = "Unclear"
            item.downgraded = True
            item.confidence = 0.45
            item.reason = "Conflicting budget figures found in the request."
        q_pair = " vs. ".join(f'"{item.quote}"' for _, item in budget_values[:2] if item.quote)
        contradictions.append(
            ContradictionFlag(
                id="contradiction-budget",
                type="conflicting_budget",
                description=f"Multiple differing build budgets ({q_pair}) were stated and cannot both apply — confirm the single approved cap.",
                item_ids=[item.id for _, item in budget_values],
                quotes=[item.quote for _, item in budget_values if item.quote],
            )
        )
    elif len(budget_values) == 1 and (complex_feature_count >= 4 or max_pages >= 8):
        val_str, b_item = budget_values[0]
        currency = _budget_currency_code(b_item.quote or b_item.text)
        try:
            amount = float(val_str)
        except ValueError:
            amount = 0.0
        too_low = (
            (currency in {"USD", "EUR", "GBP"} and 0 < amount < 600)
            or (currency == "INR" and 0 < amount < 25000)
        )
        if too_low and b_item.quote:
            b_quotes = [b_item.quote] + ([page_quote] if page_quote else []) + feature_quotes[:3]
            contradictions.append(
                ContradictionFlag(
                    id="contradiction-budget-scope",
                    type="budget_vs_scope",
                    description=(
                        f'Stated budget ("{b_item.quote}") conflicts with extensive requested scope '
                        f"({scope_summary}) — the cap is unlikely to cover full build and integration."
                    ),
                    item_ids=list(dict.fromkeys([b_item.id] + [i.id for i in feature_items] + [i.id for i in scope_items])),
                    quotes=list(dict.fromkeys(q for q in b_quotes if q)),
                )
            )

    # 4. Conflicting deadlines (commitments with explicit dates only; ignore phased/milestone dates).
    deadline_items = [
        i
        for i in items
        if i.temporal_role == "commitment" and has_explicit_calendar_date(i.quote or "")
    ]
    deadline_values: list[tuple[str, BriefItem]] = []
    for item in deadline_items:
        ctx = _item_context_window(item, clean_text, radius=42)
        if _PHASED_DATE_CTX_RX.search(ctx):
            continue
        m = _MONTH_DAY_RX.search(item.quote or "")
        if m:
            deadline_values.append((m.group(0).lower(), item))
    if len({val for val, _ in deadline_values}) > 1:
        for _, item in deadline_values:
            item.label = "Unclear"
            item.downgraded = True
            item.confidence = 0.45
            item.reason = "Conflicting deadline dates found in the request."
        d_pair = " vs. ".join(f'"{item.quote}"' for _, item in deadline_values[:2] if item.quote)
        contradictions.append(
            ContradictionFlag(
                id="contradiction-deadline",
                type="conflicting_deadline",
                description=f"Multiple differing target dates ({d_pair}) create an ambiguous deadline — confirm the exact final delivery date.",
                item_ids=[item.id for _, item in deadline_values],
                quotes=[item.quote for _, item in deadline_values if item.quote],
            )
        )

    # 5. ASAP / urgent + no rush contradiction.
    urgent_match = _URGENT_RX.search(clean_text)
    no_rush_match = _NO_RUSH_RX.search(clean_text)
    if urgent_match and no_rush_match:
        for item in deadline_items:
            if item.label == "Confirmed":
                item.label = "Unclear"
                item.downgraded = True
                item.confidence = 0.45
                item.reason = "Timeline urgency conflicts with 'no rush' phrasing."
        contradictions.append(
            ContradictionFlag(
                id="contradiction-timeline-urgency",
                type="conflicting_timeline_urgency",
                description=(
                    f'Request states both urgent delivery ("{urgent_match.group(0)}") and '
                    f'a relaxed timeline ("{no_rush_match.group(0)}"), which conflict on schedule priority.'
                ),
                item_ids=[i.id for i in deadline_items],
                quotes=[urgent_match.group(0), no_rush_match.group(0)],
            )
        )

    # 6. Conflicting confirmed platforms (unless integration/migration/headless/historical is mentioned).
    monolithic_platforms = {"shopify", "wordpress", "wix", "webflow", "squarespace", "framer"}
    _historical_platform_ctx_rx = re.compile(
        r"\b(?:last\s+site|old\s+site|previous(?:ly)?|ran\s+our\s+last|former(?:ly)?|used\s+to|existing)\b",
        re.IGNORECASE,
    )
    platform_items = [
        i
        for i in items
        if i.category.lower() == "platform"
        and i.label == "Confirmed"
        and (i.quote or "").strip().lower() in monolithic_platforms
        and not _historical_platform_ctx_rx.search(_item_context_window(i, clean_text, radius=42))
    ]
    platform_names = {(i.quote or "").strip().lower(): i for i in platform_items}
    if len(platform_names) > 1 and not re.search(
        r"\b(?:migrat\w*|integrat\w*|connect\w*|sync\w*|headless|via)\b", clean_text, re.I
    ):
        for item in platform_items:
            item.label = "Unclear"
            item.downgraded = True
            item.confidence = 0.45
            item.reason = "Multiple platforms mentioned without clarifying which is primary."
        p_pair = " vs. ".join(f'"{i.quote}"' for i in platform_items[:2] if i.quote)
        contradictions.append(
            ContradictionFlag(
                id="contradiction-platform",
                type="conflicting_platform",
                description=f"Multiple standalone platforms ({p_pair}) were named without migration or integration context — confirm which primary platform to use.",
                item_ids=[i.id for i in platform_items],
                quotes=[i.quote for i in platform_items if i.quote],
            )
        )

    return contradictions


def analyze_gaps_and_score(
    verified_items: list[BriefItem],
    clean_text: str,
    total_proposed_quotes: int,
    rejected_count: int = 0,
    retry_rounds: int = 0,
) -> GapAnalysisResult:
    """Emit Missing items for uncovered project-type taxonomy categories, detect contradictions, and score."""
    items = [item.model_copy(deep=True) for item in verified_items]
    project_type = detect_project_type(clean_text)
    taxonomy = get_taxonomy_for_project_type(project_type)

    for entry in taxonomy:
        covered = any(_item_matches_taxonomy(item, entry, clean_text) for item in items)
        if not covered:
            items.append(
                BriefItem(
                    id=f"missing-{entry['key']}",
                    label="Missing",
                    category=entry["category"],
                    text=entry["missing_claim"],
                    quote=None,
                    start_offset=None,
                    end_offset=None,
                    reason="Not stated in the client request.",
                    detail_keys=[entry["key"]],
                    confidence=0.0,
                )
            )

    contradictions = _detect_contradictions(items, clean_text)

    verified_quotes = sum(
        1
        for item in items
        if item.quote and item.start_offset is not None and item.end_offset is not None
    )
    effective_total_proposed = max(total_proposed_quotes, verified_quotes + rejected_count)
    quote_verification_rate = (
        round(verified_quotes / effective_total_proposed, 4)
        if effective_total_proposed > 0
        else 0.0
    )

    confirmed_items = sum(1 for item in items if item.label == "Confirmed")
    total_items = len(items)
    readiness_score = round((confirmed_items / total_items) * 100) if total_items > 0 else 0

    if effective_total_proposed == 0:
        confidence_score = 0.0
    elif confirmed_items == 0:
        quoted_confs = [item.confidence for item in items if item.quote]
        avg_conf = sum(quoted_confs) / len(quoted_confs) if quoted_confs else 0.0
        confidence_score = round(min(50.0, avg_conf * 100.0), 1)
    else:
        confidence_score = round((verified_quotes / effective_total_proposed) * 100, 1)

    if readiness_score >= 80 and len(contradictions) == 0:
        readiness_band = "ready"
    elif readiness_score >= 50:
        readiness_band = "almost_ready"
    else:
        readiness_band = "needs_clarification"

    metrics = Metrics(
        confidence_score=confidence_score,
        verified_quotes=verified_quotes,
        total_proposed_quotes=effective_total_proposed,
        readiness_score=readiness_score,
        confirmed_items=confirmed_items,
        total_items=total_items,
        rejected_count=rejected_count,
        retry_rounds=retry_rounds,
        contradiction_count=len(contradictions),
        quote_verification_rate=quote_verification_rate,
        readiness_band=readiness_band,
    )

    return GapAnalysisResult(
        items=items,
        contradictions=contradictions,
        metrics=metrics,
        project_type=project_type,
    )
