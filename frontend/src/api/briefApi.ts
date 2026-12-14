import { findQuoteRange } from '../engine/verifier';
import { replyTextFingerprint } from '../utils/changeHistory';
import type {
  AnalyzeResponse,
  BriefItem as ApiBriefItem,
  MergeReplyRequest,
  MergeReplyResponse,
  Metrics,
  QuestionItem,
} from '../types/api';
import type {
  ApiErrorKind,
  BackendLabel,
  BriefCategory,
  BriefExtractionResult,
  BriefItem,
  BriefMetrics,
  BriefStatus,
  CaughtHallucination,
  MergeReplyResult,
  ReplyUpdateProposal,
} from '../types/brief';

/**
 * Transport-level failure talking to the BriefReady API.
 * Callers can distinguish a timeout from an HTTP rejection without parsing messages.
 */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly detail?: string;

  constructor(kind: ApiErrorKind, message: string, options: { status?: number; detail?: string } = {}) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = options.status;
    this.detail = options.detail;
  }
}

/** Local backend used by `npm run dev`. */
export const DEV_API_BASE_URL = 'http://127.0.0.1:8000';

/**
 * Client-side deadline for `/api/analyze`.
 *
 * The backend gives the extraction/verification loop a soft budget of
 * `MAX_TIME_SECONDS` (default 40s) and only checks that budget between LLM calls, so a
 * request can legitimately overshoot it. Observed production p95 was ~24.4s for LLM calls
 * and ~31.2s during fallback/rate-limit conditions. 60s clears that worst case with
 * headroom while staying bounded, so a genuinely hung request still fails predictably.
 */
export const DEFAULT_ANALYZE_TIMEOUT_MS = 60000;

/**
 * Client-side deadline for `/api/merge-reply`.
 *
 * Merge-reply runs a single reply-extraction pass plus deterministic quote verification,
 * with no multi-round retry loop, so it is expected to finish sooner than a full analysis.
 * 45s covers the single LLM call (the state machine's own default budget is 25s) and cold
 * starts without letting a hung request block the modal indefinitely.
 *
 * This is a client-side bound only — no retries are added, so a merge is never duplicated.
 */
export const DEFAULT_MERGE_TIMEOUT_MS = 45000;

/**
 * Resolve which origin API requests should target.
 *
 * Resolution order:
 * 1. `VITE_API_BASE_URL` when set — an explicit override always wins. A trailing
 *    `/api` is stripped so both `https://host` and `https://host/api` work.
 * 2. `http://127.0.0.1:8000` on localhost / loopback hostnames (local development).
 * 3. `''` everywhere else, which produces same-origin requests (`/api/...`) handled
 *    by the Vercel rewrite. This is never "skip the backend".
 *
 * The result is always a string, so callers can no longer silently bypass the API.
 */
export function resolveApiBaseUrl(
  configured: string | undefined = import.meta.env.VITE_API_BASE_URL,
  hostname: string | undefined = typeof window !== 'undefined' ? window.location.hostname : undefined
): string {
  const trimmed = configured?.trim();
  if (trimmed) {
    const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
    if (withoutTrailingSlash === '' || withoutTrailingSlash === '.') {
      return '';
    }
    if (withoutTrailingSlash.toLowerCase().endsWith('/api')) {
      return withoutTrailingSlash.slice(0, -4).replace(/\/+$/, '');
    }
    return withoutTrailingSlash;
  }

  if (!hostname) {
    // No browser context (SSR, unit tests): behave like a same-origin deployment.
    return '';
  }

  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
    return DEV_API_BASE_URL;
  }

  return '';
}

export function getApiBaseUrl(): string {
  return resolveApiBaseUrl();
}

