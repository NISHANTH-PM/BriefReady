import { findQuoteRange } from '../engine/verifier';
import type {
  BackendLabel,
  BackendMessages,
  BriefCategory,
  BriefChecklistItem,
  BriefExtractionResult,
  BriefField,
  BriefGuidance,
  BriefItem,
  BriefMeta,
  BriefMetrics,
  BriefQuestion,
  BriefStatus,
  CaughtHallucination,
  ContradictionItem,
  MergeReplyResult,
  ReplyUpdateProposal,
} from '../types/brief';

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
  temporal_role?: ReplyUpdateProposal['temporal_role'];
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
}

type BackendQuestion = BriefQuestion;

interface BackendAnalyzeResponse {
  items: BackendBriefItem[];
  rejected_claims: BackendRejectedClaim[];
  questions: BackendQuestion[];
  brief_fields?: Record<string, BriefField>;
  checklist?: BriefChecklistItem[];
  contradictions?: ContradictionItem[];
  messages?: BackendMessages;
  guidance?: BriefGuidance;
  meta?: BriefMeta;
  project_type?: string;
  metrics: {
    confidence_score: number;
    verified_quotes: number;
    total_proposed_quotes: number;
    readiness_score: number;
    confirmed_items: number;
    total_items: number;
    quote_verification_rate?: number;
    readiness_band?: string;
  };
}

interface BackendMergeReplyResponse {
  proposed_updates: ReplyUpdateProposal[];
  rejected_updates?: BackendRejectedClaim[];
}

export function getApiBaseUrl(): string | null {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return 'http://127.0.0.1:8000';
  }
  return null;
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
    temporal_role: item.temporalRole ?? null,
    downgraded: Boolean(item.hallucination_caught),
    reply_quote: item.reply_quote ?? null,
  }));
}

export function mapBackendBriefItem(
  raw: BackendBriefItem,
  linkedQuestion?: BackendQuestion
): BriefItem {
  const status = mapLabelToStatus(raw.label);
  const category = mapCategory(raw.category, status);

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
    temporalRole: raw.temporal_role ?? null,
    hallucination_caught: Boolean(raw.downgraded),
    blocker_level: linkedQuestion
      ? linkedQuestion.priority === 'must'
        ? 'must-ask'
        : 'nice-to-ask'
      : status === 'missing'
      ? 'must-ask'
      : 'nice-to-ask',
    question: linkedQuestion?.text ?? (status === 'missing' ? raw.text : undefined),
    checked: false,
    confidence: typeof raw.confidence === 'number' ? raw.confidence : undefined,
  };
}

export function mapBackendAnalyzeResponse(data: BackendAnalyzeResponse): BriefExtractionResult {
  const questionByItem = new Map<string, BackendQuestion>();
  for (const question of data.questions ?? []) {
    if (question.linked_item_id && !questionByItem.has(question.linked_item_id)) {
      questionByItem.set(question.linked_item_id, question);
    }
  }

  const items: BriefItem[] = (data.items ?? []).map((raw) =>
    mapBackendBriefItem(raw, questionByItem.get(raw.id))
  );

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
    messages: data.messages,
    guidance: data.guidance,
    meta: data.meta,
    questions: data.questions ?? [],
    briefFields: data.brief_fields,
    checklist: data.checklist,
    projectType: data.project_type,
    extractorMode: 'backend-api',
  };
}

export interface BackendAnalyzeAttempt {
  result: BriefExtractionResult | null;
  fallbackNotice?: string;
}

