import type { AnalyzeResponse } from '../types/api';
import type {
  BriefItem,
  ChangeHistoryEntry,
  ContradictionItem,
  ExtractorMode,
  VerificationSummary,
} from '../types/brief';

const STORAGE_KEY = 'briefready_verifier_draft_v2';

export interface PersistedDraft {
  sourceText: string;
  items: BriefItem[];
  verification: VerificationSummary | null;
  contradictions?: ContradictionItem[];
  extractorMode?: ExtractorMode;
  /**
   * Client-reply proposal decision history for this analysis. Optional for backward
   * compatibility: drafts saved before change history existed simply lack this field.
   */
  history?: ChangeHistoryEntry[];
  /**
   * The complete `/api/analyze` response for this analysis (Task 6).
   *
   * Persisted so a reload restores the backend-derived questions, checklist, brief fields,
   * contradictions, guidance, messages and metrics instead of silently falling back to
   * offline-derived views. Absent for offline-fallback drafts and for drafts saved before
   * this field existed.
   */
  backendApi?: AnalyzeResponse;
  updatedAt: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const isString = (value: unknown): value is string => typeof value === 'string';

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);

/** Optional evidence arrays: absent/null is fine, otherwise every entry must be a string. */
const isOptionalStringArray = (value: unknown): boolean =>
  value === null || value === undefined || isStringArray(value);

const isArrayOf = (value: unknown, check: (item: unknown) => boolean): boolean =>
  Array.isArray(value) && value.every(check);

/** Question statuses the client-questions UI has a badge config for. */
const QUESTION_STATUSES = new Set(['open', 'answered', 'dismissed']);

// The nested field checks below only cover the fields the UI actually reads from a restored
// response. Everything else in the backend payload is ignored, so the validator stays coupled
// to real consumers rather than to the full schema.

/** Verified item — consumed by contradiction sides (`label` is lowercased by StatusBadge). */
function isBackendItem(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isString(value.id) &&
    isString(value.label) &&
    isString(value.text) &&
    isString(value.category)
  );
}

/** Clarification question — `status` must be one the questions UI can render. */
function isQuestion(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isString(value.id) &&
    isString(value.text) &&
    isString(value.status) &&
    QUESTION_STATUSES.has(value.status)
  );
}

/** Checklist entry — `status` is uppercased for markdown export, so it must be a string. */
function isChecklistEntry(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isString(value.id) &&
    isString(value.text) &&
    isString(value.label) &&
    isString(value.category) &&
    isString(value.status) &&
    isBoolean(value.checked)
  );
}

/** Contradiction — `type` is `.replace`d and `item_ids`/`quotes` are iterated by the UI. */
function isContradiction(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isString(value.id) &&
    isString(value.type) &&
    isString(value.description) &&
    isStringArray(value.item_ids) &&
    isStringArray(value.quotes)
  );
}

function isBriefFieldValue(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isString(value.key) &&
    isString(value.label) &&
    isString(value.value) &&
    isBoolean(value.confirmed) &&
    isOptionalStringArray(value.quotes)
  );
}

function isBriefFieldMap(value: unknown): boolean {
  return isPlainObject(value) && Object.values(value).every(isBriefFieldValue);
}

/** Metrics — the six fields converted by `toBriefMetrics` must be real numbers. */
function isMetrics(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isFiniteNumber(value.confidence_score) &&
    isFiniteNumber(value.verified_quotes) &&
    isFiniteNumber(value.total_proposed_quotes) &&
    isFiniteNumber(value.readiness_score) &&
    isFiniteNumber(value.confirmed_items) &&
    isFiniteNumber(value.total_items)
  );
}

/** Client messages — the composer calls `.trim()` on the active channel's string. */
function isMessages(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  return isPlainObject(value) && isString(value.whatsapp) && isString(value.email);
}

/** Guidance — rendered directly; absent guidance is allowed (the UI shows nothing). */
function isGuidance(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  return (
    isPlainObject(value) &&
    isString(value.stage_hint) &&
    isString(value.next_action) &&
    isFiniteNumber(value.must_ask_remaining) &&
    isBoolean(value.ready_to_send) &&
    isStringArray(value.priority_order)
  );
}

/**
 * Validate a persisted `/api/analyze` response before restoring it (Task 6).
 *
 * A valid response is only ever produced by the backend contract, which guarantees every
 * field above is present with the right runtime type. So a value that fails a check is a
 * corrupted or hand-edited draft, not a real response, and the whole response is rejected
 * (`undefined`) — the app then takes the honest "no backend response" path (item-derived
 * views) instead of crashing on a malformed nested shape, fabricating missing backend data,
 * or presenting partial data as backend-verified. `rejected_claims` is not read by any
 * restored UI surface, so its elements are only checked for structural safety.
 */
export function normalizeBackendApi(raw: unknown): AnalyzeResponse | undefined {
  if (!isPlainObject(raw)) return undefined;

  const valid =
    isArrayOf(raw.items, isBackendItem) &&
    isArrayOf(raw.rejected_claims, isPlainObject) &&
    isArrayOf(raw.questions, isQuestion) &&
    isArrayOf(raw.checklist, isChecklistEntry) &&
    isArrayOf(raw.contradictions, isContradiction) &&
    isBriefFieldMap(raw.brief_fields) &&
    isMetrics(raw.metrics) &&
    isMessages(raw.messages) &&
    isGuidance(raw.guidance);

  return valid ? (raw as unknown as AnalyzeResponse) : undefined;
}

export function loadDraft(): PersistedDraft | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedDraft;
    if (typeof parsed.sourceText !== 'string' || !Array.isArray(parsed.items)) {
      return null;
    }
    // Drop a malformed persisted backend response instead of trusting its shape.
    return { ...parsed, backendApi: normalizeBackendApi(parsed.backendApi) };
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