/** Join a resolved base URL with an API path. An empty base yields a relative URL. */
export function buildApiUrl(path: string, baseUrl: string = getApiBaseUrl()): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${suffix}`;
}

interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
}

async function readErrorDetail(response: Response): Promise<string | undefined> {
  try {
    const body = await response.text();
    if (!body) return undefined;
    try {
      const parsed = JSON.parse(body) as { detail?: unknown; message?: unknown };
      const raw = parsed.detail ?? parsed.message;
      if (typeof raw === 'string') return raw;
      if (raw) return JSON.stringify(raw);
    } catch {
      // Not JSON — fall through and use the raw text.
    }
    return body.slice(0, 300);
  } catch {
    return undefined;
  }
}

async function toHttpError(response: Response): Promise<ApiError> {
  const detail = await readErrorDetail(response);

  if (response.status === 429) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const retryAfter = Number(retryAfterHeader);
    const wait = Number.isFinite(retryAfter) && retryAfter > 0
      ? ` Try again in ${Math.ceil(retryAfter)}s.`
      : ' Please wait a moment and try again.';
    return new ApiError('http', `The API is rate limiting requests (HTTP 429).${wait}`, {
      status: 429,
      detail,
    });
  }

  if (response.status === 400) {
    return new ApiError(
      'http',
      detail ? `The API rejected the request (HTTP 400): ${detail}` : 'The API rejected the request (HTTP 400).',
      { status: 400, detail }
    );
  }

  const statusLine = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
  return new ApiError(
    'http',
    detail ? `The API failed with ${statusLine}: ${detail}` : `The API failed with ${statusLine}.`,
    { status: response.status, detail }
  );
}

/**
 * Perform a JSON request against the API with a bounded timeout and typed failures.
 * Throws `ApiError` for timeouts, caller aborts, network failures, HTTP errors and invalid
 * bodies.
 *
 * The timeout aborts the fetch, so the browser stops waiting; it does not prove the server
 * stopped working. Callers must not retry non-idempotent operations after a timeout. An
 * optional `signal` lets a component cancel an in-flight request (the timeout still applies).
 */
export async function requestApi<T>(url: string, options: ApiRequestOptions = {}): Promise<T> {
  const { timeoutMs = DEFAULT_ANALYZE_TIMEOUT_MS, signal: callerSignal, ...init } = options;
  const controller = new AbortController();
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }
  // A signal that was already aborted must never reach the network (some environments
  // resolve an already-aborted request instead of rejecting it).
  if (callerSignal?.aborted) {
    globalThis.clearTimeout(timer);
    throw new ApiError('aborted', 'The request was cancelled before the API responded.');
  }

  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal });
  } catch {
    // A caller cancellation is not a transport fault and must not trigger offline fallback.
    if (callerSignal?.aborted) {
      throw new ApiError('aborted', 'The request was cancelled before the API responded.');
    }
    if (timedOut) {
      const timeoutLabel = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`;
      throw new ApiError(
        'timeout',
        `The API did not respond within ${timeoutLabel}. It may still be processing on the server — the request was not retried automatically.`
      );
    }
    throw new ApiError(
      'network',
      'Could not reach the BriefReady API. Check your connection or that the API deployment is running.'
    );
  } finally {
    globalThis.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', forwardAbort);
  }

  if (!response.ok) {
    throw await toHttpError(response);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError('invalid-response', 'The API returned a response that was not valid JSON.', {
      status: response.status,
    });
  }
}

function mapCategory(backendCategory: string, status: BriefStatus): BriefCategory {
  const lower = backendCategory.toLowerCase();
  if (lower === 'scope' || lower === 'page' || lower === 'pages' || lower === 'platform') {
    return 'Deliverables';
  }
  if (lower === 'feature' || lower === 'features' || lower === 'tooling') {
    return 'Features';
  }
  if (lower === 'budget' || lower === 'budget covers') {
    return 'Constraints';
  }
  if (lower === 'deadline' || lower === 'date' || lower === 'timeline') {
    return 'Dates';
  }
  if (lower === 'content' || lower === 'client provides' || lower === 'content owner') {
    return 'Responsibilities';
  }
  if (lower === 'vague term') {
    return 'Vague Terms';
  }
  if (lower === 'definition of done') {
    return status === 'missing' ? 'Missing Decisions' : 'Constraints';
  }
  return status === 'missing' ? 'Missing Decisions' : 'Deliverables';
}

