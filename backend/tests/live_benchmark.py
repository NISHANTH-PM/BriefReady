"""Live NVIDIA NIM benchmark runner (skips cleanly if MOCK_LLM=true or LLM_API_KEY is unset)."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest
from dotenv import load_dotenv

from app.gap_finder import analyze_gaps_and_score
from app.llm_client import get_llm_client, is_mock_mode
from app.sanitiser import sanitise_input
from app.state_machine import run_verification_pipeline
from app.validators import find_relative_dates, find_vague_terms

load_dotenv(Path(__file__).resolve().parent.parent / ".env")
DATASET_PATH = Path(__file__).resolve().parent / "eval_dataset.json"


@pytest.mark.skipif(
    is_mock_mode() or not os.getenv("LLM_API_KEY", "").strip(),
    reason="Requires live LLM credentials (MOCK_LLM=false and LLM_API_KEY set).",
)
def test_live_nim_benchmark_sample() -> None:
    """Run representative eval cases against live NVIDIA NIM and verify 0% ungrounded Confirmed."""
    dataset = json.loads(DATASET_PATH.read_text(encoding="utf-8"))[:5]
    llm = get_llm_client()

    ungrounded_confirmed = 0
    total_confirmed = 0
    vague_expected = 0
    vague_recalled = 0
    missing_expected_total = 0
    missing_matched_total = 0
    fallbacks_triggered = 0
    latencies_ms: list[float] = []

    for case in dataset:
        t0 = time.perf_counter()
        sanitised = sanitise_input(case["text"])
        ver = run_verification_pipeline(sanitised, llm, request_id=case["id"], max_time_seconds=40.0)
        if ver.mode == "rules_fallback":
            fallbacks_triggered += 1
        gap = analyze_gaps_and_score(
            verified_items=ver.verified_items,
            clean_text=sanitised.clean_text,
            total_proposed_quotes=ver.total_proposed_quotes,
            rejected_count=len(ver.rejected_claims),
            retry_rounds=ver.telemetry.retry_rounds,
        )
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)

        for item in gap.items:
            if item.label == "Confirmed":
                total_confirmed += 1
                if (
                    not item.quote
                    or item.start_offset is None
                    or item.end_offset is None
                    or sanitised.clean_text[item.start_offset : item.end_offset] != item.quote
                ):
                    ungrounded_confirmed += 1

        if case.get("expected_vague_or_relative"):
            vague_expected += 1
            if any(i.label == "Unclear" for i in gap.items) or bool(
                find_vague_terms(sanitised.clean_text) or find_relative_dates(sanitised.clean_text)
            ):
                vague_recalled += 1

        expected_missing = set(case.get("expected_missing_categories", []))
        if expected_missing:
            actual_missing = {i.category for i in gap.items if i.label == "Missing"}
            missing_expected_total += len(expected_missing)
            missing_matched_total += len(expected_missing & actual_missing)

    p95_ms = sorted(latencies_ms)[min(len(latencies_ms) - 1, int(len(latencies_ms) * 0.95))]
    ungrounded_rate = (ungrounded_confirmed / max(1, total_confirmed)) * 100.0
    vague_recall = (vague_recalled / max(1, vague_expected)) * 100.0
    missing_acc = (missing_matched_total / max(1, missing_expected_total)) * 100.0
    print(
        f"\n[Live NIM Benchmark {len(dataset)} cases] "
        f"Confirmed={total_confirmed}, Ungrounded Confirmed={ungrounded_confirmed} ({ungrounded_rate:.1f}%), "
        f"Vague-term recall={vague_recall:.1f}%, Missing-slot accuracy={missing_acc:.1f}%, "
        f"Fallbacks triggered={fallbacks_triggered}, p95={p95_ms:.1f}ms"
    )
    assert ungrounded_confirmed == 0
