"""FastAPI entrypoint for BriefReady verification backend."""

from __future__ import annotations

import json
import logging
import os
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from threading import Lock

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware

from app.composer import compose_client_messages
from app.gap_finder import analyze_gaps_and_score
from app.llm_client import (
    BaseLLMClient,
    get_llm_client,
    health_configuration,
    resolve_actual_provider,
    validate_llm_startup_config,
)
from app.renderer import build_brief_fields, build_checklist, build_guidance, build_questions
from app.reply_merger import merge_client_reply
from app.sanitiser import EmptyInputError, InputLengthError, sanitise_input
from app.schemas import (
    AnalyzeMeta,
    AnalyzeRequest,
    AnalyzeResponse,
    HealthResponse,
    MergeReplyRequest,
    MergeReplyResponse,
)
from app.state_machine import run_verification_pipeline

load_dotenv()

logger = logging.getLogger("briefready.pipeline")
if not logger.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)
logger.setLevel(logging.INFO)
logger.propagate = False


class InMemoryRateLimiter:
    """Lightweight sliding-window IP rate limiter dependency."""

    def __init__(self, max_requests: int = 30, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()

    def configure(self, max_requests: int, window_seconds: int) -> None:
        with self._lock:
            self.max_requests = max_requests
            self.window_seconds = window_seconds
            self._hits.clear()

    def __call__(self, request: Request) -> None:
        client_ip = request.client.host if request.client else "unknown"
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            bucket = self._hits[client_ip]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= self.max_requests:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Rate limit exceeded. Please retry shortly.",
                    headers={"Retry-After": str(self.window_seconds)},
                )
            bucket.append(now)


rate_limiter = InMemoryRateLimiter(
    max_requests=int(os.getenv("RATE_LIMIT_REQUESTS", "30")),
    window_seconds=int(os.getenv("RATE_LIMIT_WINDOW_SECONDS", "60")),
)


def enforce_rate_limit(request: Request) -> None:
    """Function dependency keeps FastAPI's Request annotation resolvable."""
    rate_limiter(request)


def _log_structured_event(payload: dict[str, object]) -> None:
    """Emit structured JSON telemetry. Never logs raw client text, replies, or quotes."""
    logger.info(json.dumps(payload, separators=(",", ":")))


def _allowed_origins() -> list[str]:
    raw = os.getenv(
        "ALLOWED_ORIGINS",
        "https://briefreadydemo.vercel.app,http://localhost:3000,http://localhost:5173,http://127.0.0.1:5500",
    )
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


@asynccontextmanager
async def lifespan(_: FastAPI):
    validate_llm_startup_config()
    yield