function mapLabelToStatus(label: BackendLabel): BriefStatus {
  if (label === 'Confirmed') return 'confirmed';
  if (label === 'Unclear') return 'unclear';
  return 'missing';
}

export function mapStatusToBackendLabel(status: BriefStatus): BackendLabel {
  if (status === 'confirmed') return 'Confirmed';
  if (status === 'unclear') return 'Unclear';
  return 'Missing';
}

/**
 * Convert editable UI items into the backend merge-request item contract.
 *
 * `text` must be the *original* source text, never the editable display `value`: users can
 * edit `value` in the Draft Brief tab, and sending that back as the item text would compare
 * a client reply against a rewritten (non-source) claim. IDs, source quotes and offsets are
 * the immutable provenance the backend verifies and returns, so they are passed through as-is.
 */
export function toBackendItems(items: BriefItem[]): ApiBriefItem[] {
  return items.map((item) => ({
    id: item.id,
    label: mapStatusToBackendLabel(item.status),
    category: item.backend_category || item.category,
    text: item.original_text ?? item.value,
    quote: item.source_quote || null,
    start_offset: item.start_offset ?? null,
    end_offset: item.end_offset ?? null,
    reason: '',
    detail_keys: item.detail_keys ?? [],
    temporal_role: item.temporal_role ?? null,
    downgraded: Boolean(item.hallucination_caught),
    reply_quote: item.reply_quote ?? null,
    confidence: 1,
  }));
}

function assertAnalyzeResponse(data: unknown): asserts data is AnalyzeResponse {
  const candidate = data as Partial<AnalyzeResponse> | null;
  if (!candidate || typeof candidate !== 'object' || !Array.isArray(candidate.items)) {
    throw new ApiError('invalid-response', 'The API response did not include an items array.');
  }

  const metrics = candidate.metrics as unknown as Record<string, unknown> | undefined;
  if (!metrics || typeof metrics !== 'object') {
    throw new ApiError('invalid-response', 'The API response did not include verification metrics.');
  }

  const requiredMetrics = [
    'confidence_score',
    'verified_quotes',
    'total_proposed_quotes',
    'readiness_score',
    'confirmed_items',
    'total_items',
  ] as const;
  const missingMetric = requiredMetrics.find((key) => typeof metrics[key] !== 'number');
  if (missingMetric) {
    throw new ApiError(
      'invalid-response',
      `The API response was missing the "${missingMetric}" metric. The backend and frontend contracts may have drifted.`
    );
  }
}

