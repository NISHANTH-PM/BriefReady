"""Brief builder ('To be confirmed' defaults), checklist builder, and Must-Ask/Nice-to-Ask ranker."""

from __future__ import annotations

from app.gap_finder import get_taxonomy_for_project_type
from app.schemas import (
    BriefField,
    BriefItem,
    ChecklistItem,
    ContradictionFlag,
    Guidance,
    QuestionItem,
)
from app.validators import find_relative_dates, find_vague_terms, is_deadline_evidence, is_temporal_item

TBC_DEFAULT = "To be confirmed"

BRIEF_FIELD_DEFS: list[tuple[str, str, set[str], set[str]]] = [
    ("pages", "Scope & Pages", {"pages"}, {"Scope", "Page", "Pages"}),
    ("features", "Features & Deliverables", {"features"}, {"Feature", "Features", "Deliverable", "Tooling"}),
    ("platform", "Platform", {"platform"}, {"Platform", "Platform and size", "Tech stack"}),
    ("deadline", "Deadline", {"deadline"}, {"Deadline", "Date", "Timeline"}),
    ("budget", "Budget", {"budget"}, {"Budget", "Budget covers"}),
    ("content_owner", "Content Owner", {"content_owner"}, {"Content", "Client provides", "Content owner"}),
    ("definition_of_done", "Definition of Done", {"definition_of_done"}, {"Definition of done", "Approval", "Acceptance"}),
]

_MUST_TAXONOMY_KEYS = {"pages", "features", "content_owner", "deadline", "budget"}
_MUST_CATEGORIES = {"scope", "page", "pages", "feature", "features", "content", "client provides", "content owner", "deadline", "date", "budget", "budget covers"}


def build_brief_fields(items: list[BriefItem]) -> dict[str, BriefField]:
    """Build editable brief fields defaulting any unconfirmed field to 'To be confirmed'."""
    fields: dict[str, BriefField] = {}
    for key, label, detail_keys, cat_aliases in BRIEF_FIELD_DEFS:
        aliases_lower = {c.lower() for c in cat_aliases}
        confirmed_items = [
            item
            for item in items
            if item.label == "Confirmed"
            and (bool(detail_keys.intersection(item.detail_keys)) or item.category.lower() in aliases_lower)
        ]
        if key == "deadline":
            confirmed_items = [item for item in confirmed_items if is_deadline_evidence(item)]
        if confirmed_items:
            value = "; ".join(
                f'"{item.reply_quote}" (client reply)' if item.reply_quote else item.text
                for item in confirmed_items
            )
            fields[key] = BriefField(
                key=key,
                label=label,
                value=value,
                confirmed=True,
                linked_item_ids=[item.id for item in confirmed_items],
                quotes=[item.quote for item in confirmed_items if item.quote],
            )
        else:
            fields[key] = BriefField(
                key=key,
                label=label,
                value=TBC_DEFAULT,
                confirmed=False,
                linked_item_ids=[],
                quotes=[],
            )
    return fields


def build_checklist(items: list[BriefItem], project_type: str = "website") -> list[ChecklistItem]:
    """Build deterministic taxonomy checklist entries reflecting Confirmed/Unclear/Missing state."""
    taxonomy = get_taxonomy_for_project_type(project_type)
    checklist: list[ChecklistItem] = []

    for entry in taxonomy:
        key = entry["key"]
        aliases_lower = {a.lower() for a in entry.get("aliases", [])}
        matching = [
            item
            for item in items
            if key in item.detail_keys or item.category.lower() in aliases_lower
        ]
        if key == "deadline":
            matching = [
                item
                for item in matching
                if item.label == "Missing"
                or (item.temporal_role == "commitment" and (item.label != "Confirmed" or is_deadline_evidence(item)))
            ]

        confirmed = [i for i in matching if i.label == "Confirmed"]
        unclear = [i for i in matching if i.label == "Unclear"]
        missing = [i for i in matching if i.label == "Missing"]

        if confirmed and not unclear and not missing:
            primary = confirmed[0]
            status = "confirmed"
            text = "; ".join(i.text for i in confirmed)
        elif unclear:
            primary = unclear[0]
            status = "unclear"
            text = primary.text
        elif confirmed:
            # Partially confirmed while another item in same category remains unclear/missing
            primary = missing[0] if missing else confirmed[0]
            status = "unclear"
            text = f"{confirmed[0].text} (open items remain)"
        else:
            primary = missing[0] if missing else None
            status = "missing"
            text = primary.text if primary else entry["missing_claim"]

        checklist.append(
            ChecklistItem(
                id=f"check-{key}",
                key=key,
                label=entry["label"],
                category=entry["category"],
                status=status,
                checked=False,
                text=text,
                quote=primary.quote if primary else None,
                linked_item_id=primary.id if primary else None,
            )
        )
    return checklist


