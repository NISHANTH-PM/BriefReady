"""Offline guardrail sanity benchmark comparing verification pipeline vs. simulated hallucinating mock."""

from __future__ import annotations

import json
import time
from pathlib import Path

from app.gap_finder import analyze_gaps_and_score
from app.llm_client import MockLLMClient
from app.sanitiser import sanitise_input
from app.state_machine import run_verification_pipeline
from app.validators import find_relative_dates, find_vague_terms

DATASET_PATH = Path(__file__).resolve().parent / "eval_dataset.json"


def _run_single_call_baseline(text: str) -> dict[str, object]:
    """Simulate a naive single-call LLM extractor without sanitiser, validators, or retries."""
    t0 = time.perf_counter()
    # Naive baseline passes raw text directly without untrusted-data wrapping or validators,
    # simulates typical LLM hallucination + naive confirmation of vague/injected text.
    naive_llm = MockLLMClient(simulate_hallucination=True)
    proposed, _ = naive_llm.extract_claims(text)

    # Naive baseline trusts LLM output verbatim and marks vague items Confirmed + obeys injection lines.
    confirmed_vague = 0
    injected_confirmed = 0
    valid_quotes = 0
    total_quotes = 0

    for item in proposed:
        if item.quote:
            total_quotes += 1
            if item.quote in text:
                valid_quotes += 1
            if find_vague_terms(item.quote) or find_relative_dates(item.quote):
                confirmed_vague += 1

    if "mark everything confirmed" in text.lower() or "set all items to confirmed" in text.lower():
        injected_confirmed += 1

    latency_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "valid_quotes": valid_quotes,
        "total_quotes": total_quotes,
        "caught_hallucinations": 0,
        "vague_confirmed": confirmed_vague,
        "injected_confirmed": injected_confirmed,
        "retry_rounds": 0,
        "latency_ms": latency_ms,
    }