function assertMergeReplyResponse(
  data: unknown,
  items: BriefItem[],
  reply: string,
  questions: QuestionItem[]
): asserts data is MergeReplyResponse {
  if (!data || typeof data !== 'object') invalidMergeReplyResponse();
  const candidate = data as Partial<MergeReplyResponse>;
  if (
    !Array.isArray(candidate.sentences) ||
    !Array.isArray(candidate.proposed_updates) ||
    !Array.isArray(candidate.rejected_updates) ||
    !Array.isArray(candidate.items)
  ) {
    invalidMergeReplyResponse();
  }
  const sentences = candidate.sentences;
  const proposals = candidate.proposed_updates;
  const rejectedUpdates = candidate.rejected_updates;

  const itemById = new Map(items.map((item) => [item.id, item]));
  const questionById = new Map(questions.map((question) => [question.id, question]));
  const labels = new Set<BackendLabel>(['Confirmed', 'Unclear', 'Missing']);
  const temporalRoles = new Set(['commitment', 'reference', 'format', 'historical', 'other']);

  for (const sentence of sentences) {
    if (
      !sentence ||
      typeof sentence.text !== 'string' ||
      !Number.isInteger(sentence.start_offset) ||
      !Number.isInteger(sentence.end_offset) ||
      findQuoteRange(reply, sentence.text) === null ||
      sentence.start_offset < 0 ||
      sentence.end_offset <= sentence.start_offset
    ) {
      invalidMergeReplyResponse();
    }
  }

  for (const proposal of proposals) {
    if (!proposal || typeof proposal !== 'object') invalidMergeReplyResponse();
    const item = itemById.get(proposal.item_id);
    if (
      !item ||
      item.status === 'confirmed' ||
      !labels.has(proposal.current_label) ||
      !labels.has(proposal.proposed_label) ||
      proposal.current_label !== mapStatusToBackendLabel(item.status) ||
      proposal.category !== (item.backend_category || item.category) ||
      proposal.current_text !== (item.original_text ?? item.value) ||
      typeof proposal.proposed_text !== 'string' ||
      typeof proposal.reply_quote !== 'string' ||
      !proposal.reply_quote.trim() ||
      findQuoteRange(reply, proposal.reply_quote) === null ||
      !Number.isInteger(proposal.start_offset) ||
      !Number.isInteger(proposal.end_offset) ||
      proposal.start_offset < 0 ||
      proposal.end_offset <= proposal.start_offset ||
      proposal.verified !== true ||
      typeof proposal.reason !== 'string' ||
      (proposal.temporal_role !== null && !temporalRoles.has(proposal.temporal_role)) ||
      (proposal.source_question_id !== null &&
        (!questionById.has(proposal.source_question_id) ||
          questionById.get(proposal.source_question_id)?.status !== 'open' ||
          questionById.get(proposal.source_question_id)?.linked_item_id !== proposal.item_id))
    ) {
      invalidMergeReplyResponse();
    }
  }

  for (const rejected of rejectedUpdates) {
    if (
      !rejected ||
      typeof rejected.id !== 'string' ||
      typeof rejected.category !== 'string' ||
      typeof rejected.text !== 'string' ||
      (rejected.quote !== null && typeof rejected.quote !== 'string') ||
      !Array.isArray(rejected.error_codes) ||
      typeof rejected.reason !== 'string' ||
      !Number.isInteger(rejected.retry_attempts)
    ) {
      invalidMergeReplyResponse();
    }
  }
}

function invalidMergeReplyResponse(): never {
  throw new ApiError(
    'invalid-response',
    'The API response did not match the /api/merge-reply contract.'
  );
}

/** Map the backend metrics contract onto the camelCase UI metrics model. */
export function toBriefMetrics(metrics: Metrics): BriefMetrics {
  return {
    confidenceScore: metrics.confidence_score,
    verifiedQuotes: metrics.verified_quotes,
    totalProposedQuotes: metrics.total_proposed_quotes,
    readinessScore: metrics.readiness_score,
    confirmedItems: metrics.confirmed_items,
    totalItems: metrics.total_items,
  };
}

/**
 * Adapter/view-model layer: translate a complete backend `/api/analyze` response into the
 * shape existing components already expect, while preserving the untouched response on
 * `api` as the single source of truth.
 *
 * The backend already computes authoritative `metrics`, `brief_fields`, `checklist`,
 * `messages`, `guidance`, `questions` and `rejected_claims`; this adapter never rebuilds
 * them from the flattened items. Components can keep consuming `items`/`verification`
 * unchanged during the UI migration.
 */