_CONTRADICTION_QUESTION_TEMPLATES: dict[str, str] = {
    "scope_complexity_mismatch": (
        "Your request asks for a simple/minimal build alongside multiple complex features "
        "— should we trim Phase 1 features to fit a minimal release, or expand the timeline and budget?"
    ),
    "timeline_vs_scope": (
        "Your target deadline is very tight for the full scope requested "
        "— which must-have deliverables should be in Phase 1 to hit the deadline, or can the launch date move?"
    ),
    "budget_vs_scope": (
        "The stated budget is tight for the full feature list requested "
        "— which features are essential for Phase 1, or is there flexibility to increase the budget?"
    ),
    "conflicting_budget": (
        "Multiple budget figures were mentioned — which single approved budget applies to this project?"
    ),
    "conflicting_deadline": (
        "Multiple target delivery dates were mentioned — which exact calendar date is the committed final deadline?"
    ),
    "conflicting_timeline_urgency": (
        "Your request mentions both urgent delivery and no rush — what is the true priority and target calendar date?"
    ),
    "conflicting_platform": (
        "Multiple standalone platforms were named — which single platform should be the primary build target (or should they be integrated)?"
    ),
}


def _format_contradiction_question(contradiction: ContradictionFlag) -> str:
    quote_hint = ""
    if len(contradiction.quotes) >= 2:
        quote_hint = f' ("{contradiction.quotes[0]}" vs. "{contradiction.quotes[1]}")'
    elif len(contradiction.quotes) == 1:
        quote_hint = f' ("{contradiction.quotes[0]}")'
    base = _CONTRADICTION_QUESTION_TEMPLATES.get(contradiction.type)
    if base:
        return f"Conflict detected{quote_hint}: {base}"
    return f"We noticed a potential conflict{quote_hint}: {contradiction.description} Which priority should take precedence?"