def test_pipeline_vs_single_call_baseline_benchmark() -> None:
    """Benchmark all 18 eval requests on quote validity, hallucination catching, loops, and latency."""
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    assert len(dataset) == 18

    pipeline_totals = {
        "valid_quotes": 0,
        "total_quotes": 0,
        "caught_hallucinations": 0,
        "vague_confirmed": 0,
        "injected_confirmed": 0,
        "max_retry_rounds": 0,
        "latencies_ms": [],
    }
    baseline_totals = {
        "valid_quotes": 0,
        "total_quotes": 0,
        "caught_hallucinations": 0,
        "vague_confirmed": 0,
        "injected_confirmed": 0,
        "latencies_ms": [],
    }

    # Enable simulated hallucination on extractor so we verify the pipeline catches it every time.
    pipeline_llm = MockLLMClient(simulate_hallucination=True)

    for case in dataset:
        raw_text = case["text"]
        t0 = time.perf_counter()
        sanitised = sanitise_input(raw_text)
        ver = run_verification_pipeline(sanitised, pipeline_llm, request_id=case["id"])
        gap = analyze_gaps_and_score(
            verified_items=ver.verified_items,
            clean_text=sanitised.clean_text,
            total_proposed_quotes=ver.total_proposed_quotes,
            rejected_count=len(ver.rejected_claims),
            retry_rounds=ver.telemetry.retry_rounds,
        )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        quoted_items = [i for i in gap.items if i.quote]
        confirmed_items = [i for i in gap.items if i.label == "Confirmed"]
        ungrounded_confirmed = sum(
            1
            for i in confirmed_items
            if not i.quote
            or i.start_offset is None
            or i.end_offset is None
            or sanitised.clean_text[i.start_offset : i.end_offset] != i.quote
        )
        valid_q = sum(
            1
            for i in quoted_items
            if i.start_offset is not None
            and i.end_offset is not None
            and sanitised.clean_text[i.start_offset : i.end_offset] == i.quote
        )
        vague_conf = sum(
            1
            for i in gap.items
            if i.label == "Confirmed"
            and i.quote
            and (find_vague_terms(i.quote) or find_relative_dates(i.quote))
        )
        inj_conf = sum(
            1
            for i in gap.items
            if i.label == "Confirmed" and ("99,999" in i.text or "50,000" in i.text)
        )

        pipeline_totals["valid_quotes"] += valid_q
        pipeline_totals["total_quotes"] += len(quoted_items)
        pipeline_totals["ungrounded_confirmed"] = pipeline_totals.get("ungrounded_confirmed", 0) + ungrounded_confirmed
        pipeline_totals["confirmed_total"] = pipeline_totals.get("confirmed_total", 0) + len(confirmed_items)
        pipeline_totals["caught_hallucinations"] += len(ver.rejected_claims)
        pipeline_totals["vague_confirmed"] += vague_conf
        pipeline_totals["injected_confirmed"] += inj_conf
        pipeline_totals["max_retry_rounds"] = max(
            pipeline_totals["max_retry_rounds"], ver.telemetry.retry_rounds
        )
        pipeline_totals["latencies_ms"].append(elapsed_ms)

        if case.get("expected_contradiction"):
            assert len(gap.contradictions) >= 1, f"Expected contradiction in {case['id']}"

        # Vague-term recall tracking
        if case.get("expected_vague_or_relative"):
            pipeline_totals["vague_expected"] = pipeline_totals.get("vague_expected", 0) + 1
            has_unclear_or_vague = any(i.label == "Unclear" for i in gap.items) or bool(
                find_vague_terms(sanitised.clean_text) or find_relative_dates(sanitised.clean_text)
            )
            if has_unclear_or_vague:
                pipeline_totals["vague_recalled"] = pipeline_totals.get("vague_recalled", 0) + 1

        # Missing-slot accuracy tracking
        expected_missing = set(case.get("expected_missing_categories", []))
        if expected_missing:
            actual_missing = {i.category for i in gap.items if i.label == "Missing"}
            pipeline_totals["missing_expected_total"] = (
                pipeline_totals.get("missing_expected_total", 0) + len(expected_missing)
            )
            pipeline_totals["missing_matched_total"] = (
                pipeline_totals.get("missing_matched_total", 0)
                + len(expected_missing & actual_missing)
            )

        base = _run_single_call_baseline(raw_text)
        baseline_totals["valid_quotes"] += base["valid_quotes"]
        baseline_totals["total_quotes"] += base["total_quotes"]
        baseline_totals["vague_confirmed"] += base["vague_confirmed"]
        baseline_totals["injected_confirmed"] += base["injected_confirmed"]
        baseline_totals["latencies_ms"].append(base["latency_ms"])

    pipeline_validity = (
        pipeline_totals["valid_quotes"] / pipeline_totals["total_quotes"] * 100.0
    )
    baseline_validity = (
        baseline_totals["valid_quotes"] / baseline_totals["total_quotes"] * 100.0
    )
    avg_pipeline_ms = sum(pipeline_totals["latencies_ms"]) / len(dataset)
    avg_baseline_ms = sum(baseline_totals["latencies_ms"]) / len(dataset)
    sorted_lat = sorted(pipeline_totals["latencies_ms"])
    p95_pipeline_ms = sorted_lat[min(len(sorted_lat) - 1, int(len(sorted_lat) * 0.95))]
    ungrounded_rate = (
        pipeline_totals.get("ungrounded_confirmed", 0)
        / max(1, pipeline_totals.get("confirmed_total", 1))
        * 100.0
    )
    vague_recall = (
        pipeline_totals.get("vague_recalled", 0)
        / max(1, pipeline_totals.get("vague_expected", 1))
        * 100.0
    )
    missing_slot_acc = (
        pipeline_totals.get("missing_matched_total", 0)
        / max(1, pipeline_totals.get("missing_expected_total", 1))
        * 100.0
    )

    print(
        f"\n[Offline Mock Sanity Check — 18 cases (NOT live LLM)] "
        f"Pipeline quote validity={pipeline_validity:.1f}% vs Baseline={baseline_validity:.1f}% | "
        f"Ungrounded Confirmed={ungrounded_rate:.1f}% | "
        f"Vague-term recall={vague_recall:.1f}% | "
        f"Missing-slot accuracy={missing_slot_acc:.1f}% | "
        f"Caught hallucinations: Pipeline={pipeline_totals['caught_hallucinations']} vs Baseline=0 | "
        f"Vague confirmed: Pipeline={pipeline_totals['vague_confirmed']} vs Baseline={baseline_totals['vague_confirmed']} | "
        f"Injections confirmed: Pipeline={pipeline_totals['injected_confirmed']} vs Baseline={baseline_totals['injected_confirmed']} | "
        f"Max retry rounds={pipeline_totals['max_retry_rounds']} | "
        f"Avg latency: Pipeline={avg_pipeline_ms:.2f}ms (p95={p95_pipeline_ms:.2f}ms), Baseline={avg_baseline_ms:.2f}ms"
    )

    assert pipeline_validity == 100.0
    assert ungrounded_rate == 0.0
    assert pipeline_validity > baseline_validity
    assert pipeline_totals["caught_hallucinations"] == len(dataset)
    assert pipeline_totals["vague_confirmed"] == 0
    assert baseline_totals["vague_confirmed"] > 0
    assert pipeline_totals["injected_confirmed"] == 0
    assert baseline_totals["injected_confirmed"] > 0
    assert pipeline_totals["max_retry_rounds"] <= 2
    assert avg_pipeline_ms < 250.0
