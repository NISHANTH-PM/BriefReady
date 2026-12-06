export type BriefStatus = 'confirmed' | 'unclear' | 'missing';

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
  edited_by_user: boolean;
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
}

export interface CaughtHallucination {
  id: string;
  label: string;
  category: BriefCategory;
  rejectedQuote: string;
}

export interface VerificationSummary {
  totalQuotesChecked: number;
  verifiedQuotesCount: number;
  hallucinationsCaught: number;
  caughtItems: CaughtHallucination[];
}

export interface BriefExtractionResult {
  items: BriefItem[];
  verification: VerificationSummary;
  extractorMode: 'mock-sample' | 'heuristic';
}

export interface SampleInput {
  id: 'vague-chat' | 'agency-email' | 'contradictory';
  title: string;
  subtitle: string;
  text: string;
}

export type MessageTone = 'whatsapp' | 'email';

export type LoadingStage = 'idle' | 'extracting' | 'verifying' | 'done';

export interface QuoteMatchRange {
  start: number;
  end: number;
}
