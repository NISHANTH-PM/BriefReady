"""Command-line entry point for the Round 3 benchmark."""

from __future__ import annotations

import argparse
from pathlib import Path

from app.llm_client import get_llm_client

from .runner import (
    default_mock_client,
    format_markdown_report,
    run_evaluation,
    write_results,
)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the BriefReady Round 3 evaluation.")
    parser.add_argument(
        "--mode",
        choices=("mock", "live"),
        default="mock",
        help="Mock is the safe default; live explicitly uses the configured provider.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("evaluation") / "results",
        help="Directory for JSON and Markdown output (default: backend/evaluation/results).",
    )
    args = parser.parse_args()

    if args.mode == "live":
        probe = get_llm_client()
        if probe.provider_name == "mock":
            parser.error("Live mode resolved to MockLLMClient; configure a live provider first.")
        client_factory = get_llm_client
    else:
        client_factory = default_mock_client

    result = run_evaluation(client_factory=client_factory, mode=args.mode)
    json_path, markdown_path = write_results(result, args.output_dir)
    print(format_markdown_report(result))
    print(f"\nJSON: {json_path}")
    print(f"Markdown: {markdown_path}")
    return 0 if result["status"] in {"VALID", "DEGRADED"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
