import { findQuoteRange } from '../engine/verifier';
import type {
  BackendAnalyzeMeta,
  BackendLabel,
  BackendQuestionSnapshot,
  BriefCategory,
  BriefExtractionResult,
  BriefItem,
  BriefMetrics,
  BriefStatus,
  CaughtHallucination,
  ContradictionItem,
  ExtractorMode,
  MergeReplyResult,
  ReplyConflictItem,
  ReplyMergeMode,
  ReplySentenceItem,
  ReplyUpdateProposal,
  TemporalRole,
  UnansweredQuestionItem,
} from '../types/brief';

export const DEFAULT_BACKEND_TIMEOUT_MS = 55_000;

export type ApiErrorCode =
  | 'VALIDATION'
  | 'RATE_LIMIT'
  | 'CONFIG_ERROR'
  | 'SERVER_ERROR'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'CANCELLED';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly canUseOfflineFallback: boolean;

  constructor(
    code: ApiErrorCode,
    message: string,
    options?: {
      status?: number;
      retryAfterSeconds?: number;
      canUseOfflineFallback?: boolean;
    }
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = options?.status;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.canUseOfflineFallback = options?.canUseOfflineFallback ?? false;
  }
}

interface BackendBriefItem {
  id: string;
  label: BackendLabel;
  category: string;
  text: string;
  quote: string | null;
  start_offset: number | null;
  end_offset: number | null;
  reason?: string;
  detail_keys?: string[];
  temporal_role?: TemporalRole | null;
  downgraded?: boolean;
  reply_quote?: string | null;
  confidence?: number;
}

interface BackendRejectedClaim {
  id: string;
  category: string;
  text: string;
  quote: string | null;
  error_codes: string[];
  reason: string;
  retry_attempts?: number;
}

interface BackendAnalyzeResponse {
  items: BackendBriefItem[];
  rejected_claims: BackendRejectedClaim[];
  questions: BackendQuestionSnapshot[];
  brief_fields?: Record<string, unknown>;
  checklist?: Array<unknown>;
  contradictions?: ContradictionItem[];
  metrics: {
    confidence_score: number;
    verified_quotes: number;
    total_proposed_quotes: number;
    readiness_score: number;
    confirmed_items: number;
    total_items: number;
    rejected_count?: number;
    retry_rounds?: number;
    contradiction_count?: number;
    quote_verification_rate?: number;
    readiness_band?: string;
  };
  messages?: {
    whatsapp: string;
    sms: string;
    email: string;
  } | null;
  guidance?: {
    stage_hint: string;
    next_action: string;
    must_ask_remaining: number;
    ready_to_send: boolean;
    priority_order: string[];
  } | null;
  meta?: BackendAnalyzeMeta;
  project_type?: string;
}

interface BackendMergeReplyResponse {
  sentences?: ReplySentenceItem[];
  proposed_updates: ReplyUpdateProposal[];
  unanswered_questions?: UnansweredQuestionItem[];
  conflicting_information?: ReplyConflictItem[];
  rejected_updates?: BackendRejectedClaim[];
  items?: BackendBriefItem[];
  mode?: 'llm' | 'rules_fallback' | 'mock';
  fallback_reason?: string | null;
}

/**
 * Resolves the API base URL.
 * - Explicit `VITE_API_BASE_URL` takes precedence.
 * - On localhost/127.0.0.1 dev servers (not port 8000), targets local FastAPI on port 8000.
 * - In deployed/production builds (e.g. Vercel with `/api/*` rewrites), returns `""` for same-origin `/api/*`.
 */
export function getApiBaseUrl(): string | null {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const { hostname, port } = window.location;
    if ((hostname === 'localhost' || hostname === '127.0.0.1') && port !== '8000') {
      return 'http://127.0.0.1:8000';
    }
    return '';
  }
  return null;
}

