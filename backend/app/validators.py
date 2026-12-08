"""Deterministic verification validators for quotes, offsets, numbers/dates, and vague terms."""

from __future__ import annotations

import difflib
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

_NUMBER_TOKEN_RX = re.compile(
    r"\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:k|m|b|lakh|lakhs|cr|crore))?\b",
    re.IGNORECASE,
)
_CURRENCY_SYMBOL_RX = re.compile(
    r"(\$|₹|€|£|\bRs\.?\b|\bUSD\b|\bINR\b|\bEUR\b|\bGBP\b|\bdollars?\b|\brupees?\b)",
    re.IGNORECASE,
)
_MONTH_TOKEN_RX = re.compile(rf"\b{_MONTH_PATTERN}\b", re.IGNORECASE)

_CURRENCY_CANONICAL = {
    "$": "USD",
    "usd": "USD",
    "dollar": "USD",
    "dollars": "USD",
    "₹": "INR",
    "inr": "INR",
    "rs": "INR",
    "rs.": "INR",
    "rupee": "INR",
    "rupees": "INR",
    "€": "EUR",
    "eur": "EUR",
    "£": "GBP",
    "gbp": "GBP",
}

_WRITTEN_NUM_MAP = {
    "one": "1",
    "two": "2",
    "three": "3",
    "four": "4",
    "five": "5",
    "six": "6",
    "seven": "7",
    "eight": "8",
    "nine": "9",
    "ten": "10",
    "eleven": "11",
    "twelve": "12",
    "fifteen": "15",
    "twenty": "20",
    "thirty": "30",
    "forty": "40",
    "fifty": "50",
    "hundred": "100",
    "single": "1",
}

