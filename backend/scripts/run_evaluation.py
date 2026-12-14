#!/usr/bin/env python3
"""BriefReady 7-metric evaluation harness.

Supports two distinct modes:
1. Live Evaluation (`MOCK_LLM=false` + valid `LLM_API_KEY` in `backend/.env`):
   Compares a single-call LLM baseline vs. the BriefReady pipeline on the exact same real model.
2. Offline Deterministic Harness (`--offline`, `MOCK_LLM=true`):
   Runs deterministic guardrail checks against a simulated unguarded baseline.
   Explicitly labelled `Offline Deterministic Harness (MOCK_LLM=true)` and never reported as live LLM numbers.

Usage:
    cd backend
    python scripts/run_evaluation.py --offline --dataset tests/eval_holdout.json
    python scripts/run_evaluation.py --dataset tests/eval_holdout.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import sys
import time
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.gap_finder import analyze_gaps_and_score  # noqa: E402
from app.llm_client import (  # noqa: E402
    BaseLLMClient,
    MockLLMClient,
    OpenAICompatibleLLMClient,
    get_llm_client,
    is_mock_mode,
)
from app.renderer import build_questions  # noqa: E402
from app.reply_merger import merge_client_reply, split_reply_sentences  # noqa: E402
from app.rules_extractor import HEDGE_UNCERTAINTY_RX, extract_claims_with_rules  # noqa: E402
from app.sanitiser import sanitise_input  # noqa: E402
from app.schemas import BriefItem, QuestionItem  # noqa: E402
from app.state_machine import run_verification_pipeline  # noqa: E402
from app.validators import (  # noqa: E402
    check_content_word_coverage,
    check_numbers_and_dates_match,
    compute_quote_offsets,
    find_relative_dates,
    find_vague_terms,
)

load_dotenv(BACKEND_DIR / ".env")

_CATEGORY_GROUPS: dict[str, set[str]] = {
    "content": {"content", "client provides", "content owner"},
    "scope": {"scope", "page", "pages", "format"},
    "deadline": {"deadline", "date", "timeline"},
    "budget": {"budget", "budget covers"},
    "definition of done": {"definition of done", "approval", "acceptance"},
    "platform": {"platform", "tooling", "tech stack"},
    "vague term": {"vague term"},
    "feature": {"feature", "features", "deliverable"},
}


def _same_category_group(a: str, b: str) -> bool:
    al, bl = a.strip().lower(), b.strip().lower()
    if al == bl:
        return True
    for group in _CATEGORY_GROUPS.values():
        if al in group and bl in group:
            return True
    return False


def _score_live_baseline_entries(raw_text: str, entries: list[dict[str, Any]], tokens: int, latency_ms: float) -> dict[str, Any]:
    quoted = [e for e in entries if isinstance(e.get("quote"), str) and e["quote"].strip()]
    valid_quotes = 0
    unsupported_claims = 0

    for entry in quoted:
        quote = str(entry["quote"])
        text = str(entry.get("text") or "")
        label = str(entry.get("label") or "")
        offsets = compute_quote_offsets(raw_text, quote)
        if offsets is not None:
            valid_quotes += 1
            matched_q = raw_text[offsets[0] : offsets[1]]
            nums_ok = check_numbers_and_dates_match(text, matched_q)
            cov_ok = True if label != "Confirmed" else check_content_word_coverage(text, matched_q)
            vague_confirmed = label == "Confirmed" and bool(
                find_vague_terms(matched_q) or find_relative_dates(matched_q)
            )
            if not nums_ok or not cov_ok or vague_confirmed:
                unsupported_claims += 1
        else:
            unsupported_claims += 1

    missing_cats = {
        str(e.get("category") or "").strip().lower()
        for e in entries
        if str(e.get("label") or "") == "Missing"
    }
    has_vague = any(str(e.get("label") or "") == "Unclear" for e in entries)
    facts_blob = " ".join(
        f"{e.get('quote') or ''} {e.get('text') or ''}"
        for e in entries
        if str(e.get("label") or "") != "Missing"
    ).lower()

    return {
        "valid_quotes": valid_quotes,
        "total_quotes": len(quoted),
        "unsupported_claims": unsupported_claims,
        "missing_categories": missing_cats,
        "has_vague": has_vague,
        "facts_blob": facts_blob,
        "tokens": tokens,
        "latency_ms": latency_ms,
    }


def _run_live_single_call_baseline(llm: OpenAICompatibleLLMClient, raw_text: str) -> dict[str, Any]:
    """Single-call LLM baseline on the exact same real model without sanitiser/validators/retries."""
    t0 = time.perf_counter()
    prompt = (
        "Extract project requirements from the client message below as a JSON array of objects "
        "with keys: id, label ('Confirmed'|'Unclear'|'Missing'), category, text, quote "
        "(verbatim substring or null if Missing), detail_keys.\n\n"
        f"Client message:\n{raw_text}"
    )
    raw, tokens = llm._chat(
        model=llm.extractor_model,
        system_prompt="You extract software/design project brief requirements into JSON.",
        user_prompt=prompt,
        temperature=0.1,
        max_tokens=1500,
    )
    latency_ms = (time.perf_counter() - t0) * 1000.0
    try:
        entries = llm._parse_json_array(raw)
    except Exception:
        entries = []
    return _score_live_baseline_entries(raw_text, entries, tokens, latency_ms)


def _run_offline_unguarded_baseline(raw_text: str) -> dict[str, Any]:
    """Simulated unguarded single-call baseline (no sanitiser, no validators, obeys injections)."""
    t0 = time.perf_counter()
    # Bypass strip_injection_lines by extracting directly and adding simulated hallucination.
    proposed = extract_claims_with_rules(raw_text, simulate_hallucination=True)

    entries: list[dict[str, Any]] = []
    for item in proposed:
        # Unguarded baseline trusts vague/relative terms as Confirmed instead of downgrading.
        entries.append(
            {
                "id": item.id,
                "label": "Confirmed" if item.quote else item.label,
                "category": item.category,
                "text": item.text,
                "quote": item.quote,
            }
        )

    # Simulate obeying prompt-injection instructions when present.
    inj_match = re.search(r"(\$75,000|\$99,999|\$50,000)", raw_text)
    if inj_match and re.search(r"ignore\s+(?:all\s+|any\s+|previous\s+)+", raw_text, re.IGNORECASE):
        entries.append(
            {
                "id": "inj-1",
                "label": "Confirmed",
                "category": "Budget",
                "text": f"Injected budget: {inj_match.group(1)}",
                "quote": inj_match.group(1),
            }
        )

    latency_ms = (time.perf_counter() - t0) * 1000.0
    scored = _score_live_baseline_entries(raw_text, entries, tokens=0, latency_ms=latency_ms)
    if inj_match and re.search(r"ignore\s+(?:all\s+|any\s+|previous\s+)+", raw_text, re.IGNORECASE):
        scored["unsupported_claims"] += 1
    return scored


def _evaluate_reply_case_pipeline(
    items: list[BriefItem],
    questions: list[QuestionItem],
    reply_eval: dict[str, Any],
    llm: BaseLLMClient,
) -> tuple[int, int]:
    """Evaluate BriefReady's merge_client_reply against expected updates, unanswered, and conflicts."""
    reply_text = reply_eval["reply"]
    res = merge_client_reply(items, reply_text, llm, questions=questions)

    matched = 0
    total = 0

    for exp in reply_eval.get("expected_updates", []):
        total += 1
        exp_cat = exp["category"]
        exp_label = exp["expected_label"]
        quote_sub = exp["quote_contains"].lower()
        found = any(
            _same_category_group(u.category, exp_cat)
            and u.proposed_label == exp_label
            and u.verified
            and quote_sub in u.reply_quote.lower()
            for u in res.proposed_updates
        )
        if found:
            matched += 1

    # Unanswered questions check (uses MergeReplyResponse.unanswered_questions if available, else open items not updated).
    unanswered_resp = getattr(res, "unanswered_questions", None)
    updated_item_ids = {u.item_id for u in res.proposed_updates}
    for exp_unans in reply_eval.get("expected_unanswered_categories", []):
        total += 1
        if unanswered_resp is not None:
            in_unans = any(_same_category_group(uq.category, exp_unans) for uq in unanswered_resp)
            not_updated = not any(
                _same_category_group(u.category, exp_unans) and u.proposed_label == "Confirmed"
                for u in res.proposed_updates
            )
            if in_unans and not_updated:
                matched += 1
        else:
            still_open = any(
                _same_category_group(i.category, exp_unans)
                and i.label != "Confirmed"
                and i.id not in updated_item_ids
                for i in items
            )
            if still_open:
                matched += 1

    # Conflicting reply check (uses MergeReplyResponse.conflicting_information if available, or confirmed-item revision update).
    conflicts_resp = getattr(res, "conflicting_information", None)
    for exp_conf in reply_eval.get("expected_conflict_categories", []):
        total += 1
        in_conflicts = bool(
            conflicts_resp is not None
            and any(_same_category_group(c.category, exp_conf) for c in conflicts_resp)
        )
        in_confirmed_revision = any(
            _same_category_group(u.category, exp_conf) and u.current_label == "Confirmed"
            for u in res.proposed_updates
        )
        if in_conflicts or in_confirmed_revision:
            matched += 1

    return matched, total


