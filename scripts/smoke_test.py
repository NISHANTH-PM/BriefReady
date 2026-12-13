#!/usr/bin/env python3
"""Deployment smoke test for BriefReady.

Tests the deployed frontend origin (through the Vercel /api rewrite) or a
backend origin directly. The analyze check sends one live analysis request,
so it can consume LLM tokens when pointed at a live backend.

Usage:
    python scripts/smoke_test.py --base-url https://briefreadydemo.vercel.app
    python scripts/smoke_test.py --base-url https://briefready-kdrjqp5sh-nishanth-pm.vercel.app
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from typing import Any

DEFAULT_BASE_URL = "https://briefreadydemo.vercel.app"
DEFAULT_TIMEOUT = 120.0

ANALYZE_TEXT = (
    "We need a 5-page Shopify storefront by October 18 with a $4,500 budget. "
    "The client will supply product photos. It should feel premium and load "
    "fast on mobile."
)

MERGE_PAYLOAD: dict[str, Any] = {
    "items": [
        {
            "id": "smoke-done",
            "label": "Missing",
            "category": "Definition of done",
            "text": "Who approves the final work is not stated",
            "quote": None,
            "detail_keys": ["definition_of_done"],
        }
    ],
    "questions": [
        {
            "id": "q-smoke-done",
            "priority": "must",
            "status": "open",
            "text": "Who approves the final work, and what counts as finished?",
            "linked_item_id": "smoke-done",
        }
    ],
    "reply": (
        "Founder Ananya Mehta will review the completed website and provide "
        "final approval before launch."
    ),
}


class SmokeError(RuntimeError):
    """A deployment smoke check failed."""


def _request_json(
    method: str,
    url: str,
    payload: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> tuple[int, dict[str, Any]]:
    data = None
    headers = {
        "Accept": "application/json",
        "User-Agent": "BriefReady-Smoke/1.0",
    }
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = response.status
            content_type = response.headers.get("Content-Type", "")
            body = response.read()
    except urllib.error.HTTPError as exc:
        body = exc.read()
        snippet = body.decode("utf-8", errors="replace")[:300]
        raise SmokeError(f"{method} {url} -> HTTP {exc.code}: {snippet}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise SmokeError(f"{method} {url} -> request failed: {exc}") from exc

    if "application/json" not in content_type.lower():
        snippet = body.decode("utf-8", errors="replace")[:300]
        raise SmokeError(
            f"{method} {url} -> expected JSON, got "
            f"{content_type or 'unknown content type'}: {snippet}"
        )
    try:
        parsed = json.loads(body.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise SmokeError(f"{method} {url} -> invalid JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise SmokeError(f"{method} {url} -> expected a JSON object")
    return status, parsed


def check_health(base_url: str, timeout: float, require_llm: bool) -> None:
    status, data = _request_json("GET", f"{base_url}/api/health", timeout=timeout)
    if status != 200:
        raise SmokeError(f"/api/health -> HTTP {status}")
    if data.get("status") != "ok":
        raise SmokeError(f"/api/health -> unexpected status: {data.get('status')!r}")

    llm_configured = data.get("llm_configured")
    print(
        "PASS /api/health: "
        f"status={data.get('status')} provider={data.get('provider')} "
        f"mock_llm={data.get('mock_llm')} llm_configured={llm_configured}"
    )
    if require_llm and not llm_configured:
        raise SmokeError(
            "/api/health -> llm_configured is false; "
            "remove --require-llm only for a mock-mode backend"
        )
    if not llm_configured:
        print("WARN /api/health: LLM is not configured; analysis uses the rules fallback.")


def check_analyze(base_url: str, timeout: float) -> None:
    status, data = _request_json(
        "POST",
        f"{base_url}/api/analyze",
        {"text": ANALYZE_TEXT},
        timeout=timeout,
    )
    if status != 200:
        raise SmokeError(f"/api/analyze -> HTTP {status}")

    items = data.get("items")
    questions = data.get("questions")
    if not isinstance(items, list) or not items:
        raise SmokeError("/api/analyze -> expected a non-empty items list")
    if not isinstance(questions, list):
        raise SmokeError("/api/analyze -> expected a questions list")

    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    print(
        f"PASS /api/analyze: items={len(items)} questions={len(questions)} "
        f"mode={meta.get('mode', 'unknown')}"
    )


def check_merge(base_url: str, timeout: float) -> None:
    status, data = _request_json(
        "POST",
        f"{base_url}/api/merge-reply",
        MERGE_PAYLOAD,
        timeout=timeout,
    )
    if status != 200:
        raise SmokeError(f"/api/merge-reply -> HTTP {status}")

    sentences = data.get("sentences")
    updates = data.get("proposed_updates")
    rejected = data.get("rejected_updates")
    if not isinstance(sentences, list) or not sentences:
        raise SmokeError("/api/merge-reply -> expected non-empty sentences")
    if not isinstance(updates, list) or not updates:
        raise SmokeError("/api/merge-reply -> expected at least one proposed update")
    if not isinstance(rejected, list):
        raise SmokeError("/api/merge-reply -> expected a rejected_updates list")

    first = updates[0] if isinstance(updates[0], dict) else {}
    print(
        f"PASS /api/merge-reply: updates={len(updates)} rejected={len(rejected)} "
        f"first={first.get('item_id')}:{first.get('proposed_label')}"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BriefReady deployment smoke test")
    parser.add_argument(
        "--base-url",
        default=DEFAULT_BASE_URL,
        help=(
            "Frontend origin (tests the Vercel /api rewrite) or backend origin "
            f"(default: {DEFAULT_BASE_URL})"
        ),
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT,
        help="Per-request timeout in seconds (default: 120)",
    )
    parser.add_argument(
        "--require-llm",
        action="store_true",
        help="Fail if /api/health reports llm_configured=false",
    )
    parser.add_argument(
        "--skip-analyze",
        action="store_true",
        help="Skip the paid /api/analyze request (health and merge only)",
    )
    args = parser.parse_args(argv)

    base_url = args.base_url.rstrip("/")
    if not base_url.startswith(("http://", "https://")):
        parser.error("--base-url must start with http:// or https://")

    print(f"BriefReady deployment smoke test -> {base_url}")
    checks: list[tuple[str, Any]] = [
        ("health", lambda: check_health(base_url, args.timeout, args.require_llm)),
    ]
    if not args.skip_analyze:
        checks.append(("analyze", lambda: check_analyze(base_url, args.timeout)))
    checks.append(("merge-reply", lambda: check_merge(base_url, args.timeout)))

    failures = 0
    for name, check in checks:
        try:
            check()
        except SmokeError as exc:
            failures += 1
            print(f"FAIL {name}: {exc}", file=sys.stderr)

    if failures:
        print(f"FAILED: {failures} of {len(checks)} checks failed", file=sys.stderr)
        return 1
    print(f"PASS: all {len(checks)} checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
