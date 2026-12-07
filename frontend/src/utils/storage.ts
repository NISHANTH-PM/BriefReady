import type { BriefItem, ContradictionItem, VerificationSummary } from '../types/brief';

const STORAGE_KEY = 'briefready_verifier_draft_v2';

export interface PersistedDraft {
  sourceText: string;
  items: BriefItem[];
  verification: VerificationSummary | null;
  contradictions?: ContradictionItem[];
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