export async function analyzeViaBackendDetailed(
  text: string,
  timeoutMs = 60000
): Promise<BackendAnalyzeAttempt> {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) return { result: null };

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const notice =
        response.status === 429
          ? 'Server rate limit reached (429) — using offline verifier.'
          : response.status >= 500
          ? `Server error (${response.status}) — using offline verifier.`
          : response.status === 400 || response.status === 422
          ? `Request rejected (${response.status}) — using offline verifier.`
          : `Backend unavailable (${response.status}) — using offline verifier.`;
      return { result: null, fallbackNotice: notice };
    }

    const data = (await response.json()) as BackendAnalyzeResponse;
    return { result: mapBackendAnalyzeResponse(data) };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      result: null,
      fallbackNotice: isAbort
        ? 'Backend timed out — using offline verifier.'
        : 'Backend unreachable — using offline verifier.',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function analyzeViaBackend(
  text: string,
  timeoutMs = 60000
): Promise<BriefExtractionResult | null> {
  const { result } = await analyzeViaBackendDetailed(text, timeoutMs);
  return result;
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

const VAGUE_REPLY_RX = /\b(?:soon|asap|later|next\s+(?:week|month|tuesday|monday|wednesday|thursday|friday)|tomorrow|modern|clean|premium|fast|simple|flexible)\b/i;
const HARD_DATE_RX = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}/i;
const MONEY_RX = /(?:\$|₹|€|£)\s?\d[\d,]*|\b\d[\d,]*\s?(?:USD|INR|EUR|GBP|dollars)\b/i;
const SPEED_RX = /\b\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|ms)\b/i;

function questionIdForItem(questions: BriefQuestion[], itemId: string): string | null {
  const linked = questions.filter(
    (question) => question.linked_item_id === itemId && question.status === 'open'
  );
  return linked.length === 1 ? linked[0].id : null;
}

function mergeReplyOffline(
  items: BriefItem[],
  questions: BriefQuestion[],
  reply: string
): MergeReplyResult {
  const sentences = splitSentencesOffline(reply);
  const proposals: ReplyUpdateProposal[] = [];

  for (const item of items) {
    if (item.status === 'confirmed') continue;
    const cat = (item.backend_category || item.category).toLowerCase();
    const labelLower = item.label.toLowerCase();
    let matched: { text: string; start: number; end: number } | undefined;

    if (cat.includes('date') || labelLower.includes('deadline') || labelLower.includes('quickly') || labelLower.includes('soon')) {
      matched = sentences.find((s) => HARD_DATE_RX.test(s.text));
      if (!matched) {
        matched = sentences.find((s) => VAGUE_REPLY_RX.test(s.text));
      }
    } else if (cat.includes('budget') || cat.includes('constraint') && labelLower.includes('budget')) {
      matched = sentences.find((s) => MONEY_RX.test(s.text) || /\b(?:includ|cover|separate|fees?|plan)\b/i.test(s.text));
    } else if (cat.includes('scope') || cat.includes('deliverable') || cat.includes('missing') || labelLower.includes('page') || labelLower.includes('sitemap')) {
      matched = sentences.find((s) => /\b(?:home|about|contact|menu|shop|faq|pricing|blog|gallery|services|products?|pages?)\b/i.test(s.text));
    } else if (cat.includes('content') || cat.includes('responsibilit')) {
      matched = sentences.find((s) => /\b(?:write|provide|supply|send|copy|photos|figma|assets|team)\b/i.test(s.text));
    } else if (cat.includes('vague') || labelLower.includes('fast') || labelLower.includes('modern') || labelLower.includes('clean') || labelLower.includes('premium')) {
      matched = sentences.find((s) => SPEED_RX.test(s.text) || /\b(?:reference|example|like|under\s+\d|http|www\.|minimal|whitespace)\b/i.test(s.text));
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
      temporal_role: item.temporalRole ?? null,
      source_question_id: questionIdForItem(questions, item.id),
      verified: true,
      reason: isStillVague
        ? 'Reply still uses relative or subjective wording — kept as Unclear.'
        : 'Verified verbatim against client reply sentence.',
    });
  }

  return {
    proposed_updates: proposals,
    rejected_count: 0,
    mode: 'offline-verifier',
  };
}

export async function mergeClientReply(
  items: BriefItem[],
  questions: BriefQuestion[],
  reply: string,
  timeoutMs = 60000
): Promise<MergeReplyResult> {
  const baseUrl = getApiBaseUrl();
  if (baseUrl) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${baseUrl}/api/merge-reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: toBackendItems(items), questions, reply }),
        signal: controller.signal,
      });
      if (response.ok) {
        const data = (await response.json()) as BackendMergeReplyResponse;
        return {
          proposed_updates: data.proposed_updates ?? [],
          rejected_count: data.rejected_updates?.length ?? 0,
          mode: 'backend-api',
        };
      }
    } catch {
      // Fall through to deterministic offline verifier
    } finally {
      window.clearTimeout(timer);
    }
  }

  return mergeReplyOffline(items, questions, reply);
}
