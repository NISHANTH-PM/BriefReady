import type {
  BackendAnalyzeMeta,
  BackendQuestionSnapshot,
  BriefItem,
  ChangeLogEntry,
  ContradictionItem,
  ExtractorMode,
  VerificationSummary,
} from '../types/brief';

export const DRAFT_STORAGE_KEY = 'briefready_verifier_draft_v2';

export interface PersistedDraft {
  sourceText: string;
  items: BriefItem[];
  verification: VerificationSummary | null;
  contradictions?: ContradictionItem[];
  questions?: BackendQuestionSnapshot[];
  meta?: BackendAnalyzeMeta;
  changeLog?: ChangeLogEntry[];
  extractorMode?: ExtractorMode;
  updatedAt: number;
}

const VALID_STATUSES = new Set(['confirmed', 'unclear', 'missing']);

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

function normalizeExtractorMode(raw: unknown): ExtractorMode {
  if (
    raw === 'backend-llm' ||
    raw === 'backend-rules-fallback' ||
    raw === 'backend-mock' ||
    raw === 'offline-fallback'
  ) {
    return raw;
  }
  return 'offline-fallback';
}

function isValidChangeLogEntry(entry: unknown): entry is ChangeLogEntry {
  if (!entry || typeof entry !== 'object') return false;
  const obj = entry as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    typeof obj.item_id === 'string' &&
    typeof obj.category === 'string' &&
    typeof obj.previous_label === 'string' &&
    VALID_STATUSES.has(obj.previous_label) &&
    typeof obj.new_label === 'string' &&
    VALID_STATUSES.has(obj.new_label) &&
    typeof obj.previous_value === 'string' &&
    typeof obj.new_value === 'string' &&
    typeof obj.reply_quote === 'string' &&
    typeof obj.timestamp === 'number'
  );
}

function isValidContradiction(c: unknown): c is ContradictionItem {
  if (!c || typeof c !== 'object') return false;
  const obj = c as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    typeof obj.type === 'string' &&
    typeof obj.description === 'string' &&
    Array.isArray(obj.item_ids) &&
    Array.isArray(obj.quotes)
  );
}

function isValidQuestionSnapshot(q: unknown): q is BackendQuestionSnapshot {
  if (!q || typeof q !== 'object') return false;
  const obj = q as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    (obj.priority === 'must' || obj.priority === 'nice') &&
    (obj.status === 'open' || obj.status === 'answered' || obj.status === 'dismissed') &&
    typeof obj.text === 'string'
  );
}

export function parseDraftJson(raw: string | null): PersistedDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.sourceText !== 'string' ||
      !Array.isArray(parsed.items)
    ) {
      return null;
    }

    const validItems = parsed.items.filter((item): item is BriefItem => {
      if (!item || typeof item !== 'object') return false;
      const obj = item as Record<string, unknown>;
      return (
        typeof obj.id === 'string' &&
        typeof obj.label === 'string' &&
        typeof obj.value === 'string' &&
        typeof obj.status === 'string' &&
        VALID_STATUSES.has(obj.status)
      );
    });

    if (validItems.length === 0 && parsed.items.length > 0) {
      return null;
    }

    return {
      sourceText: parsed.sourceText,
      items: validItems,
      verification:
        parsed.verification && typeof parsed.verification === 'object'
          ? (parsed.verification as VerificationSummary)
          : null,
      contradictions: Array.isArray(parsed.contradictions)
        ? parsed.contradictions.filter(isValidContradiction)
        : [],
      questions: Array.isArray(parsed.questions)
        ? parsed.questions.filter(isValidQuestionSnapshot)
        : [],
      meta:
        parsed.meta && typeof parsed.meta === 'object'
          ? (parsed.meta as BackendAnalyzeMeta)
          : undefined,
      changeLog: Array.isArray(parsed.changeLog)
        ? parsed.changeLog.filter(isValidChangeLogEntry)
        : [],
      extractorMode: normalizeExtractorMode(parsed.extractorMode),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function loadDraft(): PersistedDraft | null {
  const storage = getSafeLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const draft = parseDraftJson(raw);
    if (!draft) {
      clearDraft();
      return null;
    }
    return draft;
  } catch {
    clearDraft();
    return null;
  }
}

export function saveDraft(draft: PersistedDraft): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function clearDraft(): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Listens for cross-tab localStorage updates so multiple open tabs stay
 * synchronized without overwriting or crashing on malformed external payloads.
 */
export function subscribeToDraftChanges(
  onExternalChange: (draft: PersistedDraft | null) => void
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== DRAFT_STORAGE_KEY) return;
    if (event.key === null || event.newValue === null) {
      onExternalChange(null);
      return;
    }
    const parsed = parseDraftJson(event.newValue);
    onExternalChange(parsed);
  };

  window.addEventListener('storage', handleStorage);
  return () => window.removeEventListener('storage', handleStorage);
}
