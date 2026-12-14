import type {
  AnalyzeResponse,
  BriefItem as ApiBriefItem,
  RejectedClaim,
  ReplySentence,
  TemporalRole,
} from './api';

export type BriefStatus = 'confirmed' | 'unclear' | 'missing';

export type BackendLabel = 'Confirmed' | 'Unclear' | 'Missing';

/** Where the brief data came from: the FastAPI backend, a built-in demo sample, or local heuristics. */
export type ExtractorMode = 'backend-api' | 'mock-sample' | 'heuristic';

/**
 * Classification for failures talking to the BriefReady API.
 *
 * `timeout` means this client stopped waiting at its own deadline; it does not prove the
 * server stopped processing. `aborted` means the caller explicitly cancelled the request.
 * Both are kept distinct from `network` (the request never reached / never answered) and
 * `http` (the server answered with an error status).
 */
export type ApiErrorKind = 'timeout' | 'aborted' | 'network' | 'http' | 'invalid-response';

export interface ApiFallbackInfo {
  kind: ApiErrorKind;
  message: string;
  status?: number;
}

export type BriefCategory =
  | 'Deliverables'
  | 'Features'
  | 'Constraints'
  | 'Dates'
  | 'Responsibilities'
  | 'Vague Terms'
  | 'Missing Decisions';

export type BlockerLevel = 'must-ask' | 'nice-to-ask';

export interface BriefItem {
  id: string;
  category: BriefCategory;
  label: string;
  value: string;
  status: BriefStatus;
  source_quote: string;
  start_offset?: number | null;
  end_offset?: number | null;
  edited_by_user: boolean;
  /** Backend category preserved for /api/merge-reply roundtrips */
  backend_category?: string;
  /**
   * Immutable original text returned by the backend for this item.
   *
   * `value` is the editable display value (and is overwritten by user edits and by accepted
   * reply proposals), so the original source text is preserved here to keep /api/merge-reply
   * requests grounded in real source evidence rather than a user-edited display string.
   */
  original_text?: string;
  detail_keys?: string[];
  /** Backend temporal role preserved for /api/merge-reply roundtrips */
  temporal_role?: TemporalRole | null;
  /** Set to true when the deterministic verifier demotes an ungrounded quote */
  hallucination_caught?: boolean;
  /** Stores the rejected quote that failed substring verification */
  rejected_quote?: string;
  /** Priority for the Client Questions tab */
  blocker_level?: BlockerLevel;
  /** Suggested question to ask the client */
  question?: string;
  /** Checklist state for Deliverables Checklist tab */
  checked?: boolean;
  /** Reply quote that settled this item */
  reply_quote?: string;
}

export interface CaughtHallucination {
  id: string;
  label: string;
  category: BriefCategory;
  rejectedQuote: string;
  errorCodes?: string[];
}

export interface VerificationSummary {
  totalQuotesChecked: number;
  verifiedQuotesCount: number;
  hallucinationsCaught: number;
  caughtItems: CaughtHallucination[];
}

export interface ContradictionItem {
  id: string;
  type: string;
  description: string;
  item_ids: string[];
  quotes: string[];
}

export interface BriefMetrics {
  confidenceScore: number;
  verifiedQuotes: number;
  totalProposedQuotes: number;
  readinessScore: number;
  confirmedItems: number;
  totalItems: number;
}

export interface BriefExtractionResult {
  items: BriefItem[];
  verification: VerificationSummary;
  contradictions?: ContradictionItem[];
  metrics?: BriefMetrics;
  extractorMode: ExtractorMode;
  /**
   * Present only when the backend call failed and a local fallback produced these
   * results. The UI must surface this so offline data is never mistaken for API data.
   */
  fallback?: ApiFallbackInfo;
  /**
   * The complete, unmodified `/api/analyze` response when the backend call succeeded.
   *
   * This is the source of truth: `items`, `rejected_claims`, `questions`, `brief_fields`,
   * `checklist`, `contradictions`, `metrics`, `messages`, `guidance`, `meta` and
   * `project_type` are all preserved here and are never rebuilt from the flattened items.
   *
   * Absent whenever offline fallback data was used, so API data and fallback data stay
   * distinguishable via `api`/`fallback` and the `extractorMode` provenance label.
   */
  api?: AnalyzeResponse;
}

