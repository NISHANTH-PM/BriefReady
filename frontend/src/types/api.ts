/**
 * Accurate TypeScript mirror of the BriefReady backend contract
 * (`backend/app/schemas.py`) for `POST /api/analyze` and `POST /api/merge-reply`.
 *
 * These types describe the wire format exactly as FastAPI/Pydantic serialises it:
 * every declared field is always present in the response, so nullable fields model
 * `str | None` as `string | null` rather than optional (`?`) properties.
 *
 * Do not add fields here that the backend does not emit, and do not widen a field
 * to optional unless the backend can genuinely omit it.
 */

/** Verification label assigned to an item. Mirrors `Label`. */
export type Label = 'Confirmed' | 'Unclear' | 'Missing';

/** Temporal role used by the deterministic temporal validator. Mirrors `TemporalRole`. */
export type TemporalRole = 'commitment' | 'reference' | 'format' | 'historical' | 'other';

/** Question priority. Mirrors `Priority`. */
export type Priority = 'must' | 'nice';

/** Lifecycle of a clarification question. Mirrors `QuestionStatus`. */
export type QuestionStatus = 'open' | 'answered' | 'dismissed';

/** Checklist entry state. Mirrors `ChecklistStatus`. */
export type ChecklistStatus = 'confirmed' | 'unclear' | 'missing';

/** Execution mode reported in `meta`. Mirrors `AnalyzeMeta.mode`. */
export type AnalyzeMode = 'llm' | 'mixed' | 'rules_fallback' | 'mock';

/** Verified item returned to the frontend. Mirrors `BriefItem`. */
export interface BriefItem {
  id: string;
  label: Label;
  category: string;
  text: string;
  quote: string | null;
  start_offset: number | null;
  end_offset: number | null;
  reason: string;
  detail_keys: string[];
  temporal_role: TemporalRole | null;
  downgraded: boolean;
  reply_quote: string | null;
  confidence: number;
}

/** Claim proposed by the LLM that failed verification. Mirrors `RejectedClaim`. */
export interface RejectedClaim {
  id: string;
  category: string;
  text: string;
  quote: string | null;
  error_codes: string[];
  reason: string;
  retry_attempts: number;
}

/** Prioritized clarification question linked to an open item. Mirrors `QuestionItem`. */
export interface QuestionItem {
  id: string;
  priority: Priority;
  status: QuestionStatus;
  text: string;
  linked_item_id: string | null;
  source_quote: string | null;
  why: string | null;
}

/** Editable project brief field defaulting to 'To be confirmed'. Mirrors `BriefField`. */
export interface BriefField {
  key: string;
  label: string;
  value: string;
  confirmed: boolean;
  linked_item_ids: string[];
  quotes: string[];
}

/** Deliverables / taxonomy checklist entry. Mirrors `ChecklistItem`. */
export interface ChecklistItem {
  id: string;
  key: string;
  label: string;
  category: string;
  status: ChecklistStatus;
  checked: boolean;
  text: string;
  quote: string | null;
  linked_item_id: string | null;
}

/** Deterministic contradiction detected across verified items. Mirrors `ContradictionFlag`. */
export interface ContradictionFlag {
  id: string;
  type: string;
  description: string;
  item_ids: string[];
  quotes: string[];
}

/** Deterministic verification confidence and readiness metrics. Mirrors `Metrics`. */
export interface Metrics {
  confidence_score: number;
  verified_quotes: number;
  total_proposed_quotes: number;
  readiness_score: number;
  confirmed_items: number;
  total_items: number;
  rejected_count: number;
  retry_rounds: number;
  contradiction_count: number;
  quote_verification_rate: number;
  readiness_band: string;
}

/** Channel-formatted client messages built strictly from Confirmed items. Mirrors `ClientMessages`. */
export interface ClientMessages {
  whatsapp: string;
  sms: string;
  email: string;
}

/** Code-computed next-best-action guidance for the user. Mirrors `Guidance`. */
export interface Guidance {
  stage_hint: string;
  next_action: string;
  must_ask_remaining: number;
  ready_to_send: boolean;
  priority_order: string[];
}

/** Execution mode and provider metadata. Mirrors `AnalyzeMeta`. */
export interface Meta {
  mode: AnalyzeMode;
  provider: string;
  extractor_model: string;
  checker_model: string;
  fallback_reason: string | null;
  project_type: string;
  validation_diagnostics: Array<Record<string, unknown>>;
  rules_supplemented: boolean;
  rules_fallback_used: boolean;
}

/** Full response returned by `POST /api/analyze`. Mirrors `AnalyzeResponse`. */
export interface AnalyzeResponse {
  items: BriefItem[];
  rejected_claims: RejectedClaim[];
  questions: QuestionItem[];
  brief_fields: Record<string, BriefField>;
  checklist: ChecklistItem[];
  contradictions: ContradictionFlag[];
  metrics: Metrics;
  messages: ClientMessages | null;
  guidance: Guidance | null;
  meta: Meta | null;
  project_type: string;
}

/** Exact sentence extracted from the sanitised client reply. Mirrors `ReplySentence`. */
export interface ReplySentence {
  text: string;
  start_offset: number;
  end_offset: number;
}

/** Verified update proposal awaiting explicit user acceptance. Mirrors `ProposedUpdate`. */
export interface ProposedUpdate {
  item_id: string;
  category: string;
  current_label: Label;
  proposed_label: Label;
  current_text: string;
  proposed_text: string;
  reply_quote: string;
  start_offset: number;
  end_offset: number;
  temporal_role: TemporalRole | null;
  source_question_id: string | null;
  verified: boolean;
  reason: string;
}

/** Inbound payload for `POST /api/merge-reply`. Mirrors `MergeReplyRequest`. */
export interface MergeReplyRequest {
  items: BriefItem[];
  questions: QuestionItem[];
  reply: string;
}

/** Full response returned by `POST /api/merge-reply`. Mirrors `MergeReplyResponse`. */
export interface MergeReplyResponse {
  sentences: ReplySentence[];
  proposed_updates: ProposedUpdate[];
  rejected_updates: RejectedClaim[];
  items: BriefItem[];
}
