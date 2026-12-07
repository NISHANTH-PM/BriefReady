"""Fixed JSON taxonomy checker, deterministic contradiction detector, and metrics calculator."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.schemas import BriefItem, ContradictionFlag, Metrics

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

_SIMPLICITY_RX = re.compile(r"\b(?:simple|minimal|basic|1-page|single-page|one-page)\b", re.IGNORECASE)
_TIGHT_DEADLINE_RX = re.compile(
    r"\b(?:tomorrow|today|asap|urgent|this\s+week|next\s+week|in\s+[1-5]\s+days?|"
    r"48\s+hours?|72\s+hours?|few\s+days)\b",
    re.IGNORECASE,
)
_FEATURE_SCAN_RX = re.compile(
    r"\b(?:subscriptions?|login|auth(?:entication)?|payments?|checkout|blog|contact\s+form|"
    r"online\s+ordering|booking|dashboard|admin\s+(?:panel|portal)|gallery|search|"
    r"newsletter|e-?commerce|role-based\s+access|multi-language|crm|analytics|"
    r"calendar\s+sync|live\s+chat|inventory|notifications?)\b",
    re.IGNORECASE,
)
_NUMBER_RX = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?")
_MONTH_DAY_RX = re.compile(
    r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}",
    re.IGNORECASE,
)


@lru_cache(maxsize=1)
def load_gap_taxonomy() -> list[dict[str, Any]]:
    """Load the fixed 7-category checklist taxonomy from data/gap_taxonomy.json."""
    path = DATA_DIR / "gap_taxonomy.json"
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    return list(data.get("taxonomy", []))


@dataclass
class GapAnalysisResult:
    """Output of taxonomy gap checking, contradiction detection, and scoring."""

    items: list[BriefItem]
    contradictions: list[ContradictionFlag]
    metrics: Metrics


def _item_matches_taxonomy(item: BriefItem, entry: dict[str, Any]) -> bool:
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

    # 2. Conflicting confirmed budgets.
    budget_items = [i for i in items if i.category.lower() == "budget" and i.label == "Confirmed" and i.quote]
    budget_values: list[tuple[str, BriefItem]] = []
    for item in budget_items:
        nums = _NUMBER_RX.findall(item.quote or "")
        if nums:
            budget_values.append((nums[0].replace(",", ""), item))
    if len({val for val, _ in budget_values}) > 1:
        for _, item in budget_values:
            item.label = "Unclear"
            item.downgraded = True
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

    # 3. Conflicting confirmed deadlines.
    deadline_items = [i for i in items if i.category.lower() == "deadline" and i.label == "Confirmed" and i.quote]
    deadline_values: list[tuple[str, BriefItem]] = []
    for item in deadline_items:
        m = _MONTH_DAY_RX.search(item.quote or "")
        if m:
            deadline_values.append((m.group(0).lower(), item))
    if len({val for val, _ in deadline_values}) > 1:
        for _, item in deadline_values:
            item.label = "Unclear"
            item.downgraded = True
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

    # 4. Conflicting confirmed platforms (unless integration/migration/headless is mentioned).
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
    """Emit Missing items for uncovered taxonomy categories, detect contradictions, and score."""
    items = [item.model_copy(deep=True) for item in verified_items]
    taxonomy = load_gap_taxonomy()

    for entry in taxonomy:
        covered = any(_item_matches_taxonomy(item, entry) for item in items)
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
                )
            )

    contradictions = _detect_contradictions(items, clean_text)

    verified_quotes = sum(
        1
        for item in items
        if item.quote and item.start_offset is not None and item.end_offset is not None
    )
    effective_total_proposed = max(total_proposed_quotes, verified_quotes + rejected_count)
    confidence_score = (
        round((verified_quotes / effective_total_proposed) * 100, 1)
        if effective_total_proposed > 0
        else 0.0
    )

    confirmed_items = sum(1 for item in items if item.label == "Confirmed")
    total_items = len(items)
    readiness_score = round((confirmed_items / total_items) * 100) if total_items > 0 else 0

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
    )

    return GapAnalysisResult(
        items=items,
        contradictions=contradictions,
        metrics=metrics,
    )
