export type BriefStatus = 'confirmed' | 'unclear' | 'missing';

export type BackendLabel = 'Confirmed' | 'Unclear' | 'Missing';

export type TemporalRole = 'commitment' | 'reference' | 'format' | 'historical' | 'other';

export type QuestionStatus = 'open' | 'answered' | 'dismissed';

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
  detail_keys?: string[];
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
  /** Temporal role for date-like items (commitment is the only deadline signal) */
  temporalRole?: TemporalRole | null;
  /** Per-item confidence (0-1) from backend */
  confidence?: number;
}

export interface BriefQuestion {
  id: string;
  priority: 'must' | 'nice';
  status: QuestionStatus;
  text: string;
  linked_item_id: string | null;
  source_quote: string | null;
  why?: string | null;
}

export interface BriefField {
  key: string;
  label: string;
  value: string;
  confirmed: boolean;
  linked_item_ids: string[];
  quotes: string[];
}

export interface BriefChecklistItem {
  id: string;
  key: string;
  label: string;
  category: string;
  status: BriefStatus;
  checked: boolean;
  text: string;
  quote: string | null;
  linked_item_id: string | null;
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
  quoteVerificationRate?: number;
  readinessBand?: string;
}

export interface BackendMessages {
  whatsapp: string;
  sms: string;
  email: string;
}

export interface BriefGuidance {
  stage_hint: string;
  next_action: string;
  must_ask_remaining: number;
  ready_to_send: boolean;
  priority_order: string[];
}

export interface BriefMeta {
  mode?: string;
  [key: string]: unknown;
}

export interface BriefExtractionResult {
  items: BriefItem[];
  verification: VerificationSummary;
  contradictions?: ContradictionItem[];
  metrics?: BriefMetrics;
  messages?: BackendMessages;
  guidance?: BriefGuidance;
  meta?: BriefMeta;
  questions?: BriefQuestion[];
  briefFields?: Record<string, BriefField>;
  checklist?: BriefChecklistItem[];
  projectType?: string;
  extractorMode: 'backend-api' | 'mock-sample' | 'heuristic';
  fallbackNotice?: string;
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

export interface MergeReplyResult {
  proposed_updates: ReplyUpdateProposal[];
  rejected_count: number;
  mode: 'backend-api' | 'offline-verifier';
}

export interface SampleInput {
  id: 'vague-chat' | 'agency-email' | 'contradictory';
  title: string;
  subtitle: string;
  text: string;
}

export type MessageTone = 'whatsapp' | 'sms' | 'email';

export type GuidedStep = 'paste' | 'review' | 'resolve' | 'send';

export type LoadingStage = 'idle' | 'extracting' | 'verifying' | 'done';

export interface QuoteMatchRange {
  start: number;
  end: number;
}