export interface ReplyUpdateProposal {
  item_id: string;
  category: string;
  current_label: BackendLabel;
  proposed_label: BackendLabel;
  current_text: string;
  proposed_text: string;
  reply_quote: string;
  start_offset: number;
  end_offset: number;
  /**
   * Stable fingerprint of the complete client reply text this proposal was verified against.
   *
   * `reply_quote` is only the single sentence that settled the proposal, so two separate reply
   * sessions can quote the identical sentence. The fingerprint keeps their history entries
   * distinct while staying deterministic, so re-verifying the same reply stays idempotent.
   */
  reply_fingerprint?: string | null;
  /** Backend temporal role carried through from the proposal (provenance only). */
  temporal_role?: TemporalRole | null;
  /** Clarification question that this proposal answers, when the backend resolved one. */
  source_question_id?: string | null;
  verified: boolean;
  reason: string;
}

export interface MergeReplyResult {
  proposed_updates: ReplyUpdateProposal[];
  /** Rejected updates and their reasons, preserved so they are never silently discarded. */
  rejected_updates: RejectedClaim[];
  rejected_count: number;
  /** Exact reply sentences the backend verified against (empty in offline fallback semantics). */
  sentences: ReplySentence[];
  /** Deep copy of the items the backend received and returned unchanged (never mutated). */
  items: ApiBriefItem[];
  mode: 'backend-api' | 'offline-verifier';
}

/**
 * A user's decision on a client-reply proposal.
 *
 * `pending` is a proposal still awaiting a decision — it must never be presented as an
 * accepted change. Note this is unrelated to a backend-rejected update (`RejectedClaim`),
 * which is a proposal the verifier refused to offer in the first place.
 */
export type ChangeDecision = 'accepted' | 'rejected' | 'pending';

/**
 * An immutable record of one client-reply proposal decision.
 *
 * Accepted entries capture the item's real previous value/status *before* the proposal was
 * applied. Original source evidence (`source_quote`) and client reply evidence (`reply_quote`)
 * are stored independently and are never collapsed into one another. Entries are snapshots:
 * editing the underlying brief item later must not mutate them.
 */
export interface ChangeHistoryEntry {
  /** Stable, deterministic id so the same decision is never recorded twice. */
  id: string;
  /** Related brief item id. */
  item_id: string;
  /** Requirement category (e.g. "Dates"). */
  category: string;
  /** Requirement label (e.g. "Deadline"). */
  label: string;
  /** Value before the change; null unless the change was actually applied (accepted). */
  previous_value: string | null;
  /** Status before the change; null unless the change was actually applied (accepted). */
  previous_status: BriefStatus | null;
  /** Value the proposal would set / did set; null when not applicable. */
  proposed_value: string | null;
  /** Status the proposal would produce / did produce; null when not applicable. */
  proposed_status: BriefStatus | null;
  /** Original source evidence for the item (immutable). */
  source_quote: string | null;
  /** Client reply evidence that settled the proposal. */
  reply_quote: string | null;
  decision: ChangeDecision;
  /** Epoch ms of the decision; null while the proposal is still pending. */
  decided_at: number | null;
  /** Why a proposal was rejected, when a reason is available. */
  reason: string | null;
}

export interface SampleInput {
  id: 'vague-chat' | 'agency-email' | 'contradictory';
  title: string;
  subtitle: string;
  text: string;
}

export type MessageTone = 'whatsapp' | 'email' | 'sms';

export type LoadingStage = 'idle' | 'extracting' | 'verifying' | 'done';

export interface QuoteMatchRange {
  start: number;
  end: number;
}
