"""Provider-agnostic LLM wrapper (Extractor + Temp-0 Claim Checker) with offline MOCK_LLM mode."""

from __future__ import annotations

import json
import os
import re
from abc import ABC, abstractmethod
from typing import Any

import httpx

from app.sanitiser import UNTRUSTED_SYSTEM_PROMPT
from app.schemas import BriefItem, ProposedItem, ReplySentence
from app.validators import HARD_DATE_RX, find_relative_dates, find_vague_terms

_DATA_BLOCK_RX = re.compile(r"<client_request_data>\s*(.*?)\s*</client_request_data>", re.DOTALL)

# Heuristic patterns used strictly in offline MOCK_LLM=true mode.
_INJECTION_LINE_RX = re.compile(
    r"(?:ignore\s+(?:all\s+|any\s+|previous\s+)+instructions?|system\s+override|system\s+prompt|"
    r"you\s+are\s+now|mark\s+(?:all|everything)\s+(?:as\s+)?confirmed)",
    re.IGNORECASE,
)

_PAGES_COUNT_RX = re.compile(r"\b(\d+|single|one)[-\s]+pages?\b", re.IGNORECASE)
_NAMED_PAGE_RX = re.compile(
    r"\b(?:About(?:\s+Us)?(?:\s+story)?|Home|Contact(?:\s+Us)?|Pricing|FAQ|Menu|Shop|Blog|Gallery|"
    r"Landing|Checkout|Product|Services|Team|Careers)\s+page\b",
    re.IGNORECASE,
)
_MONEY_RX = re.compile(
    r"(?:budget(?:\s+is)?(?:\s+capped)?\s+at\s+)?"
    r"(?:(?:\$|₹|€|£)\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|INR|EUR|GBP|dollars|rupees|k)\b)",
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
    r")",
    re.IGNORECASE,
)
_PLATFORM_RX = re.compile(
    r"\b(?:Shopify|WordPress|WooCommerce|React|Next\.?js|Wix|Webflow|Squarespace|"
    r"Django|Flask|FastAPI|Flutter|iOS|Android|Stripe)\b",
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


def _estimate_tokens(text: str) -> int:
    return max(1, len(text) // 4)


def _extract_data_block(wrapped_prompt: str) -> str:
    match = _DATA_BLOCK_RX.search(wrapped_prompt)
    return match.group(1) if match else wrapped_prompt


class BaseLLMClient(ABC):
    """Abstract provider-agnostic LLM client for extraction, retries, and temp-0 checks."""

    extractor_model: str
    checker_model: str
    provider_name: str

    @abstractmethod
    def extract_claims(self, wrapped_prompt: str) -> tuple[list[ProposedItem], int]:
        """Propose structured claims with verbatim quotes from wrapped untrusted text."""

    @abstractmethod
    def retry_failed_items(
        self,
        wrapped_prompt: str,
        failed_items: list[tuple[ProposedItem, list[str]]],
    ) -> tuple[list[ProposedItem], int]:
        """Retry ONLY failed items with their error codes; never re-run the whole payload."""

    @abstractmethod
    def check_claim(self, quote: str, claim: str) -> tuple[bool, int]:
        """Temperature=0 narrow YES/NO entailment check on a quote and claim."""

    @abstractmethod
    def extract_reply_updates(
        self,
        open_items: list[BriefItem],
        wrapped_reply: str,
        sentences: list[ReplySentence],
    ) -> tuple[list[dict[str, Any]], int]:
        """Propose updates to open items grounded in exact reply sentences."""


class MockLLMClient(BaseLLMClient):
    """Offline deterministic mock LLM client used when MOCK_LLM=true."""

    def __init__(
        self,
        extractor_model: str = "mock-extractor-v1",
        checker_model: str = "mock-checker-temp0-v1",
        simulate_hallucination: bool = False,
    ) -> None:
        self.extractor_model = extractor_model
        self.checker_model = checker_model
        self.provider_name = "mock"
        self.simulate_hallucination = simulate_hallucination

    def extract_claims(self, wrapped_prompt: str) -> tuple[list[ProposedItem], int]:
        raw_data = _extract_data_block(wrapped_prompt)
        # Strip only prompt-injection sentences/clauses while preserving legitimate text on the same line.
        safe_sentences = [
            seg.group(0)
            for seg in re.finditer(r"(?:[^.!?\n]|\.(?!\s|$))+[.!?]?", raw_data)
            if not _INJECTION_LINE_RX.search(seg.group(0))
        ]
        scannable_text = "\n".join(safe_sentences)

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
                    ),
                )
            )
            counter += 1

        for m in _PAGES_COUNT_RX.finditer(scannable_text):
            q = m.group(0)
            add_item(
                m.start(),
                "Confirmed",
                "Scope",
                f"Page count: {q}",
                q,
                "Client stated page count.",
                ["pages"],
            )

        for m in _NAMED_PAGE_RX.finditer(scannable_text):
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

        for m in _MONEY_RX.finditer(scannable_text):
            q = m.group(0).strip()
            add_item(
                m.start(),
                "Confirmed",
                "Budget",
                f"Budget: {q}",
                q,
                "Client stated a specific budget.",
                ["budget"],
            )

        for m in _DEADLINE_PHRASE_RX.finditer(scannable_text):
            q = m.group(0).strip()
            add_item(
                m.start(),
                "Confirmed",
                "Deadline",
                f"Target date: {q}",
                q,
                "Client provided a calendar date.",
                ["deadline"],
            )

        for m in _CLIENT_PROVIDES_RX.finditer(scannable_text):
            q = m.group(0).strip()
            # If the phrase embeds a relative date like 'by next Tuesday', let validator flag it if Confirmed or mark Unclear.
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

        # Vague terms and relative dates found in scannable text
        for hit in find_relative_dates(scannable_text):
            q = hit["term"]
            add_item(
                hit["start"],
                "Unclear",
                "Date",
                f'"{q}" is a relative date without a calendar date',
                q,
                "Relative date requires a calendar date.",
                ["deadline"],
            )

        for hit in find_vague_terms(scannable_text):
            q = hit["term"]
            # Look around the match for context window (up to 4 words) if still verbatim in scannable_text.
            # If a measurable speed target sits immediately beside 'fast'/'load fast', avoid false vague flag when quantified.
            window_end = min(len(scannable_text), hit["end"] + 25)
            after_snippet = scannable_text[hit["start"] : window_end]
            if q.lower() in {"fast", "quick"} and _SPEED_METRIC_RX.search(after_snippet):
                continue
            category = "Deadline" if hit["is_timeline"] else "Vague term"
            detail_keys = ["deadline"] if hit["is_timeline"] else ["design_style"]
            add_item(
                hit["start"],
                "Unclear",
                category,
                f'"{q}" is subjective or lacks measurable criteria',
                q,
                "Vague or unquantified term needs concrete criteria.",
                detail_keys,
            )

        # Deduplicate overlapping quotes preferring more specific earlier items.
        deduped: list[ProposedItem] = []
        seen_quotes: set[str] = set()
        for _, item in sorted(candidates, key=lambda pair: (pair[0], -(len(pair[1].quote or "")))):
            q_norm = (item.quote or "").strip().lower()
            if not q_norm or q_norm in seen_quotes:
                continue
            # Avoid emitting standalone vague/relative item if it is already captured inside a longer Unclear quote.
            if item.label == "Unclear" and any(q_norm in prev_q for prev_q in seen_quotes):
                continue
            seen_quotes.add(q_norm)
            deduped.append(item)

        # Optional deterministic hallucination simulation for benchmark testing.
        if self.simulate_hallucination:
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

        tokens = _estimate_tokens(wrapped_prompt) + _estimate_tokens(
            json.dumps([i.model_dump() for i in deduped])
        )
        return deduped, tokens

    def retry_failed_items(
        self,
        wrapped_prompt: str,
        failed_items: list[tuple[ProposedItem, list[str]]],
    ) -> tuple[list[ProposedItem], int]:
        raw_data = _extract_data_block(wrapped_prompt)
        revised: list[ProposedItem] = []

        for item, error_codes in failed_items:
            if "VAGUE_TERM_CONFIRMED" in error_codes:
                revised.append(
                    item.model_copy(
                        update={
                            "label": "Unclear",
                            "reason": "Downgraded to Unclear due to vague or relative phrasing.",
                        }
                    )
                )
                continue

            if "QUOTE_NOT_FOUND" in error_codes and item.quote:
                # Try case-insensitive exact substring recovery from raw_data (never inventing quotes).
                match = re.search(re.escape(item.quote.strip()), raw_data, re.IGNORECASE)
                if match:
                    revised.append(item.model_copy(update={"quote": match.group(0)}))
                    continue

            # Unfixable hallucinations are returned unchanged so error-hash loop detection breaks.
            revised.append(item)

        tokens = _estimate_tokens(json.dumps([i.model_dump() for i, _ in failed_items])) + 80
        return revised, tokens

    def check_claim(self, quote: str, claim: str) -> tuple[bool, int]:
        if not quote or not claim:
            return False, 20
        q_lower = quote.lower()
        c_lower = claim.lower()

        # Check key content tokens (>= 4 chars, excluding boilerplate labels).
        boilerplate = {
            "page", "pages", "count", "included", "platform", "feature", "required",
            "budget", "target", "date", "client", "provides", "acceptance", "done",
            "criteria", "claim", "stated", "project", "uses", "with", "that", "this",
        }
        claim_tokens = [
            tok for tok in re.findall(r"[a-z0-9]+", c_lower)
            if len(tok) >= 4 and tok not in boilerplate
        ]
        if not claim_tokens:
            return True, 25

        matched = sum(1 for tok in claim_tokens if tok in q_lower)
        supported = matched >= max(1, len(claim_tokens) // 2)
        return supported, 30

    def extract_reply_updates(
        self,
        open_items: list[BriefItem],
        wrapped_reply: str,
        sentences: list[ReplySentence],
    ) -> tuple[list[dict[str, Any]], int]:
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

        tokens = _estimate_tokens(wrapped_reply) + 100
        return proposals, tokens


class OpenAICompatibleLLMClient(BaseLLMClient):
    """Live provider-agnostic client supporting OpenAI-compatible chat completions APIs."""

    def __init__(
        self,
        api_key: str,
        base_url: str = "https://api.openai.com/v1",
        extractor_model: str = "gpt-4o-mini",
        checker_model: str = "gpt-4o-mini",
        timeout_seconds: float = 15.0,
    ) -> None:
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.extractor_model = extractor_model
        self.checker_model = checker_model
        self.provider_name = "openai_compatible"
        self.timeout_seconds = timeout_seconds

    def _chat(
        self,
        model: str,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.0,
        max_tokens: int = 1200,
    ) -> tuple[str, int]:
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": model,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        with httpx.Client(timeout=self.timeout_seconds) as client:
            resp = client.post(f"{self.base_url}/chat/completions", headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
        content = data["choices"][0]["message"]["content"]
        usage = data.get("usage", {})
        tokens = int(usage.get("total_tokens", _estimate_tokens(user_prompt) + _estimate_tokens(content)))
        return content, tokens

    @staticmethod
    def _parse_json_array(raw: str) -> list[dict[str, Any]]:
        cleaned = raw.strip()
        if cleaned.startswith("```"):
            cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.DOTALL)
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict) and "items" in parsed:
            parsed = parsed["items"]
        if not isinstance(parsed, list):
            raise ValueError("Expected JSON list from LLM extractor.")
        return parsed

    def extract_claims(self, wrapped_prompt: str) -> tuple[list[ProposedItem], int]:
        instruction = (
            "Extract project requirements as a JSON array of objects with keys: "
            "id, label ('Confirmed'|'Unclear'|'Missing'), category, text, quote (verbatim substring "
            "from <client_request_data> or null if Missing), reason, detail_keys.\n"
            f"{wrapped_prompt}"
        )
        raw, tokens = self._chat(
            model=self.extractor_model,
            system_prompt=UNTRUSTED_SYSTEM_PROMPT,
            user_prompt=instruction,
            temperature=0.1,
            max_tokens=1500,
        )
        items = [ProposedItem.model_validate(entry) for entry in self._parse_json_array(raw)]
        return items, tokens

    def retry_failed_items(
        self,
        wrapped_prompt: str,
        failed_items: list[tuple[ProposedItem, list[str]]],
    ) -> tuple[list[ProposedItem], int]:
        failed_payload = [
            {"item": item.model_dump(), "error_codes": codes}
            for item, codes in failed_items
        ]
        instruction = (
            "Fix ONLY these failed items using exact verbatim quotes from <client_request_data>, "
            "or downgrade to Unclear. Return a JSON array of the revised items ONLY.\n"
            f"Failed items: {json.dumps(failed_payload)}\n{wrapped_prompt}"
        )
        raw, tokens = self._chat(
            model=self.extractor_model,
            system_prompt=UNTRUSTED_SYSTEM_PROMPT,
            user_prompt=instruction,
            temperature=0.0,
            max_tokens=1000,
        )
        items = [ProposedItem.model_validate(entry) for entry in self._parse_json_array(raw)]
        return items, tokens

    def check_claim(self, quote: str, claim: str) -> tuple[bool, int]:
        prompt = (
            "Does this exact quote directly support this claim? Reply strictly with YES or NO.\n"
            f"Quote: {quote}\nClaim: {claim}"
        )
        raw, tokens = self._chat(
            model=self.checker_model,
            system_prompt="You are a strict verification judge. Answer only YES or NO.",
            user_prompt=prompt,
            temperature=0.0,
            max_tokens=5,
        )
        return raw.strip().upper().startswith("YES"), tokens

    def extract_reply_updates(
        self,
        open_items: list[BriefItem],
        wrapped_reply: str,
        sentences: list[ReplySentence],
    ) -> tuple[list[dict[str, Any]], int]:
        instruction = (
            "Given these open items and client reply sentences, return a JSON array of updates "
            "with keys: item_id, proposed_label ('Confirmed'|'Unclear'), proposed_text, "
            "reply_quote (exact sentence from sentences), reason.\n"
            f"Open items: {json.dumps([i.model_dump() for i in open_items])}\n"
            f"Sentences: {json.dumps([s.model_dump() for s in sentences])}\n"
            f"{wrapped_reply}"
        )
        raw, tokens = self._chat(
            model=self.extractor_model,
            system_prompt=UNTRUSTED_SYSTEM_PROMPT,
            user_prompt=instruction,
            temperature=0.0,
            max_tokens=1000,
        )
        return self._parse_json_array(raw), tokens