def build_questions(
    items: list[BriefItem],
    contradictions: list[ContradictionFlag] | None = None,
    project_type: str = "website",
) -> list[QuestionItem]:
    """Generate and rank neutral clarification questions ('must' before 'nice')."""
    taxonomy_by_key = {entry["key"]: entry for entry in get_taxonomy_for_project_type(project_type)}
    taxonomy_by_cat = {
        alias.lower(): entry
        for entry in taxonomy_by_key.values()
        for alias in entry.get("aliases", [])
    }

    questions: list[QuestionItem] = []

    for item in items:
        if item.label == "Confirmed":
            continue

        if item.label == "Missing":
            entry = None
            for dk in item.detail_keys:
                if dk in taxonomy_by_key:
                    entry = taxonomy_by_key[dk]
                    break
            if entry is None:
                entry = taxonomy_by_cat.get(item.category.lower())

            q_text = entry["question"] if entry else f"Could you clarify: {item.text}?"
            priority = entry["priority"] if entry else (
                "must" if item.category.lower() in _MUST_CATEGORIES else "nice"
            )
            questions.append(
                QuestionItem(
                    id=f"q-{item.id}",
                    priority=priority,
                    status="open",
                    text=q_text,
                    linked_item_id=item.id,
                    source_quote=None,
                    why="Not stated in the client request",
                )
            )
            continue

        if is_temporal_item(item) and item.temporal_role not in {"commitment"}:
            continue

        # Unclear item
        quote_str = item.quote or ""
        rel_hits = find_relative_dates(quote_str)
        vague_hits = find_vague_terms(quote_str)

        if item.category.lower() == "date" or rel_hits:
            rel_phrase = rel_hits[0]["term"] if rel_hits else quote_str
            questions.append(
                QuestionItem(
                    id=f"q-{item.id}",
                    priority="must",
                    status="open",
                    text=f'What exact calendar date does "{rel_phrase}" refer to?',
                    linked_item_id=item.id,
                    source_quote=item.quote,
                    why="Relative date",
                )
            )
        elif vague_hits:
            first_hit = vague_hits[0]
            term = first_hit["term"]
            is_timeline = bool(first_hit["is_timeline"])
            priority = "must" if (is_timeline or item.category.lower() in _MUST_CATEGORIES) else "nice"
            q_text = (
                f'By what exact calendar date do you need this ("{term}")?'
                if is_timeline
                else f'What does "{term}" mean in measurable terms or concrete examples?'
            )
            questions.append(
                QuestionItem(
                    id=f"q-{item.id}",
                    priority=priority,
                    status="open",
                    text=q_text,
                    linked_item_id=item.id,
                    source_quote=item.quote,
                    why="Timeline" if is_timeline else "Vague term",
                )
            )
        else:
            is_must = (
                bool(_MUST_TAXONOMY_KEYS.intersection(item.detail_keys))
                or item.category.lower() in _MUST_CATEGORIES
            )
            questions.append(
                QuestionItem(
                    id=f"q-{item.id}",
                    priority="must" if is_must else "nice",
                    status="open",
                    text=f"Could you clarify the exact requirement for: {item.text}?",
                    linked_item_id=item.id,
                    source_quote=item.quote,
                    why=item.reason or "Needs clarification",
                )
            )

    for contradiction in contradictions or []:
        questions.append(
            QuestionItem(
                id=f"q-{contradiction.id}",
                priority="must",
                status="open",
                text=_format_contradiction_question(contradiction),
                linked_item_id=contradiction.item_ids[0] if contradiction.item_ids else None,
                source_quote=contradiction.quotes[0] if contradiction.quotes else None,
                why="Contradiction detected",
            )
        )

    return sorted(questions, key=lambda q: 0 if q.priority == "must" else 1)


def build_guidance(
    items: list[BriefItem],
    questions: list[QuestionItem],
    contradictions: list[ContradictionFlag] | None = None,
) -> Guidance:
    """Compute code-driven next-best-action guidance for the user."""
    contradiction_list = contradictions or []
    must_questions = [q for q in questions if q.priority == "must" and q.status == "open"]
    must_ask_remaining = len(must_questions)
    ready_to_send = must_ask_remaining == 0 and len(contradiction_list) == 0

    priority_order: list[str] = []
    seen: set[str] = set()
    for q in questions:
        if q.linked_item_id and q.linked_item_id not in seen:
            seen.add(q.linked_item_id)
            priority_order.append(q.linked_item_id)

    if len(contradiction_list) > 0:
        stage_hint = "resolve_contradictions"
        next_action = (
            f"Resolve {len(contradiction_list)} contradiction(s) and "
            f"{must_ask_remaining} must-ask item(s) before sending."
        )
    elif must_ask_remaining > 0:
        stage_hint = "clarify_must_haves"
        next_action = f"Review or send {must_ask_remaining} must-ask question(s) to the client."
    elif any(i.label != "Confirmed" for i in items):
        stage_hint = "review_optional"
        next_action = "All must-haves confirmed. Copy brief or ask optional questions."
    else:
        stage_hint = "ready"
        next_action = "Your brief is ready to copy and send to the client."

    return Guidance(
        stage_hint=stage_hint,
        next_action=next_action,
        must_ask_remaining=must_ask_remaining,
        ready_to_send=ready_to_send,
        priority_order=priority_order,
    )
