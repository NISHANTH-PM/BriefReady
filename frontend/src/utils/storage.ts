import type {
  BackendMessages,
  BriefChecklistItem,
  BriefField,
  BriefGuidance,
  BriefItem,
  BriefMeta,
  BriefQuestion,
  ContradictionItem,
  VerificationSummary,
} from '../types/brief';

const STORAGE_KEY = 'briefready_verifier_draft_v2';
const TOUR_STORAGE_KEY = 'briefready_tour_dismissed_v1';

export interface PersistedDraft {
  sourceText: string;
  items: BriefItem[];
  verification: VerificationSummary | null;
  contradictions?: ContradictionItem[];
  messages?: BackendMessages;
  guidance?: BriefGuidance;
  meta?: BriefMeta;
  questions?: BriefQuestion[];
  briefFields?: Record<string, BriefField>;
  checklist?: BriefChecklistItem[];
  projectType?: string;
  extractorMode?: 'backend-api' | 'mock-sample' | 'heuristic';
  updatedAt: number;
}

export function loadDraft(): PersistedDraft | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedDraft;
    if (typeof parsed.sourceText !== 'string' || !Array.isArray(parsed.items)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveDraft(draft: PersistedDraft): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function clearDraft(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadTourDismissed(): boolean {
  try {
    return window.localStorage.getItem(TOUR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveTourDismissed(dismissed: boolean): void {
  try {
    window.localStorage.setItem(TOUR_STORAGE_KEY, dismissed ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}