function mapCategory(backendCategory: string, status: BriefStatus): BriefCategory {
  const lower = backendCategory.toLowerCase();
  if (lower === 'scope' || lower === 'page' || lower === 'pages' || lower === 'platform' || lower === 'format' || lower === 'deliverable') {
    return 'Deliverables';
  }
  if (lower === 'feature' || lower === 'features' || lower === 'tooling') {
    return 'Features';
  }
  if (lower === 'budget' || lower === 'budget covers') {
    return 'Constraints';
  }
  if (lower === 'deadline' || lower === 'date' || lower === 'timeline' || lower === 'historical date' || lower === 'reference date' || lower === 'date format') {
    return 'Dates';
  }
  if (lower === 'content' || lower === 'client provides' || lower === 'content owner') {
    return 'Responsibilities';
  }
  if (lower === 'vague term' || lower === 'style') {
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

function mapBackendMetaMode(meta?: BackendAnalyzeMeta): ExtractorMode {
  if (!meta) return 'backend-mock';
  if (meta.mode === 'llm') return 'backend-llm';
  if (meta.mode === 'rules_fallback') return 'backend-rules-fallback';
  return 'backend-mock';
}

function mapReplyMode(mode?: 'llm' | 'rules_fallback' | 'mock'): ReplyMergeMode {
  if (mode === 'llm') return 'backend-llm';
  if (mode === 'rules_fallback') return 'backend-rules-fallback';
  return 'backend-mock';
}

export function toBackendItems(items: BriefItem[]): BackendBriefItem[] {
  return items.map((item) => ({
    id: item.id,
    label: mapStatusToBackendLabel(item.status),
    category: item.backend_category || item.category,
    text: item.value,
    quote: item.source_quote || null,
    start_offset: item.start_offset ?? null,
    end_offset: item.end_offset ?? null,
    reason: '',
    detail_keys: item.detail_keys ?? [],
    temporal_role: item.temporal_role ?? null,
    downgraded: Boolean(item.hallucination_caught),
    reply_quote: item.reply_quote ?? null,
    confidence: item.confidence ?? (item.status === 'confirmed' ? 0.95 : item.status === 'unclear' ? 0.5 : 0.0),
  }));
}

export function toBackendQuestions(items: BriefItem[]): BackendQuestionSnapshot[] {
  return items
    .filter((item) => item.status !== 'confirmed')
    .map((item) => ({
      id: item.question_id || `q-${item.id}`,
      priority: item.blocker_level === 'nice-to-ask' ? 'nice' : 'must',
      status: 'open',
      text:
        item.question ||
        (item.status === 'missing'
          ? `Could you confirm the details for "${item.label || item.category}"?`
          : `Could you clarify "${item.source_quote || item.value}"?`),
      linked_item_id: item.id,
      source_quote: item.source_quote || null,
      why: item.question_why ?? null,
    }));
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  let detail = '';
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body?.detail === 'string') {
      detail = body.detail;
    } else if (Array.isArray(body?.detail)) {
      detail = body.detail
        .map((err) => (typeof err?.msg === 'string' ? err.msg : ''))
        .filter(Boolean)
        .join('; ');
    }
  } catch {
    // Response may not be JSON (e.g., proxy HTML error page)
  }

  if (response.status === 400 || response.status === 422) {
    return new ApiError(
      'VALIDATION',
      detail || 'Please check your input text and try again.',
      { status: response.status, canUseOfflineFallback: false }
    );
  }

  if (response.status === 429) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const retryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : undefined;
    const waitHint =
      retryAfter && !Number.isNaN(retryAfter)
        ? ` Please wait ~${retryAfter}s and click Retry.`
        : ' Please wait a few seconds and click Retry.';
    return new ApiError(
      'RATE_LIMIT',
      `Rate limit reached (HTTP 429).${waitHint}`,
      {
        status: 429,
        retryAfterSeconds: Number.isNaN(retryAfter ?? Number.NaN) ? undefined : retryAfter,
        canUseOfflineFallback: true,
      }
    );
  }

  if (response.status === 503 || /LLM_API_KEY/i.test(detail)) {
    return new ApiError(
      'CONFIG_ERROR',
      detail || 'Server AI model is not configured (missing LLM_API_KEY).',
      { status: response.status, canUseOfflineFallback: true }
    );
  }

  return new ApiError(
    'SERVER_ERROR',
    detail || `Verification server error (HTTP ${response.status}). Your draft is preserved — click Retry.`,
    { status: response.status, canUseOfflineFallback: true }
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new ApiError('CANCELLED', 'Verification cancelled.', { canUseOfflineFallback: false });
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (externalSignal?.aborted && !timedOut) {
        throw new ApiError('CANCELLED', 'Verification cancelled.', { canUseOfflineFallback: false });
      }
      const secs = Math.round(timeoutMs / 1000);
      throw new ApiError(
        'TIMEOUT',
        `Verification timed out after ${secs}s (server may be cold-starting or model was slow). Your text is safe — click Retry.`,
        { canUseOfflineFallback: true }
      );
    }
    throw new ApiError(
      'NETWORK_ERROR',
      'Could not reach the verification backend. Ensure the API server is running or check your network, then click Retry.',
      { canUseOfflineFallback: true }
    );
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function analyzeViaBackend(
  text: string,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<BriefExtractionResult> {
  const baseUrl = getApiBaseUrl();
  if (baseUrl === null) {
    throw new ApiError(
      'NETWORK_ERROR',
      'No backend URL is available in this environment.',
      { canUseOfflineFallback: true }
    );
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_BACKEND_TIMEOUT_MS;
  const response = await fetchWithTimeout(
    `${baseUrl}/api/analyze`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    },
    timeoutMs,
    options?.signal
  );

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data = (await response.json()) as BackendAnalyzeResponse;
  const questionByItem = new Map<string, BackendQuestionSnapshot>();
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
      value: status === 'missing' ? 'To be confirmed' : raw.text,
      status,
      source_quote: raw.quote ?? '',
      start_offset: raw.start_offset,
      end_offset: raw.end_offset,
      edited_by_user: false,
      backend_category: raw.category,
      detail_keys: raw.detail_keys ?? [],
      temporal_role: raw.temporal_role ?? null,
      hallucination_caught: Boolean(raw.downgraded),
      blocker_level: linkedQ
        ? linkedQ.priority === 'must'
          ? 'must-ask'
          : 'nice-to-ask'
        : status === 'missing'
        ? 'must-ask'
        : 'nice-to-ask',
      question_id: linkedQ?.id,
      question: linkedQ?.text ?? (status === 'missing' ? raw.text : undefined),
      question_why: linkedQ?.why ?? null,
      checked: false,
      reply_quote: raw.reply_quote ?? undefined,
      confidence: raw.confidence,
    };
  });

  const caughtItems: CaughtHallucination[] = (data.rejected_claims ?? []).map((rej) => ({
    id: rej.id,
    label: rej.text,
    category: mapCategory(rej.category, 'missing'),
    rejectedQuote: rej.quote ?? '(no source quote provided)',
    errorCodes: rej.error_codes,
  }));

  const metrics: BriefMetrics = {
    confidenceScore: data.metrics.confidence_score,
    verifiedQuotes: data.metrics.verified_quotes,
    totalProposedQuotes: data.metrics.total_proposed_quotes,
    readinessScore: data.metrics.readiness_score,
    confirmedItems: data.metrics.confirmed_items,
    totalItems: data.metrics.total_items,
    rejectedCount: data.metrics.rejected_count,
    retryRounds: data.metrics.retry_rounds,
    contradictionCount: data.metrics.contradiction_count,
    quoteVerificationRate: data.metrics.quote_verification_rate,
    readinessBand: data.metrics.readiness_band,
  };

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
    questions: data.questions ?? [],
    meta: data.meta,
    extractorMode: mapBackendMetaMode(data.meta),
  };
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

