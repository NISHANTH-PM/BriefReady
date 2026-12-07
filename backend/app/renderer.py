"""Brief builder ('To be confirmed' defaults), checklist builder, and Must-Ask/Nice-to-Ask ranker."""

from __future__ import annotations

from app.gap_finder import load_gap_taxonomy
from app.schemas import (
    BriefField,
    BriefItem,
    ChecklistItem,
    ContradictionFlag,
    QuestionItem,
)
from app.validators import find_relative_dates, find_vague_terms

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


def build_checklist(items: list[BriefItem]) -> list[ChecklistItem]:
    """Build deterministic taxonomy checklist entries reflecting Confirmed/Unclear/Missing state."""
    taxonomy = load_gap_taxonomy()
    checklist: list[ChecklistItem] = []

    for entry in taxonomy:
        key = entry["key"]
        aliases_lower = {a.lower() for a in entry.get("aliases", [])}
        matching = [
            item
            for item in items
            if key in item.detail_keys or item.category.lower() in aliases_lower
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


def build_questions(
    items: list[BriefItem],
    contradictions: list[ContradictionFlag] | None = None,
) -> list[QuestionItem]:
    """Generate and rank neutral clarification questions ('must' before 'nice')."""
    taxonomy_by_key = {entry["key"]: entry for entry in load_gap_taxonomy()}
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
                text=f"We noticed a potential conflict ({contradiction.description}) — which priority should take precedence?",
                linked_item_id=contradiction.item_ids[0] if contradiction.item_ids else None,
                source_quote=contradiction.quotes[0] if contradiction.quotes else None,
                why="Contradiction detected",
            )
        )

    return sorted(questions, key=lambda q: 0 if q.priority == "must" else 1)
