export type BriefStatus = 'confirmed' | 'unclear' | 'missing';

export type BackendLabel = 'Confirmed' | 'Unclear' | 'Missing';

export type TemporalRole = 'commitment' | 'reference' | 'format' | 'historical' | 'other';

export type BriefCategory =
  | 'Deliverables'
  | 'Features'
  | 'Constraints'
  | 'Dates'
  | 'Responsibilities'
  | 'Vague Terms'
  | 'Missing Decisions';

export type BlockerLevel = 'must-ask' | 'nice-to-ask';

export type ExtractorMode =
  | 'backend-llm'
  | 'backend-rules-fallback'
  | 'backend-mock'
  | 'offline-fallback';

export type ReplyMergeMode =
  | 'backend-llm'
  | 'backend-rules-fallback'
  | 'backend-mock'
  | 'offline-verifier';

export interface BackendAnalyzeMeta {
  mode: 'llm' | 'rules_fallback' | 'mock';
  provider: string;
  extractor_model: string;
  checker_model: string;
  fallback_reason?: string | null;
  project_type?: string;
}

export interface BackendQuestionSnapshot {
  id: string;
  priority: 'must' | 'nice';
  status: 'open' | 'answered' | 'dismissed';
  text: string;
  linked_item_id: string | null;
  source_quote: string | null;
  why?: string | null;
}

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
  detail_keys?: string[];
  temporal_role?: TemporalRole | null;
  /** Set to true when the deterministic verifier demotes an ungrounded quote */
  hallucination_caught?: boolean;
  /** Stores the rejected quote that failed substring verification */
  rejected_quote?: string;
  /** Priority for the Client Questions tab */
  blocker_level?: BlockerLevel;
  /** Linked backend question id */
  question_id?: string;
  /** Suggested question to ask the client */
  question?: string;
  /** Reason why question was asked */
  question_why?: string | null;
  /** Checklist state for Deliverables Checklist tab */
  checked?: boolean;
  /** Reply quote that settled this item */
  reply_quote?: string;
  /** Confidence score from verification pipeline */
  confidence?: number;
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
  rejectedCount?: number;
  retryRounds?: number;
  contradictionCount?: number;
  quoteVerificationRate?: number;
  readinessBand?: string;
}

export interface BriefExtractionResult {
  items: BriefItem[];
  verification: VerificationSummary;
  contradictions?: ContradictionItem[];
  metrics?: BriefMetrics;
  questions?: BackendQuestionSnapshot[];
  meta?: BackendAnalyzeMeta;
  extractorMode: ExtractorMode;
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
  temporal_role?: TemporalRole | null;
  source_question_id?: string | null;
  verified: boolean;
  reason: string;
}

export interface ReplySentenceItem {
  text: string;
  start_offset: number;
  end_offset: number;
}

export interface UnansweredQuestionItem {
  item_id?: string | null;
  question_id?: string | null;
  category: string;
  question_text: string;
  priority?: 'must' | 'nice';
}

export interface ReplyConflictItem {
  id: string;
  item_id: string;
  category: string;
  existing_value: string;
  existing_quote: string | null;
  reply_quote: string;
  explanation: string;
  is_explicit_revision?: boolean;
}

export interface ChangeLogEntry {
  id: string;
  item_id: string;
  category: string;
  previous_label: BriefStatus;
  new_label: BriefStatus;
  previous_value: string;
  new_value: string;
  reply_quote: string;
  timestamp: number;
}

export interface MergeReplyResult {
  sentences?: ReplySentenceItem[];
  proposed_updates: ReplyUpdateProposal[];
  unanswered_questions?: UnansweredQuestionItem[];
  conflicting_information?: ReplyConflictItem[];
  rejected_count: number;
  rejected_updates?: Array<{
    id: string;
    category: string;
    text: string;
    quote: string | null;
    error_codes: string[];
    reason: string;
  }>;
  mode: ReplyMergeMode;
  fallback_reason?: string | null;
}

export interface SampleInput {
  id: 'vague-chat' | 'agency-email' | 'contradictory';
  title: string;
  subtitle: string;
  text: string;
  sampleReply?: string;
}

export type MessageTone = 'whatsapp' | 'email';

export type LoadingStage = 'idle' | 'extracting' | 'verifying' | 'done';

export interface QuoteMatchRange {
  start: number;
  end: number;
}