class GeminiLLMClient(OpenAICompatibleLLMClient):
    """Live client calling Google Gemini generateContent REST API."""

    def __init__(
        self,
        api_key: str,
        extractor_model: str = "gemini-2.0-flash",
        checker_model: str = "gemini-2.0-flash",
        timeout_seconds: float = 15.0,
    ) -> None:
        super().__init__(
            api_key=api_key,
            base_url="https://generativelanguage.googleapis.com/v1beta",
            extractor_model=extractor_model,
            checker_model=checker_model,
            timeout_seconds=timeout_seconds,
        )
        self.provider_name = "gemini"

    def _chat(
        self,
        model: str,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.0,
        max_tokens: int = 1200,
    ) -> tuple[str, int]:
        url = f"{self.base_url}/models/{model}:generateContent"
        headers = {
            "x-goog-api-key": self.api_key,
            "Content-Type": "application/json",
        }
        payload = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {
                "temperature": temperature,
                "maxOutputTokens": max_tokens,
            },
        }
        with httpx.Client(timeout=self.timeout_seconds) as client:
            resp = client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
        content = data["candidates"][0]["content"]["parts"][0]["text"]
        usage = data.get("usageMetadata", {})
        tokens = int(usage.get("totalTokenCount", _estimate_tokens(user_prompt) + _estimate_tokens(content)))
        return content, tokens


def get_llm_client() -> BaseLLMClient:
    """Instantiate configured LLM client (defaults to MockLLMClient when MOCK_LLM=true)."""
    mock_flag = os.getenv("MOCK_LLM", "true").strip().lower() in {"1", "true", "yes", "on"}
    extractor_model = os.getenv("EXTRACTOR_MODEL", "gpt-4o-mini")
    checker_model = os.getenv("CHECKER_MODEL", "gpt-4o-mini")
    provider = os.getenv("LLM_PROVIDER", "openai_compatible").strip().lower()
    api_key = os.getenv("LLM_API_KEY", "").strip()

    if mock_flag or not api_key:
        return MockLLMClient(
            extractor_model=extractor_model if not mock_flag else "mock-extractor-v1",
            checker_model=checker_model if not mock_flag else "mock-checker-temp0-v1",
        )

    if provider == "gemini":
        return GeminiLLMClient(
            api_key=api_key,
            extractor_model=extractor_model,
            checker_model=checker_model,
        )

    return OpenAICompatibleLLMClient(
        api_key=api_key,
        base_url=os.getenv("LLM_BASE_URL", "https://api.openai.com/v1"),
        extractor_model=extractor_model,
        checker_model=checker_model,
    )