const VAGUE_REPLY_RX = /\b(?:soon|asap|later|next\s+(?:week|month|tuesday|monday|wednesday|thursday|friday)|tomorrow|modern|clean|premium|fast|simple|flexible|not\s+sure|unsure|maybe|might|still\s+deciding|tbd|pending|tentative(?:ly)?|undecided)\b/i;
const REVISION_CUE_RX = /\b(?:not\s+[^.,;!?]+,\s*(?:make\s+it|it'?s|budget\s+is|actually)|instead\s+of|changed\s+(?:our|my)\s+mind|actually|make\s+it|switch(?:ing)?\s+to|replace|no\s+longer|cancel|drop|remove|rather\s+than)\b/i;
const HARD_DATE_RX = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}/i;
const MONEY_RX = /(?:\$|₹|€|£)\s?\d[\d,]*|\b\d[\d,]*\s?(?:USD|INR|EUR|GBP|dollars)\b/i;
const SPEED_RX = /\b\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|ms)\b/i;

export function mergeReplyOffline(
  items: BriefItem[],
  reply: string,
  questions?: BackendQuestionSnapshot[]
): MergeReplyResult {
  const sentences = splitSentencesOffline(reply);
  const proposals: ReplyUpdateProposal[] = [];
  const conflictingInfo: ReplyConflictItem[] = [];
  const matchedItemIds = new Set<string>();

  for (const item of items) {
    const isConfirmed = item.status === 'confirmed';
    const candidateSentences = isConfirmed
      ? sentences.filter((s) => REVISION_CUE_RX.test(s.text))
      : sentences;
    if (candidateSentences.length === 0) continue;

    const cat = (item.backend_category || item.category).toLowerCase();
    const labelLower = item.label.toLowerCase();
    let matched: { text: string; start: number; end: number } | undefined;

    if (cat.includes('date') || cat.includes('deadline') || labelLower.includes('deadline') || labelLower.includes('quickly') || labelLower.includes('soon')) {
      matched = candidateSentences.find((s) => HARD_DATE_RX.test(s.text));
      if (!matched) {
        matched = candidateSentences.find((s) => VAGUE_REPLY_RX.test(s.text));
      }
    } else if (cat.includes('budget') || (cat.includes('constraint') && labelLower.includes('budget'))) {
      matched = candidateSentences.find((s) => MONEY_RX.test(s.text) || /\b(?:includ|cover|separate|fees?|plan)\b/i.test(s.text));
    } else if (cat.includes('scope') || cat.includes('deliverable') || cat.includes('missing') || labelLower.includes('page') || labelLower.includes('sitemap')) {
      matched = candidateSentences.find((s) => /\b(?:home|about|contact|menu|shop|faq|pricing|blog|gallery|services|products?|pages?)\b/i.test(s.text));
    } else if (cat.includes('content') || cat.includes('responsibilit')) {
      matched = candidateSentences.find((s) => /\b(?:write|provide|supply|send|copy|photos|figma|assets|team)\b/i.test(s.text));
    } else if (cat.includes('vague') || labelLower.includes('fast') || labelLower.includes('modern') || labelLower.includes('clean') || labelLower.includes('premium')) {
      matched = candidateSentences.find((s) => SPEED_RX.test(s.text) || /\b(?:reference|example|like|under\s+\d|http|www\.|minimal|whitespace)\b/i.test(s.text));
    } else if (cat.includes('feature') || cat.includes('tooling')) {
      matched = candidateSentences.find((s) => /\b(?:stripe|recharge|skio|shopify|wordpress|login|checkout|booking|none)\b/i.test(s.text));
    } else if (cat.includes('definition of done')) {
      matched = candidateSentences.find((s) => /\b(?:approv|sign[- ]?off|accept|ready when|done when)\b/i.test(s.text));
    }

    if (!matched) continue;
    const verifiedRange = findQuoteRange(reply, matched.text);
    if (!verifiedRange) continue;

    const isStillVague =
      VAGUE_REPLY_RX.test(matched.text) && !HARD_DATE_RX.test(matched.text) && !SPEED_RX.test(matched.text);

    if (isConfirmed) {
      conflictingInfo.push({
        id: `offline-conflict-${item.id}`,
        item_id: item.id,
        category: item.backend_category || item.category,
        existing_value: item.value,
        existing_quote: item.source_quote || item.value,
        reply_quote: matched.text,
        explanation: `Reply revises or conflicts with confirmed ${item.label} ("${item.value}").`,
        is_explicit_revision: REVISION_CUE_RX.test(matched.text),
      });
    }

    matchedItemIds.add(item.id);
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
      verified: true,
      reason: isStillVague
        ? 'Reply still uses relative or subjective wording — kept as Unclear.'
        : 'Verified verbatim against client reply sentence (offline preview).',
    });
  }

  const openSnapshot = (questions ?? toBackendQuestions(items)).filter((q) => q.status === 'open');
  const unansweredQuestions: UnansweredQuestionItem[] = [];
  for (const q of openSnapshot) {
    if (q.linked_item_id && matchedItemIds.has(q.linked_item_id)) continue;
    unansweredQuestions.push({
      item_id: q.linked_item_id,
      question_id: q.id,
      category: q.why === 'Contradiction detected' ? 'Contradiction' : 'Open Question',
      question_text: q.text,
      priority: q.priority,
    });
  }

  return {
    sentences: sentences.map((s) => ({ text: s.text, start_offset: s.start, end_offset: s.end })),
    proposed_updates: proposals,
    unanswered_questions: unansweredQuestions,
    conflicting_information: conflictingInfo,
    rejected_count: 0,
    mode: 'offline-verifier',
  };
}

