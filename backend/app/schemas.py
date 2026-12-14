"""Strict Pydantic v2 schemas for BriefReady API and internal verification pipeline."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

Label = Literal["Confirmed", "Unclear", "Missing"]
TemporalRole = Literal["commitment", "reference", "format", "historical", "other"]
Priority = Literal["must", "nice"]
QuestionStatus = Literal["open", "answered", "dismissed"]
ChecklistStatus = Literal["confirmed", "unclear", "missing"]

ErrorCode = Literal[
    "QUOTE_NOT_FOUND",
    "NUMBER_MISMATCH",
    "VAGUE_TERM_CONFIRMED",
    "CLAIM_NOT_SUPPORTED",
    "MISSING_HAS_QUOTE",
    "MISSING_TEMPORAL_ROLE",
    "INVALID_TEMPORAL_ROLE",
]


class AnalyzeRequest(BaseModel):
    """Inbound client request payload for brief analysis."""

    model_config = ConfigDict(extra="forbid")

    text: str = Field(..., min_length=1, description="Raw client request text (max 8,000 chars).")

    @field_validator("text")
    @classmethod
    def validate_non_whitespace(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Client request text must not be empty or whitespace-only.")
        return value


class ProposedItem(BaseModel):
    """Candidate item proposed by the LLM extractor before deterministic validation."""

    id: str
    label: Label
    category: str
    text: str
    quote: str | None = None
    reason: str = ""
    detail_keys: list[str] = Field(default_factory=list)
    temporal_role: TemporalRole | None = None


class ValidationResult(BaseModel):
    """Deterministic validation outcome for a single proposed item."""

    item_id: str
    valid: bool
    error_codes: list[ErrorCode] = Field(default_factory=list)
    start_offset: int | None = None
    end_offset: int | None = None
    enforced_label: Label
    reason: str = ""
    temporal_role: TemporalRole | None = None


class BriefItem(BaseModel):
    """Verified item returned to the frontend."""

    id: str
    label: Label
    category: str
    text: str
    quote: str | None = None
    start_offset: int | None = None
    end_offset: int | None = None
    reason: str = ""
    detail_keys: list[str] = Field(default_factory=list)
    temporal_role: TemporalRole | None = None
    downgraded: bool = False
    reply_quote: str | None = None
    confidence: float = 1.0


class RejectedClaim(BaseModel):
    """Claim proposed by the LLM that failed deterministic or checker verification."""

    id: str
    category: str
    text: str
    quote: str | None = None
    error_codes: list[str] = Field(default_factory=list)
    reason: str
    retry_attempts: int = 0


class QuestionItem(BaseModel):
    """Prioritized clarification question linked to an open item."""

    id: str
    priority: Priority
    status: QuestionStatus = "open"
    text: str
    linked_item_id: str | None = None
    source_quote: str | None = None
    why: str | None = None


class BriefField(BaseModel):
    """Editable project brief field defaulting to 'To be confirmed'."""

    key: str
    label: str
    value: str = "To be confirmed"
    confirmed: bool = False
    linked_item_ids: list[str] = Field(default_factory=list)
    quotes: list[str] = Field(default_factory=list)


class ChecklistItem(BaseModel):
    """Deliverables / taxonomy checklist entry."""

    id: str
    key: str
    label: str
    category: str
    status: ChecklistStatus
    checked: bool = False
    text: str
    quote: str | None = None
    linked_item_id: str | None = None


class ContradictionFlag(BaseModel):
    """Deterministic contradiction detected across verified items."""

    id: str
    type: str
    description: str
    item_ids: list[str] = Field(default_factory=list)
    quotes: list[str] = Field(default_factory=list)


class Metrics(BaseModel):
    """Deterministic verification confidence and brief readiness metrics."""

    confidence_score: float
    verified_quotes: int
    total_proposed_quotes: int
    readiness_score: int
    confirmed_items: int
    total_items: int
    rejected_count: int = 0
    retry_rounds: int = 0
    contradiction_count: int = 0
    quote_verification_rate: float = 0.0
    readiness_band: str = "needs_clarification"


class ClientMessages(BaseModel):
    """Channel-formatted client messages built strictly from Confirmed items."""

    whatsapp: str
    sms: str
    email: str


class Guidance(BaseModel):
    """Code-computed next-best-action guidance for the user."""

    stage_hint: str
    next_action: str
    must_ask_remaining: int
    ready_to_send: bool
    priority_order: list[str] = Field(default_factory=list)


class AnalyzeMeta(BaseModel):
    """Execution mode and provider metadata."""

    mode: Literal["llm", "rules_fallback", "mock"] = "mock"
    provider: str = "mock"
    extractor_model: str = ""
    checker_model: str = ""
    fallback_reason: str | None = None
    project_type: str = "website"
    validation_diagnostics: list[dict[str, Any]] = Field(default_factory=list)


class PipelineTelemetry(BaseModel):
    """Privacy-safe structured execution telemetry (never contains raw client text)."""

    request_id: str
    step_latencies_ms: dict[str, float] = Field(default_factory=dict)
    token_usage: dict[str, int] = Field(default_factory=dict)
    retry_rounds: int = 0
    stopped_reason: str = "all_passed"
    error_codes: list[str] = Field(default_factory=list)
    validation_diagnostics: list[dict[str, Any]] = Field(default_factory=list)


class AnalyzeResponse(BaseModel):
    """Full response returned by POST /api/analyze."""

    items: list[BriefItem]
    rejected_claims: list[RejectedClaim]
    questions: list[QuestionItem]
    brief_fields: dict[str, BriefField]
    checklist: list[ChecklistItem]
    contradictions: list[ContradictionFlag] = Field(default_factory=list)
    metrics: Metrics
    messages: ClientMessages | None = None
    guidance: Guidance | None = None
    meta: AnalyzeMeta | None = None
    project_type: str = "website"


class MergeReplyRequest(BaseModel):
    """Inbound payload for verifying a follow-up client reply against open items."""

    model_config = ConfigDict(extra="forbid")

    items: list[BriefItem]
    questions: list[QuestionItem] = Field(default_factory=list)
    reply: str = Field(..., min_length=1, description="Client reply text (max 8,000 chars).")

    @field_validator("reply")
    @classmethod
    def validate_non_whitespace(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Client reply text must not be empty or whitespace-only.")
        return value


class ReplySentence(BaseModel):
    """Exact sentence extracted from the sanitised client reply."""

    text: str
    start_offset: int
    end_offset: int


class ProposedUpdate(BaseModel):
    """Verified update proposal awaiting explicit user acceptance."""

    item_id: str
    category: str
    current_label: Label
    proposed_label: Label
    current_text: str
    proposed_text: str
    reply_quote: str
    start_offset: int
    end_offset: int
    temporal_role: TemporalRole | None = None
    source_question_id: str | None = None
    verified: bool = True
    reason: str


class UnansweredQuestion(BaseModel):
    """Open question or requirement still unanswered after evaluating a client reply."""

    item_id: str | None = None
    question_id: str | None = None
    category: str
    question_text: str
    priority: Priority = "must"


class ReplyConflict(BaseModel):
    """Conflict detected when a client reply contradicts an already-confirmed brief item."""

    id: str
    item_id: str
    category: str
    existing_value: str
    existing_quote: str | None = None
    reply_quote: str
    explanation: str
    is_explicit_revision: bool = False


class MergeReplyResponse(BaseModel):
    """Response returned by POST /api/merge-reply without mutating input items."""

    sentences: list[ReplySentence]
    proposed_updates: list[ProposedUpdate]
    rejected_updates: list[RejectedClaim] = Field(default_factory=list)
    unanswered_questions: list[UnansweredQuestion] = Field(default_factory=list)
    conflicting_information: list[ReplyConflict] = Field(default_factory=list)
    items: list[BriefItem]
    mode: Literal["llm", "rules_fallback", "mock"] = "mock"
    fallback_reason: str | None = None


class HealthResponse(BaseModel):
    """Service health and active model configuration."""

    status: str
    mock_llm: bool
    provider: str
    extractor_model: str
    checker_model: str
    max_retry_rounds: int
    version: str = "0.1.0"
    fallback_available: bool = True
    fallback_mode: str = "rules_fallback"
    llm_configured: bool = False