app = FastAPI(
    title="BriefReady Verification Backend",
    version="0.1.0",
    description="Deterministic verification pipeline for converting client requests into quote-backed project briefs.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_origin_regex=r"^(https://.*\.(?:vercel\.app|trycloudflare\.com|pages\.dev)|http://(localhost|127\.0\.0\.1)(:\d+)?)$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


def get_active_llm_client() -> BaseLLMClient:
    return get_llm_client()


@app.get("/api/health", response_model=HealthResponse)
def health_check() -> HealthResponse:
    """Return service health and active model configuration."""
    config = health_configuration()
    try:
        llm_client = get_llm_client() if config["configured"] else None
    except Exception:
        llm_client = None
    return HealthResponse(
        status="ok",
        mock_llm=config["state"] == "mock",
        provider=config["provider"],
        extractor_model=getattr(llm_client, "extractor_model", ""),
        checker_model=getattr(llm_client, "checker_model", ""),
        max_retry_rounds=min(2, int(os.getenv("MAX_RETRY_ROUNDS", "2"))),
        fallback_available=True,
        fallback_mode="rules_fallback",
        llm_configured=config["configured"],
        configuration_state=config["state"],
        primary_provider=config["primary"],
        secondary_provider=config["secondary"],
        secondary_configured=config["secondary_configured"],
        reachability="unknown",
    )


@app.post("/api/analyze", response_model=AnalyzeResponse, dependencies=[Depends(enforce_rate_limit)])
def analyze_request(
    payload: AnalyzeRequest,
    llm_client: BaseLLMClient = Depends(get_active_llm_client),
) -> AnalyzeResponse:
    """Sanitise, extract, deterministically verify, detect gaps/contradictions, and render brief."""
    request_id = f"req-{uuid.uuid4().hex[:12]}"
    t0 = time.perf_counter()

    try:
        t_san = time.perf_counter()
        sanitised = sanitise_input(payload.text)
        sanitise_ms = round((time.perf_counter() - t_san) * 1000.0, 2)
    except (InputLengthError, EmptyInputError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    max_retries = min(2, int(os.getenv("MAX_RETRY_ROUNDS", "2")))
    max_tokens = int(os.getenv("MAX_TOKENS_PER_REQUEST", "12000"))
    max_time = float(os.getenv("MAX_TIME_SECONDS", "40.0"))

    verification = run_verification_pipeline(
        sanitised=sanitised,
        llm_client=llm_client,
        request_id=request_id,
        max_retry_rounds=max_retries,
        max_tokens=max_tokens,
        max_time_seconds=max_time,
    )

    t_gap = time.perf_counter()
    gap_result = analyze_gaps_and_score(
        verified_items=verification.verified_items,
        clean_text=sanitised.clean_text,
        total_proposed_quotes=verification.total_proposed_quotes,
        rejected_count=len(verification.rejected_claims),
        retry_rounds=verification.telemetry.retry_rounds,
    )
    gap_ms = round((time.perf_counter() - t_gap) * 1000.0, 2)

    t_ren = time.perf_counter()
    brief_fields = build_brief_fields(gap_result.items)
    checklist = build_checklist(gap_result.items, project_type=gap_result.project_type)
    questions = build_questions(
        gap_result.items,
        gap_result.contradictions,
        project_type=gap_result.project_type,
    )
    guidance = build_guidance(gap_result.items, questions, gap_result.contradictions)
    messages = compose_client_messages(
        gap_result.items,
        questions,
        project_type=gap_result.project_type,
    )
    render_ms = round((time.perf_counter() - t_ren) * 1000.0, 2)

    latencies = dict(verification.telemetry.step_latencies_ms)
    latencies.update(
        {
            "sanitise": sanitise_ms,
            "gap_and_score": gap_ms,
            "render": render_ms,
            "total_request": round((time.perf_counter() - t0) * 1000.0, 2),
        }
    )

    _log_structured_event(
        {
            "event": "analyze_completed",
            "request_id": request_id,
            "endpoint": "/api/analyze",
            "input_chars": sanitised.clean_length,
            "injection_signals_count": len(sanitised.injection_signals_detected),
            "step_latencies_ms": latencies,
            "token_usage": verification.telemetry.token_usage,
            "provider_attempts": verification.telemetry.provider_attempts,
            "rules_fallback_used": verification.mode == "rules_fallback",
            "retry_rounds": verification.telemetry.retry_rounds,
            "stopped_reason": verification.telemetry.stopped_reason,
            "error_codes": verification.telemetry.error_codes,
            "validation_diagnostics": verification.telemetry.validation_diagnostics,
            "metrics": gap_result.metrics.model_dump(),
        }
    )

    provider_config = health_configuration()
    actual_provider = resolve_actual_provider(
        llm_client, rules_fallback=verification.mode == "rules_fallback"
    )
    meta = AnalyzeMeta(
        mode=verification.mode,  # type: ignore[arg-type]
        provider=actual_provider,
        extractor_model=llm_client.extractor_model,
        checker_model=llm_client.checker_model,
        fallback_reason=verification.fallback_reason,
        project_type=gap_result.project_type,
        validation_diagnostics=verification.telemetry.validation_diagnostics,
        primary_provider=(getattr(llm_client, "provider_names", (None,))[0]
                          if hasattr(llm_client, "provider_names") else provider_config["primary"]),
        secondary_provider=(getattr(llm_client, "provider_names", (None, None))[1]
                            if len(getattr(llm_client, "provider_names", ())) > 1 else provider_config["secondary"]),
        actual_provider=actual_provider,
        provider_attempts=verification.telemetry.provider_attempts,
        rules_fallback_used=verification.mode == "rules_fallback",
        rules_supplemented=verification.mode == "mixed",
        token_usage=verification.telemetry.token_usage,
    )

    return AnalyzeResponse(
        items=gap_result.items,
        rejected_claims=verification.rejected_claims,
        questions=questions,
        brief_fields=brief_fields,
        checklist=checklist,
        contradictions=gap_result.contradictions,
        metrics=gap_result.metrics,
        messages=messages,
        guidance=guidance,
        meta=meta,
        project_type=gap_result.project_type,
    )


@app.post("/api/merge-reply", response_model=MergeReplyResponse, dependencies=[Depends(enforce_rate_limit)])
def merge_reply_endpoint(
    payload: MergeReplyRequest,
    llm_client: BaseLLMClient = Depends(get_active_llm_client),
) -> MergeReplyResponse:
    """Split reply into sentences and verify proposed updates without mutating items."""
    request_id = f"req-{uuid.uuid4().hex[:12]}"
    t0 = time.perf_counter()

    try:
        response = merge_client_reply(
            items=payload.items,
            raw_reply=payload.reply,
            llm_client=llm_client,
            questions=payload.questions,
        )
    except (InputLengthError, EmptyInputError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    _log_structured_event(
        {
            "event": "merge_reply_completed",
            "request_id": request_id,
            "endpoint": "/api/merge-reply",
            "sentence_count": len(response.sentences),
            "proposed_updates_count": len(response.proposed_updates),
            "rejected_updates_count": len(response.rejected_updates),
            "provider": response.meta.get("actual_provider", "unknown"),
            "rules_fallback_used": response.meta.get("rules_fallback_used", False),
            "token_usage": response.meta.get("token_usage", {}),
            "provider_attempts": response.meta.get("provider_attempts", []),
            "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
        }
    )

    return response