export async function mergeClientReply(
  items: BriefItem[],
  reply: string,
  options?: {
    questions?: BackendQuestionSnapshot[];
    timeoutMs?: number;
    signal?: AbortSignal;
  }
): Promise<MergeReplyResult> {
  const baseUrl = getApiBaseUrl();
  if (baseUrl === null) {
    throw new ApiError(
      'NETWORK_ERROR',
      'No backend URL is available in this environment.',
      { canUseOfflineFallback: true }
    );
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_BACKEND_TIMEOUT_MS;
  const questionsPayload = options?.questions ?? toBackendQuestions(items);

  const response = await fetchWithTimeout(
    `${baseUrl}/api/merge-reply`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: toBackendItems(items),
        questions: questionsPayload,
        reply,
      }),
    },
    timeoutMs,
    options?.signal
  );

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data = (await response.json()) as BackendMergeReplyResponse;
  return {
    sentences: data.sentences ?? [],
    proposed_updates: data.proposed_updates ?? [],
    unanswered_questions: data.unanswered_questions ?? [],
    conflicting_information: data.conflicting_information ?? [],
    rejected_count: data.rejected_updates?.length ?? 0,
    rejected_updates: data.rejected_updates ?? [],
    mode: mapReplyMode(data.mode),
    fallback_reason: data.fallback_reason ?? null,
  };
}