_CONTENT_BOILERPLATE = {
    "page", "pages", "screen", "screens", "count", "included", "platform",
    "feature", "features", "required", "budget", "target", "date", "launch",
    "deadline", "client", "provides", "acceptance", "done", "criteria",
    "claim", "stated", "project", "uses", "with", "that", "this", "from",
    "need", "needs", "want", "wants", "scope", "timeline", "approval",
    "delivery", "content", "owner", "lacks", "currency", "amount", "worth",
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


_TRAILING_PUNCT = ".,;:!?\"'` \t\n\r"


def _normalize_with_pos_map(text: str) -> tuple[str, list[int], list[int]]:
    """Normalize text (lowercase, collapse whitespace, normalize quotes/dashes) with char index maps."""
    norm_chars: list[str] = []
    start_map: list[int] = []
    end_map: list[int] = []
    prev_space = True

    replacements = {
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2013": "-",
        "\u2014": "-",
    }

    for idx, ch in enumerate(text):
        mapped = replacements.get(ch, ch).lower()
        if mapped.isspace():
            if not prev_space and norm_chars:
                norm_chars.append(" ")
                start_map.append(idx)
                end_map.append(idx + 1)
                prev_space = True
        else:
            norm_chars.append(mapped)
            start_map.append(idx)
            end_map.append(idx + 1)
            prev_space = False

    if norm_chars and norm_chars[-1] == " ":
        norm_chars.pop()
        start_map.pop()
        end_map.pop()

    return "".join(norm_chars), start_map, end_map


def _normalize_plain(text: str) -> str:
    norm, _, _ = _normalize_with_pos_map(text)
    return norm


def compute_quote_offsets(clean_text: str, quote: str) -> tuple[int, int] | None:
    """Verify quote presence (exact, punctuation-stripped, normalized map, or high-similarity token fallback)."""
    if not quote or not quote.strip() or not clean_text:
        return None

    # 1. Exact substring match
    idx = clean_text.find(quote)
    if idx >= 0:
        return idx, idx + len(quote)

    # 2. Strip trailing punctuation and try exact match
    stripped = quote.strip(_TRAILING_PUNCT)
    if stripped and stripped != quote:
        idx = clean_text.find(stripped)
        if idx >= 0:
            return idx, idx + len(stripped)

    # 3. Normalized fuzzy match with position map back to original clean_text
    norm_text, start_map, end_map = _normalize_with_pos_map(clean_text)
    for candidate in (quote, stripped):
        if not candidate:
            continue
        norm_q = _normalize_plain(candidate)
        if not norm_q:
            continue
        n_idx = norm_text.find(norm_q)
        if n_idx >= 0:
            orig_start = start_map[n_idx]
            orig_end = end_map[n_idx + len(norm_q) - 1]
            return orig_start, orig_end

    # 4. High-similarity token fallback (>= 3 tokens, ratio >= 0.85)
    text_tokens = [
        (re.sub(r"^[^\w$₹€£]+|[^\w]+$", "", m.group(0)).lower(), m.start(), m.end())
        for m in re.finditer(r"\S+", clean_text)
    ]
    text_tokens = [t for t in text_tokens if t[0]]
    quote_tokens = [
        re.sub(r"^[^\w$₹€£]+|[^\w]+$", "", tok).lower()
        for tok in (stripped or quote).split()
    ]
    quote_tokens = [t for t in quote_tokens if t]

    if len(quote_tokens) >= 3 and len(text_tokens) >= len(quote_tokens):
        best_ratio = 0.0
        best_span: tuple[int, int] | None = None
        q_len = len(quote_tokens)
        for win_len in range(max(2, q_len - 1), min(len(text_tokens), q_len + 1) + 1):
            for i in range(0, len(text_tokens) - win_len + 1):
                win = text_tokens[i : i + win_len]
                win_words = [t[0] for t in win]
                ratio = difflib.SequenceMatcher(None, quote_tokens, win_words).ratio()
                if ratio > best_ratio:
                    best_ratio = ratio
                    best_span = (win[0][1], win[-1][2])
        if best_ratio >= 0.85 and best_span is not None:
            return best_span

    return None


def _normalize_number(token: str) -> str:
    """Normalize commas, scale suffixes (k, lakh, crore, m), and trailing .0."""
    raw = token.lower().strip()
    multiplier = 1.0
    for suffix, mult in (
        ("crore", 10_000_000.0),
        ("cr", 10_000_000.0),
        ("lakhs", 100_000.0),
        ("lakh", 100_000.0),
        ("m", 1_000_000.0),
        ("b", 1_000_000_000.0),
        ("k", 1_000.0),
    ):
        if raw.endswith(suffix):
            raw = raw[: -len(suffix)].strip()
            multiplier = mult
            break
    cleaned = raw.replace(",", "")
    try:
        val = float(cleaned) * multiplier
        if val.is_integer():
            return str(int(val))
        return f"{val:g}"
    except ValueError:
        if "." in cleaned:
            cleaned = cleaned.rstrip("0").rstrip(".")
        return cleaned


def _extract_normalized_numbers(text: str) -> list[str]:
    nums = [_normalize_number(m.group(0)) for m in _NUMBER_TOKEN_RX.finditer(text)]
    for word, digit in _WRITTEN_NUM_MAP.items():
        if re.search(rf"\b{word}\b", text, re.IGNORECASE):
            nums.append(digit)
    return nums


def _normalize_month(token: str) -> str:
    return token[:3].lower()


def check_numbers_and_dates_match(claim_text: str, quote: str) -> bool:
    """Verify every number, currency unit, and month/date in claim_text appears in quote."""
    claim_numbers = _extract_normalized_numbers(claim_text)
    quote_numbers = set(_extract_normalized_numbers(quote))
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


def check_content_word_coverage(claim_text: str, quote: str) -> bool:
    """Verify non-boilerplate content words in claim_text are grounded in quote."""
    if not claim_text or not quote:
        return False
    q_lower = quote.lower()
    content_words = [
        tok
        for tok in re.findall(r"[a-z]+", claim_text.lower())
        if len(tok) >= 4 and tok not in _CONTENT_BOILERPLATE and tok not in _WRITTEN_NUM_MAP
    ]
    if len(content_words) < 2:
        return True
    matched = sum(1 for w in content_words if w in q_lower or w[:4] in q_lower)
    return matched >= 1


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
    matched_quote = clean_text[start_offset:end_offset]

    if not check_numbers_and_dates_match(item.text, matched_quote):
        error_codes.append("NUMBER_MISMATCH")

    if item.label == "Confirmed" and not check_content_word_coverage(item.text, matched_quote):
        error_codes.append("CLAIM_NOT_SUPPORTED")

    vague_hits = find_vague_terms(matched_quote)
    rel_hits = find_relative_dates(matched_quote)
    has_hard_date = bool(HARD_DATE_RX.search(matched_quote))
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