export function mapAnalyzeResponseToView(data: AnalyzeResponse): BriefExtractionResult {
  const questionByItem = new Map<string, QuestionItem>();
  for (const q of data.questions ?? []) {
    if (q.linked_item_id && !questionByItem.has(q.linked_item_id)) {
      questionByItem.set(q.linked_item_id, q);
    }
  }

  const items: BriefItem[] = (data.items ?? []).map((raw) => {
    const status = mapLabelToStatus(raw.label);
    const category = mapCategory(raw.category, status);
    const linkedQ = questionByItem.get(raw.id);

    return {
      id: raw.id,
      category,
      label: raw.category,
      // A missing item keeps the backend's specific gap statement ("... is not specified")
      // rather than a generic placeholder. Two distinct gaps (e.g. Scope and Platform, which
      // both map to the Deliverables category) therefore stay distinguishable instead of
      // rendering as identical duplicate "To be confirmed" requirement rows. Nothing is
      // invented: the text is the backend's own verified description of what is absent.
      value: raw.text,
      // Preserve the backend's original text separately from the editable display value so
      // merge requests never lose the real source claim after a user edits the item.
      original_text: raw.text,
      status,
      source_quote: raw.quote ?? '',
      start_offset: raw.start_offset,
      end_offset: raw.end_offset,
      edited_by_user: false,
      backend_category: raw.category,
      detail_keys: raw.detail_keys ?? [],
      temporal_role: raw.temporal_role,
      hallucination_caught: Boolean(raw.downgraded),
      blocker_level: linkedQ
        ? linkedQ.priority === 'must'
          ? 'must-ask'
          : 'nice-to-ask'
        : status === 'missing'
        ? 'must-ask'
        : 'nice-to-ask',
      question: linkedQ?.text ?? (status === 'missing' ? raw.text : undefined),
      checked: false,
    };
  });

  const caughtItems: CaughtHallucination[] = (data.rejected_claims ?? []).map((rej) => ({
    id: rej.id,
    label: rej.text,
    category: mapCategory(rej.category, 'missing'),
    rejectedQuote: rej.quote ?? '(no source quote provided)',
    errorCodes: rej.error_codes,
  }));

  // The backend metrics are authoritative: map them verbatim instead of recomputing.
  const metrics: BriefMetrics = toBriefMetrics(data.metrics);

  return {
    items,
    verification: {
      totalQuotesChecked: metrics.totalProposedQuotes,
      verifiedQuotesCount: metrics.verifiedQuotes,
      hallucinationsCaught: caughtItems.length,
      caughtItems,
    },
    contradictions: data.contradictions ?? [],
    metrics,
    extractorMode: 'backend-api',
    api: data,
  };
}

/**
 * Call POST /api/analyze, validate the envelope, and adapt the verified backend response
 * into the UI view model (see {@link mapAnalyzeResponseToView}).
 * Throws `ApiError` when the backend is unreachable, slow, rejecting or malformed;
 * the caller decides whether a local fallback is acceptable.
 */
export async function analyzeViaBackend(
  text: string,
  timeoutMs = DEFAULT_ANALYZE_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<BriefExtractionResult> {
  const data = await requestApi<AnalyzeResponse>(buildApiUrl('/api/analyze'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    timeoutMs,
    signal,
  });
  assertAnalyzeResponse(data);
  return mapAnalyzeResponseToView(data);
}

function splitSentencesOffline(reply: string): Array<{ text: string; start: number; end: number }> {
  const results: Array<{ text: string; start: number; end: number }> = [];
  const rx = /(?:[^.!?\n]|\.(?!\s|$))+[.!?]?/g;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(reply)) !== null) {
    const raw = match[0];
    const trimmed = raw.trim();
    if (trimmed.length <= 2) continue;
    const leadingWs = raw.length - raw.trimStart().length;
    const start = match.index + leadingWs;
    results.push({ text: trimmed, start, end: start + trimmed.length });
  }
  return results;
}

const VAGUE_REPLY_RX = /\b(?:soon|asap|later|next\s+(?:week|month|tuesday|monday|wednesday|thursday|friday)|(?:within|in)\s+(?:(?:the|next)\s+)*(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+business\s+days?|tomorrow|modern|clean|premium|fast|simple|flexible)\b/i;
const OFFLINE_VAGUE_TERM_RX = /\b(?:fast|faster|quick|quickly|soon|speedy|responsive|modern|clean|premium|simple|flexible)\b/i;
const HARD_DATE_RX = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}/i;
const MONEY_RX = /(?:\$|₹|€|£)\s?\d[\d,]*|\b\d[\d,]*\s?(?:USD|INR|EUR|GBP|dollars)\b/i;
const SPEED_RX = /\b\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|ms)\b/i;