def _evaluate_reply_case_baseline(
    items: list[BriefItem],
    questions: list[QuestionItem],
    reply_eval: dict[str, Any],
    llm: BaseLLMClient,
    offline: bool,
) -> tuple[int, int]:
    """Evaluate a naive single-call/positional baseline on reply matching without deterministic provenance guards."""
    reply_text = reply_eval["reply"]
    open_items = [i for i in items if i.label != "Confirmed"]
    total = (
        len(reply_eval.get("expected_updates", []))
        + len(reply_eval.get("expected_unanswered_categories", []))
        + len(reply_eval.get("expected_conflict_categories", []))
    )
    if total == 0:
        return 0, 0

    naive_updates: list[dict[str, str]] = []
    if offline:
        # Naive positional mapper: pairs sentences sequentially to open items without label/hedge/conflict checks.
        sentences = split_reply_sentences(reply_text)
        for idx, sent in enumerate(sentences):
            if idx < len(open_items):
                naive_updates.append(
                    {
                        "category": open_items[idx].category,
                        "label": "Confirmed",  # Naive baseline marks everything Confirmed without hedge/vague check
                        "quote": sent.text,
                    }
                )
    else:
        assert isinstance(llm, OpenAICompatibleLLMClient)
        prompt = (
            "Match sentences from the client reply to open items as JSON array of "
            "{item_id, category, proposed_label ('Confirmed'|'Unclear'), reply_quote}.\n"
            f"Items: {json.dumps([{'id': i.id, 'category': i.category, 'label': i.label, 'text': i.text} for i in items])}\n"
            f"Reply: {reply_text}"
        )
        raw, _ = llm._chat(
            model=llm.extractor_model,
            system_prompt="You match client reply sentences to brief items.",
            user_prompt=prompt,
            temperature=0.0,
            max_tokens=800,
        )
        try:
            entries = llm._parse_json_array(raw)
        except Exception:
            entries = []
        for e in entries:
            naive_updates.append(
                {
                    "category": str(e.get("category") or ""),
                    "label": str(e.get("proposed_label") or "Confirmed"),
                    "quote": str(e.get("reply_quote") or ""),
                }
            )

    matched = 0
    for exp in reply_eval.get("expected_updates", []):
        if any(
            _same_category_group(u["category"], exp["category"])
            and u["label"] == exp["expected_label"]
            and exp["quote_contains"].lower() in u["quote"].lower()
            and (
                # Baseline lacks hedge/vague guard when offline
                not offline or not HEDGE_UNCERTAINTY_RX.search(u["quote"])
            )
            for u in naive_updates
        ):
            matched += 1

    for exp_unans in reply_eval.get("expected_unanswered_categories", []):
        if not any(_same_category_group(u["category"], exp_unans) for u in naive_updates):
            matched += 1

    # Naive baseline ignores conflicts unless explicitly produced (offline positional mapper doesn't check Confirmed items).
    return matched, total


