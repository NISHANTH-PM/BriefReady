"""Deterministic verification validators for quotes, offsets, numbers/dates, and vague terms."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

import regex

from app.schemas import ErrorCode, Label, ProposedItem, ValidationResult

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

_MONTH_PATTERN = (
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
    r"Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
)

HARD_DATE_RX = regex.compile(
    rf"\b{_MONTH_PATTERN}\.?\s+\d{{1,2}}(?:st|nd|rd|th)?(?:,?\s+\d{{4}})?\b"
    rf"|\b\d{{1,2}}(?:st|nd|rd|th)?\s+{_MONTH_PATTERN}\.?(?:,?\s+\d{{4}})?\b"
    r"|\b\d{4}-\d{2}-\d{2}\b"
    r"|\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b",
    regex.IGNORECASE,
)

_NUMBER_TOKEN_RX = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?")
_CURRENCY_SYMBOL_RX = re.compile(r"(\$|₹|€|£|\bUSD\b|\bINR\b|\bEUR\b|\bGBP\b)", re.IGNORECASE)
_MONTH_TOKEN_RX = re.compile(rf"\b{_MONTH_PATTERN}\b", re.IGNORECASE)

_CURRENCY_CANONICAL = {
    "$": "USD",
    "usd": "USD",
    "₹": "INR",
    "inr": "INR",
    "€": "EUR",
    "eur": "EUR",
    "£": "GBP",
    "gbp": "GBP",
}


@lru_cache(maxsize=1)
def load_vague_terms_config() -> dict[str, Any]:
    """Load vague terms and relative date patterns from data/vague_terms.json."""
    path = DATA_DIR / "vague_terms.json"
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


@lru_cache(maxsize=1)
def _compiled_vague_patterns() -> tuple[regex.Pattern[str], regex.Pattern[str], set[str]]:
    cfg = load_vague_terms_config()
    subjective = cfg.get("subjective_terms", [])
    timeline = cfg.get("timeline_terms", [])
    all_terms = sorted(set(subjective + timeline), key=len, reverse=True)
    escaped_terms = "|".join(regex.escape(term) for term in all_terms)
    vague_rx = regex.compile(rf"(?<!\w)(?:{escaped_terms})(?!\w)", regex.IGNORECASE)

    rel_patterns = cfg.get("relative_date_patterns", [])
    rel_rx = regex.compile("|".join(f"(?:{pat})" for pat in rel_patterns), regex.IGNORECASE)
    return vague_rx, rel_rx, {t.lower() for t in timeline}


def find_vague_terms(text: str) -> list[dict[str, Any]]:
    """Find all vague/subjective or non-calendar timeline terms inside text."""
    if not text:
        return []
    vague_rx, _, timeline_set = _compiled_vague_patterns()
    return [
        {
            "term": match.group(0),
            "start": match.start(),
            "end": match.end(),
            "is_timeline": match.group(0).lower() in timeline_set,
        }
        for match in vague_rx.finditer(text)
    ]


def find_relative_dates(text: str) -> list[dict[str, Any]]:
    """Find relative date expressions (e.g., 'next Tuesday', 'end of month')."""
    if not text:
        return []
    _, rel_rx, _ = _compiled_vague_patterns()
    return [
        {
            "term": match.group(0),
            "start": match.start(),
            "end": match.end(),
        }
        for match in rel_rx.finditer(text)
    ]


def compute_quote_offsets(clean_text: str, quote: str) -> tuple[int, int] | None:
    """Verify exact substring presence and return (start_offset, end_offset) or None."""
    if not quote:
        return None
    idx = clean_text.find(quote)
    if idx < 0:
        return None
    return idx, idx + len(quote)


def _normalize_number(token: str) -> str:
    """Normalize commas and trailing .0 in numeric tokens for deterministic comparison."""
    cleaned = token.replace(",", "")
    if "." in cleaned:
        cleaned = cleaned.rstrip("0").rstrip(".")
    return cleaned


def _normalize_month(token: str) -> str:
    return token[:3].lower()


def check_numbers_and_dates_match(claim_text: str, quote: str) -> bool:
    """Verify every number, currency unit, and month/date in claim_text appears in quote."""
    claim_numbers = [_normalize_number(m.group(0)) for m in _NUMBER_TOKEN_RX.finditer(claim_text)]
    quote_numbers = {_normalize_number(m.group(0)) for m in _NUMBER_TOKEN_RX.finditer(quote)}
    for num in claim_numbers:
        if num not in quote_numbers:
            return False

    claim_currencies = {
        _CURRENCY_CANONICAL[m.group(1).lower()]
        for m in _CURRENCY_SYMBOL_RX.finditer(claim_text)
        if m.group(1).lower() in _CURRENCY_CANONICAL
    }
    quote_currencies = {
        _CURRENCY_CANONICAL[m.group(1).lower()]
        for m in _CURRENCY_SYMBOL_RX.finditer(quote)
        if m.group(1).lower() in _CURRENCY_CANONICAL
    }
    if claim_currencies and not claim_currencies.issubset(quote_currencies):
        return False

    claim_months = {_normalize_month(m.group(0)) for m in _MONTH_TOKEN_RX.finditer(claim_text)}
    quote_months = {_normalize_month(m.group(0)) for m in _MONTH_TOKEN_RX.finditer(quote)}
    if claim_months and not claim_months.issubset(quote_months):
        return False

    return True


def validate_item(item: ProposedItem, clean_text: str) -> ValidationResult:
    """Run all deterministic guardrails on a single LLM-proposed item."""
    error_codes: list[ErrorCode] = []

    if item.label == "Missing":
        if item.quote and item.quote.strip():
            error_codes.append("MISSING_HAS_QUOTE")
            return ValidationResult(
                item_id=item.id,
                valid=False,
                error_codes=error_codes,
                enforced_label="Missing",
                reason="Missing items must carry quote=null.",
            )
        return ValidationResult(
            item_id=item.id,
            valid=True,
            error_codes=[],
            enforced_label="Missing",
            reason=item.reason or "Not stated in the client request.",
        )

    # Confirmed or Unclear items require an exact verbatim quote in clean_text.
    if not item.quote or not item.quote.strip():
        error_codes.append("QUOTE_NOT_FOUND")
        return ValidationResult(
            item_id=item.id,
            valid=False,
            error_codes=error_codes,
            enforced_label=item.label,
            reason="Confirmed or Unclear items require a verbatim quote.",
        )

    offsets = compute_quote_offsets(clean_text, item.quote)
    if offsets is None:
        error_codes.append("QUOTE_NOT_FOUND")
        return ValidationResult(
            item_id=item.id,
            valid=False,
            error_codes=error_codes,
            enforced_label=item.label,
            reason="Proposed quote was not found verbatim in the sanitised client request.",
        )

    start_offset, end_offset = offsets

    if not check_numbers_and_dates_match(item.text, item.quote):
        error_codes.append("NUMBER_MISMATCH")

    vague_hits = find_vague_terms(item.quote)
    rel_hits = find_relative_dates(item.quote)
    has_hard_date = bool(HARD_DATE_RX.search(item.quote))
    has_unresolved_relative_date = bool(rel_hits) and not has_hard_date

    enforced_label: Label = item.label
    reason = item.reason

    if vague_hits or has_unresolved_relative_date:
        enforced_label = "Unclear"
        if item.label == "Confirmed":
            error_codes.append("VAGUE_TERM_CONFIRMED")
            if vague_hits:
                reason = f"Vague term '{vague_hits[0]['term']}' requires concrete criteria."
            else:
                reason = f"Relative date '{rel_hits[0]['term']}' requires a calendar date."

    is_valid = len(error_codes) == 0
    return ValidationResult(
        item_id=item.id,
        valid=is_valid,
        error_codes=error_codes,
        start_offset=start_offset,
        end_offset=end_offset,
        enforced_label=enforced_label,
        reason=reason,
    )


def needs_claim_checker(item: ProposedItem, validation: ValidationResult) -> bool:
    """Return True when deterministic regex passed Confirmed item and Temp-0 checker should verify entailment."""
    if item.label != "Confirmed" or validation.enforced_label != "Confirmed":
        return False
    if "QUOTE_NOT_FOUND" in validation.error_codes or "NUMBER_MISMATCH" in validation.error_codes:
        return False
    if not item.quote:
        return False
    # Skip LLM checker if claim is trivially identical to quote (ignoring case/punctuation).
    norm_claim = re.sub(r"[^a-z0-9]+", " ", item.text.lower()).strip()
    norm_quote = re.sub(r"[^a-z0-9]+", " ", item.quote.lower()).strip()
    if norm_claim == norm_quote:
        return False
    return True