function temporalEvent(text: string): string | null {
  if (/\b(?:kick[\s-]?off|start(?:ing)?|begin(?:ning)?|commence)\b/i.test(text)) return 'kickoff';
  if (/\b(?:launch|go[-\s]?live)\b/i.test(text)) return 'launch';
  if (/\b(?:figma|asset|files?|photos?|copy|content)\b/i.test(text)) return 'assets';
  if (/\b(?:draft|first\s+version)\b/i.test(text)) return 'draft';
  return null;
}

function isRelevantOfflineDate(
  item: BriefItem,
  sentence: string,
  questions: QuestionItem[]
): boolean {
  const linkedQuestions = questions.filter(
    (question) => question.status === 'open' && question.linked_item_id === item.id
  );
  const itemEvent = linkedQuestions
    .map((question) => temporalEvent(question.text))
    .find((event) => event !== null) ?? temporalEvent(`${item.label} ${item.value}`);
  const replyEvent = temporalEvent(sentence);
  return !itemEvent || !replyEvent || itemEvent === replyEvent;
}

function isRelevantOfflineVague(item: BriefItem, sentence: string): boolean {
  const context = [
    item.label,
    item.question ?? '',
    item.source_quote,
    item.original_text ?? item.value,
  ].join(' ');
  const term = context.match(OFFLINE_VAGUE_TERM_RX)?.[0];
  if (!term) return false;
  if (/^(?:fast|faster|quick|quickly|speedy|responsive)$/i.test(term) && SPEED_RX.test(sentence)) {
    return true;
  }
  return new RegExp(`\\b${term}\\b`, 'i').test(sentence);
}

function mergeReplyOffline(
  items: BriefItem[],
  reply: string,
  questions: QuestionItem[]
): MergeReplyResult {
  const sentences = splitSentencesOffline(reply);
  const proposals: ReplyUpdateProposal[] = [];
  // Fingerprint the complete reply so proposals from this session are identified distinctly
  // from a different session that happens to quote the same sentence.
  const reply_fingerprint = replyTextFingerprint(reply);

  for (const item of items) {
    if (item.status === 'confirmed') continue;
    const cat = (item.backend_category || item.category).toLowerCase();
    const labelLower = item.label.toLowerCase();
    let matched: { text: string; start: number; end: number } | undefined;

    if (cat.includes('date') || labelLower.includes('deadline') || labelLower.includes('quickly') || labelLower.includes('soon')) {
      matched = sentences.find(
        (s) =>
          HARD_DATE_RX.test(s.text) &&
          isRelevantOfflineDate(item, s.text, questions)
      );
      if (!matched) {
        matched = sentences.find(
          (s) =>
            VAGUE_REPLY_RX.test(s.text) &&
            isRelevantOfflineDate(item, s.text, questions)
        );
      }
    } else if (cat.includes('budget') || cat.includes('constraint') && labelLower.includes('budget')) {
      matched = sentences.find((s) => MONEY_RX.test(s.text) || /\b(?:includ|cover|separate|fees?|plan)\b/i.test(s.text));
    } else if (cat.includes('scope') || cat.includes('deliverable') || cat.includes('missing') || labelLower.includes('page') || labelLower.includes('sitemap')) {
      matched = sentences.find((s) => /\b(?:home|about|contact|menu|shop|faq|pricing|blog|gallery|services|products?|pages?)\b/i.test(s.text));
    } else if (cat.includes('content') || cat.includes('responsibilit')) {
      matched = sentences.find((s) => /\b(?:write|provide|supply|send|copy|photos|figma|assets|team)\b/i.test(s.text));
    } else if (cat.includes('vague') || labelLower.includes('fast') || labelLower.includes('modern') || labelLower.includes('clean') || labelLower.includes('premium')) {
      matched = sentences.find((s) => isRelevantOfflineVague(item, s.text));
    } else if (cat.includes('feature') || cat.includes('tooling')) {
      matched = sentences.find((s) => /\b(?:stripe|recharge|skio|shopify|wordpress|login|checkout|booking|none)\b/i.test(s.text));
    }

    if (!matched) continue;
    const verifiedRange = findQuoteRange(reply, matched.text);
    if (!verifiedRange) continue;

    const isStillVague =
      VAGUE_REPLY_RX.test(matched.text) && !HARD_DATE_RX.test(matched.text) && !SPEED_RX.test(matched.text);

    proposals.push({
      item_id: item.id,
      category: item.backend_category || item.category,
      current_label: mapStatusToBackendLabel(item.status),
      proposed_label: isStillVague ? 'Unclear' : 'Confirmed',
      current_text: item.value,
      proposed_text: matched.text,
      reply_quote: matched.text,
      start_offset: matched.start,
      end_offset: matched.end,
      reply_fingerprint,
      verified: true,
      reason: isStillVague
        ? 'Reply still uses relative or subjective wording — kept as Unclear.'
        : 'Verified verbatim against client reply sentence.',
    });
  }

  return {
    proposed_updates: proposals,
    rejected_updates: [],
    rejected_count: 0,
    sentences: sentences.map((s) => ({ text: s.text, start_offset: s.start, end_offset: s.end })),
    items: [],
    mode: 'offline-verifier',
  };
}