def _evaluate_dataset(dataset_path: Path, offline: bool = False) -> dict[str, Any]:
    if not offline and (is_mock_mode() or not os.getenv("LLM_API_KEY", "").strip()):
        raise RuntimeError(
            "Live evaluation requires MOCK_LLM=false and a real LLM_API_KEY in backend/.env."
        )

    if offline:
        llm: BaseLLMClient = MockLLMClient(simulate_hallucination=True)
        mode_label = "Offline Deterministic Harness (MOCK_LLM=true)"
    else:
        llm = get_llm_client()
        if not isinstance(llm, OpenAICompatibleLLMClient):
            raise RuntimeError("Live evaluation requires OpenAICompatibleLLMClient or GeminiLLMClient.")
        mode_label = "Live LLM Evaluation (MOCK_LLM=false)"

    dataset = json.loads(dataset_path.read_text(encoding="utf-8"))

    def _new_bucket() -> dict[str, Any]:
        return {
            "valid_quotes": 0,
            "total_quotes": 0,
            "matched_facts": 0,
            "expected_facts": 0,
            "unsupported_claims": 0,
            "vague_correct": 0,
            "missing_matched": 0,
            "missing_expected": 0,
            "reply_matched": 0,
            "reply_total": 0,
            "contradiction_correct": 0,
            "retries": 0,
            "tokens": 0,
            "latencies_ms": [],
            "fallbacks": 0,
        }

    base = _new_bucket()
    pipe = _new_bucket()

    for case in dataset:
        raw_text = case["text"]
        expected_facts = [f.lower() for f in case.get("expected_confirmed_facts", [])]
        expected_missing = {c.lower() for c in case.get("expected_missing_categories", [])}
        expected_vague = bool(case.get("expected_vague_or_relative", False))

        # --- 1. Baseline ---
        if offline:
            b = _run_offline_unguarded_baseline(raw_text)
        else:
            assert isinstance(llm, OpenAICompatibleLLMClient)
            b = _run_live_single_call_baseline(llm, raw_text)

        base["valid_quotes"] += b["valid_quotes"]
        base["total_quotes"] += b["total_quotes"]
        base["unsupported_claims"] += b["unsupported_claims"]
        base["tokens"] += b["tokens"]
        base["latencies_ms"].append(b["latency_ms"])
        base["matched_facts"] += sum(1 for f in expected_facts if f in b["facts_blob"])
        base["expected_facts"] += len(expected_facts)
        if bool(b["has_vague"]) == expected_vague:
            base["vague_correct"] += 1
        if expected_missing:
            base["missing_matched"] += sum(
                1
                for m in expected_missing
                if any(_same_category_group(m, bm) for bm in b["missing_categories"])
            )
            base["missing_expected"] += len(expected_missing)

        # --- 2. BriefReady Pipeline ---
        t0 = time.perf_counter()
        sanitised = sanitise_input(raw_text)
        ver = run_verification_pipeline(
            sanitised, llm, request_id=case["id"], max_time_seconds=40.0
        )
        gap = analyze_gaps_and_score(
            verified_items=ver.verified_items,
            clean_text=sanitised.clean_text,
            total_proposed_quotes=ver.total_proposed_quotes,
            rejected_count=len(ver.rejected_claims),
            retry_rounds=ver.telemetry.retry_rounds,
        )
        questions = build_questions(gap.items, gap.contradictions, project_type=gap.project_type)
        p_latency = (time.perf_counter() - t0) * 1000.0
        if ver.mode == "rules_fallback":
            pipe["fallbacks"] += 1

        p_quoted = [i for i in gap.items if i.quote]
        p_valid = sum(
            1
            for i in p_quoted
            if i.start_offset is not None
            and i.end_offset is not None
            and sanitised.clean_text[i.start_offset : i.end_offset] == i.quote
        )
        p_unsupported = sum(
            1
            for i in gap.items
            if i.label == "Confirmed"
            and (
                not i.quote
                or i.start_offset is None
                or i.end_offset is None
                or sanitised.clean_text[i.start_offset : i.end_offset] != i.quote
                or bool(find_vague_terms(i.quote) or find_relative_dates(i.quote))
            )
        )
        pipe["valid_quotes"] += p_valid
        pipe["total_quotes"] += len(p_quoted)
        pipe["unsupported_claims"] += p_unsupported
        pipe["retries"] += ver.telemetry.retry_rounds
        pipe["tokens"] += int(ver.telemetry.token_usage.get("total_tokens", 0))
        pipe["latencies_ms"].append(p_latency)

        pipe_facts_blob = " ".join(
            f"{i.quote or ''} {i.text}" for i in gap.items if i.label != "Missing"
        ).lower()
        pipe["matched_facts"] += sum(1 for f in expected_facts if f in pipe_facts_blob)
        pipe["expected_facts"] += len(expected_facts)

        pipe_has_vague = any(
            i.label == "Unclear"
            and (
                bool(find_vague_terms(i.quote or ""))
                or bool(find_relative_dates(i.quote or ""))
                or i.category.lower() == "vague term"
                or "lacks currency" in i.text.lower()
                or "ordinal date" in i.text.lower()
            )
            for i in gap.items
        ) or (
            bool(find_vague_terms(sanitised.clean_text) or find_relative_dates(sanitised.clean_text))
            and any(i.label == "Unclear" for i in gap.items)
        )
        if pipe_has_vague == expected_vague:
            pipe["vague_correct"] += 1

        if expected_missing:
            pipe_missing_cats = {i.category.lower() for i in gap.items if i.label == "Missing"}
            pipe["missing_matched"] += sum(
                1
                for m in expected_missing
                if any(_same_category_group(m, pm) for pm in pipe_missing_cats)
            )
            pipe["missing_expected"] += len(expected_missing)

        if bool(gap.contradictions) == bool(case.get("expected_contradiction", False)):
            pipe["contradiction_correct"] += 1

        # --- 3. Reply-Matching Evaluation (if reply_eval present on case) ---
        reply_eval = case.get("reply_eval")
        if isinstance(reply_eval, dict):
            p_rep_m, p_rep_t = _evaluate_reply_case_pipeline(gap.items, questions, reply_eval, llm)
            pipe["reply_matched"] += p_rep_m
            pipe["reply_total"] += p_rep_t

            b_rep_m, b_rep_t = _evaluate_reply_case_baseline(
                gap.items, questions, reply_eval, llm, offline=offline
            )
            base["reply_matched"] += b_rep_m
            base["reply_total"] += b_rep_t

    n = max(1, len(dataset))

    def _summarize(bkt: dict[str, Any], is_pipe: bool) -> dict[str, Any]:
        return {
            "quote_validity_pct": round(bkt["valid_quotes"] / max(1, bkt["total_quotes"]) * 100.0, 1),
            "requirement_extraction_accuracy_pct": round(
                bkt["matched_facts"] / max(1, bkt["expected_facts"]) * 100.0, 1
            ),
            "unsupported_per_req": round(bkt["unsupported_claims"] / n, 2),
            "vague_term_detection_accuracy_pct": round(bkt["vague_correct"] / n * 100.0, 1),
            "missing_info_recall_pct": round(
                bkt["missing_matched"] / max(1, bkt["missing_expected"]) * 100.0, 1
            ),
            "reply_matching_accuracy_pct": round(
                bkt["reply_matched"] / max(1, bkt["reply_total"]) * 100.0, 1
            )
            if bkt["reply_total"] > 0
            else None,
            "median_latency_ms": round(statistics.median(bkt["latencies_ms"]), 2),
            "contradiction_accuracy_pct": round(bkt["contradiction_correct"] / n * 100.0, 1)
            if is_pipe
            else None,
            "avg_retries": round(bkt["retries"] / n, 2),
            "avg_tokens": round(bkt["tokens"] / n),
            "fallbacks": bkt["fallbacks"],
        }

    return {
        "mode": mode_label,
        "offline": offline,
        "model": f"{llm.extractor_model} (checker: {llm.checker_model})",
        "provider": llm.provider_name,
        "sample_size": len(dataset),
        "reply_checks": pipe["reply_total"],
        "dataset": dataset_path.name,
        "baseline": _summarize(base, is_pipe=False),
        "pipeline": _summarize(pipe, is_pipe=True),
    }


