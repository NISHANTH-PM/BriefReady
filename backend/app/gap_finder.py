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

_SIMPLICITY_RX = re.compile(r"\b(?:simple|minimal|basic|1-page|single-page|one-page)\b", re.IGNORECASE)
_TIGHT_DEADLINE_RX = re.compile(
    r"\b(?:tomorrow|today|asap|urgent|this\s+week|next\s+week|in\s+[1-5]\s+days?|"
    r"48\s+hours?|72\s+hours?|few\s+days|jaldi)\b",
    re.IGNORECASE,
)
_URGENT_RX = re.compile(r"\b(?:asap|urgent|immediately|today|tomorrow|jaldi|right\s+away)\b", re.IGNORECASE)
_NO_RUSH_RX = re.compile(
    r"\b(?:no\s+rush|no\s+hurry|whenever|take\s+your\s+time|not\s+urgent|flexible\s+timeline)\b",
    re.IGNORECASE,
)
_FEATURE_SCAN_RX = re.compile(
    r"\b(?:subscriptions?|login|auth(?:entication)?|payments?|checkout|blog|contact\s+form|"
    r"online\s+ordering|booking|dashboard|admin\s+(?:panel|portal)|gallery|search|"
    r"newsletter|e-?commerce|role-based\s+access|multi-language|crm|analytics|"
    r"calendar\s+sync|live\s+chat|inventory|notifications?)\b",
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


def _detect_contradictions(items: list[BriefItem], clean_text: str) -> list[ContradictionFlag]:
    contradictions: list[ContradictionFlag] = []

    # 1. Simplicity claim combined with >= 5 features (and optional tight deadline).
    simplicity_matches = list(_SIMPLICITY_RX.finditer(clean_text))
    feature_items = [i for i in items if i.category.lower() in {"feature", "features"} or "features" in i.detail_keys]
    distinct_features = {m.group(0).lower() for m in _FEATURE_SCAN_RX.finditer(clean_text)}
    feature_count = max(len(feature_items), len(distinct_features))
    tight_deadline = _TIGHT_DEADLINE_RX.search(clean_text)

    if simplicity_matches and feature_count >= 5:
        simplicity_quote = simplicity_matches[0].group(0)
        involved_ids = [i.id for i in feature_items]
        quotes = [simplicity_quote] + [i.quote for i in feature_items if i.quote][:3]
        if tight_deadline:
            desc = (
                f'Contradiction: client requested "{simplicity_quote}" scope alongside '
                f"{feature_count} features and a tight deadline (\"{tight_deadline.group(0)}\")."
            )
            quotes.append(tight_deadline.group(0))
        else:
            desc = (
                f'Contradiction: client requested "{simplicity_quote}" scope alongside '
                f"{feature_count} distinct features."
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

    # 2. Conflicting budgets (handles 20k, 3 lakh, etc.).
    budget_items = [i for i in items if i.category.lower() == "budget" and i.quote]
    budget_values: list[tuple[str, BriefItem]] = []
    for item in budget_items:
        nums = _NUMBER_RX.findall(item.quote or "")
        if nums:
            budget_values.append((_normalize_number(nums[0]), item))
    if len({val for val, _ in budget_values}) > 1:
        for _, item in budget_values:
            item.label = "Unclear"
            item.downgraded = True
            item.confidence = 0.45
            item.reason = "Conflicting budget figures found in the request."
        contradictions.append(
            ContradictionFlag(
                id="contradiction-budget",
                type="conflicting_budget",
                description="Multiple differing budget figures were stated in the same request.",
                item_ids=[item.id for _, item in budget_values],
                quotes=[item.quote for _, item in budget_values if item.quote],
            )
        )

    # 3. Conflicting deadlines (commitments with explicit dates only).
    deadline_items = [
        i
        for i in items
        if i.temporal_role == "commitment" and has_explicit_calendar_date(i.quote or "")
    ]
    deadline_values: list[tuple[str, BriefItem]] = []
    for item in deadline_items:
        m = _MONTH_DAY_RX.search(item.quote or "")
        if m:
            deadline_values.append((m.group(0).lower(), item))
    if len({val for val, _ in deadline_values}) > 1:
        for _, item in deadline_values:
            item.label = "Unclear"
            item.downgraded = True
            item.confidence = 0.45
            item.reason = "Conflicting deadline dates found in the request."
        contradictions.append(
            ContradictionFlag(
                id="contradiction-deadline",
                type="conflicting_deadline",
                description="Multiple differing target dates were stated in the same request.",
                item_ids=[item.id for _, item in deadline_values],
                quotes=[item.quote for _, item in deadline_values if item.quote],
            )
        )

    # 4. ASAP / urgent + no rush contradiction.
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
                    f'Contradiction: request states both "{urgent_match.group(0)}" '
                    f'and "{no_rush_match.group(0)}".'
                ),
                item_ids=[i.id for i in deadline_items],
                quotes=[urgent_match.group(0), no_rush_match.group(0)],
            )
        )

    # 5. Conflicting confirmed platforms (unless integration/migration/headless is mentioned).
    monolithic_platforms = {"shopify", "wordpress", "wix", "webflow", "squarespace"}
    platform_items = [
        i
        for i in items
        if i.category.lower() == "platform"
        and i.label == "Confirmed"
        and (i.quote or "").strip().lower() in monolithic_platforms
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
        contradictions.append(
            ContradictionFlag(
                id="contradiction-platform",
                type="conflicting_platform",
                description="Multiple conflicting platforms were named without integration context.",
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