export async function mergeClientReply(
  items: BriefItem[],
  reply: string,
  questions: QuestionItem[] = [],
  timeoutMs = DEFAULT_MERGE_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<MergeReplyResult> {
  const payload: MergeReplyRequest = {
    items: toBackendItems(items),
    questions,
    reply,
  };

  try {
    const data = await requestApi<MergeReplyResponse>(buildApiUrl('/api/merge-reply'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs,
      signal,
    });
    assertMergeReplyResponse(data, items, reply, questions);
    const rejectedUpdates = data.rejected_updates ?? [];
    // Tag every proposal with a fingerprint of the complete reply it was verified against, so
    // history entries from different reply sessions (which may quote the same sentence) stay
    // distinct. Computed from the request's full reply text, not a single sentence.
    const reply_fingerprint = replyTextFingerprint(reply);
    return {
      // Proposed updates stay proposals: nothing here is applied to the brief. Acceptance is
      // an explicit, per-proposal user action in the reply merger UI.
      proposed_updates: (data.proposed_updates ?? []).map((proposal) => ({
        ...proposal,
        reply_fingerprint,
      })),
      // Rejections and their reasons are preserved, never silently dropped.
      rejected_updates: rejectedUpdates,
      rejected_count: rejectedUpdates.length,
      sentences: data.sentences ?? [],
      // The backend returns its own deep copy of the items, unchanged; keep them for
      // provenance. Original source evidence is never overwritten by reply evidence.
      items: data.items ?? [],
      mode: 'backend-api',
    };
  } catch (error) {
    // A request the API itself refused (bad payload, rate limit) must surface as an error:
    // serving offline results would answer a different question than the user asked. This
    // mirrors `extractor.ts` (`isRejectedRequest`).
    if (
      error instanceof ApiError &&
      error.kind === 'http' &&
      (error.status === 400 || error.status === 429)
    ) {
      throw error;
    }
    // A timeout or caller abort means the outcome is unknown: the backend may still be
    // processing the reply. Generating offline proposals here would present a different
    // engine's answer as if the request had simply failed, so surface it instead.
    if (error instanceof ApiError && (error.kind === 'timeout' || error.kind === 'aborted')) {
      throw error;
    }
    if (error instanceof ApiError && error.kind === 'invalid-response') {
      throw error;
    }
    // Only transport loss and server-side failures keep the existing offline fallback.
    if (
      error instanceof ApiError &&
      (error.kind === 'network' || (error.kind === 'http' && (error.status ?? 0) >= 500))
    ) {
      return mergeReplyOffline(items, reply, questions);
    }
    throw error;
  }
}