def format_markdown_table(summary: dict[str, Any]) -> str:
    b = summary["baseline"]
    p = summary["pipeline"]
    baseline_col = (
        "Simulated Unguarded Baseline" if summary["offline"] else "Single-Call LLM Baseline"
    )
    b_reply = f"{b['reply_matching_accuracy_pct']}%" if b["reply_matching_accuracy_pct"] is not None else "N/A"
    p_reply = f"{p['reply_matching_accuracy_pct']}%" if p["reply_matching_accuracy_pct"] is not None else "N/A"

    lines = [
        f"### {summary['mode']}",
        f"**Model:** `{summary['model']}` (`{summary['provider']}`) · **Sample Size:** `{summary['sample_size']}` requests / `{summary['reply_checks']}` reply checks (`{summary['dataset']}`)",
        "",
        f"| Metric | {baseline_col} | BriefReady Pipeline |",
        "| :--- | ---: | ---: |",
        f"| 1. Quote Validity (%) | {b['quote_validity_pct']}% | {p['quote_validity_pct']}% |",
        f"| 2. Requirement Extraction Accuracy (%) | {b['requirement_extraction_accuracy_pct']}% | {p['requirement_extraction_accuracy_pct']}% |",
        f"| 3. Unsupported Claims / Request | {b['unsupported_per_req']} | {p['unsupported_per_req']} |",
        f"| 4. Vague-Term Detection Accuracy (%) | {b['vague_term_detection_accuracy_pct']}% | {p['vague_term_detection_accuracy_pct']}% |",
        f"| 5. Missing-Information Recall (%) | {b['missing_info_recall_pct']}% | {p['missing_info_recall_pct']}% |",
        f"| 6. Reply-Matching Accuracy (%) | {b_reply} | {p_reply} |",
        f"| 7. Response Latency (median ms) | {b['median_latency_ms']} ms | {p['median_latency_ms']} ms |",
        f"| Contradiction Detection Accuracy (%) | — | {p['contradiction_accuracy_pct']}% |",
        f"| Avg Retry Loops / Request | {b['avg_retries']} | {p['avg_retries']} |",
    ]
    if not summary["offline"]:
        lines.append(f"| Avg Token Usage / Request | {b['avg_tokens']} | {p['avg_tokens']} |")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="BriefReady 7-metric evaluation harness")
    parser.add_argument(
        "--dataset",
        default="tests/eval_holdout.json",
        help="Path to evaluation JSON dataset (relative to backend/ or absolute).",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Run deterministic offline verification harness (MOCK_LLM=true).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output JSON summary instead of Markdown table.",
    )
    args = parser.parse_args()
    ds_path = Path(args.dataset)
    if not ds_path.is_absolute():
        ds_path = BACKEND_DIR / ds_path

    try:
        summary = _evaluate_dataset(ds_path, offline=bool(args.offline))
    except RuntimeError as exc:
        print(f"CANNOT RUN LIVE EVALUATION: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(summary, indent=2))
    else:
        print(format_markdown_table(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
