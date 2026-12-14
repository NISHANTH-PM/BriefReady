import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeViaBackend,
  mapAnalyzeResponseToView,
  toBriefMetrics,
} from './briefApi';
import { extractBrief } from '../engine/extractor';
import type { AnalyzeResponse } from '../types/api';

/**
 * A complete, contract-accurate generation of what POST /api/analyze returns for a
 * website brief with one confirmed item, one missing item, one rejected claim, one
 * contradiction, and fully populated brief_fields/checklist/messages/guidance/meta.
 */
const FULL_RESPONSE: AnalyzeResponse = {
  items: [
    {
      id: 'i-deadline',
      label: 'Confirmed',
      category: 'Deadline',
      text: 'October 18',
      quote: 'target launch is October 18',
      start_offset: 120,
      end_offset: 148,
      reason: '',
      detail_keys: ['deadline'],
      temporal_role: 'commitment',
      downgraded: false,
      reply_quote: null,
      confidence: 1.0,
    },
    {
      id: 'missing-budget',
      label: 'Missing',
      category: 'Budget',
      text: 'No project budget or cap is stated',
      quote: null,
      start_offset: null,
      end_offset: null,
      reason: 'Not stated in the client request.',
      detail_keys: ['budget'],
      temporal_role: null,
      downgraded: false,
      reply_quote: null,
      confidence: 0.0,
    },
  ],
  rejected_claims: [
    {
      id: 'rej-stripe',
      category: 'Feature',
      text: 'Stripe checkout integration',
      quote: 'Stripe checkout integration',
      error_codes: ['QUOTE_NOT_FOUND'],
      reason: 'Quote not found verbatim in the source text.',
      retry_attempts: 1,
    },
  ],
  questions: [
    {
      id: 'q-missing-budget',
      priority: 'must',
      status: 'open',
      text: 'What is the approved budget range or cap for this website?',
      linked_item_id: 'missing-budget',
      source_quote: null,
      why: 'Not stated in the client request',
    },
  ],
  brief_fields: {
    deadline: {
      key: 'deadline',
      label: 'Deadline',
      value: 'October 18',
      confirmed: true,
      linked_item_ids: ['i-deadline'],
      quotes: ['target launch is October 18'],
    },
    budget: {
      key: 'budget',
      label: 'Budget',
      value: 'To be confirmed',
      confirmed: false,
      linked_item_ids: [],
      quotes: [],
    },
  },
  checklist: [
    {
      id: 'check-deadline',
      key: 'deadline',
      label: 'Deadline',
      category: 'Deadline',
      status: 'confirmed',
      checked: false,
      text: 'October 18',
      quote: 'target launch is October 18',
      linked_item_id: 'i-deadline',
    },
    {
      id: 'check-budget',
      key: 'budget',
      label: 'Budget',
      category: 'Budget',
      status: 'missing',
      checked: false,
      text: 'No project budget or cap is stated',
      quote: null,
      linked_item_id: 'missing-budget',
    },
  ],
  contradictions: [
    {
      id: 'contradiction-scope-complexity',
      type: 'scope_complexity_mismatch',
      description:
        'Contradiction: client requested "super simple" scope alongside 5 distinct features.',
      item_ids: ['i-deadline', 'missing-budget'],
      quotes: ['super simple', 'multi-vendor dashboards'],
    },
  ],
  metrics: {
    confidence_score: 92.5,
    verified_quotes: 1,
    total_proposed_quotes: 2,
    readiness_score: 50,
    confirmed_items: 1,
    total_items: 2,
    rejected_count: 1,
    retry_rounds: 1,
    contradiction_count: 1,
    quote_verification_rate: 0.5,
    readiness_band: 'almost_ready',
  },
  messages: {
    whatsapp: 'Hi! Confirmed so far:\n- October 18',
    sms: 'Thanks for the website brief (1 confirmed).',
    email: 'Subject: Quick confirmation on your website brief',
  },
  guidance: {
    stage_hint: 'resolve_contradictions',
    next_action: 'Resolve 1 contradiction(s) and 1 must-ask item(s) before sending.',
    must_ask_remaining: 1,
    ready_to_send: false,
    priority_order: ['missing-budget'],
  },
  meta: {
    mode: 'mock',
    provider: 'mock',
    extractor_model: '',
    checker_model: '',
    fallback_reason: null,
    project_type: 'website',
    validation_diagnostics: [],
    rules_supplemented: false,
    rules_fallback_used: false,
  },
  project_type: 'website',
};

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

function stubAnalyze(payload: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(payload)));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('analyzeViaBackend preserves the complete backend response', () => {
  it('retains every field of the /api/analyze contract without dropping data', async () => {
    stubAnalyze(FULL_RESPONSE);

    const result = await analyzeViaBackend('launch October 18, budget tight', 500);

    // The untouched response is the source of truth.
    expect(result.api).toEqual(FULL_RESPONSE);
    expect(result.api?.items).toEqual(FULL_RESPONSE.items);
    expect(result.api?.rejected_claims).toEqual(FULL_RESPONSE.rejected_claims);
    expect(result.api?.questions).toEqual(FULL_RESPONSE.questions);
    expect(result.api?.brief_fields).toEqual(FULL_RESPONSE.brief_fields);
    expect(result.api?.checklist).toEqual(FULL_RESPONSE.checklist);
    expect(result.api?.contradictions).toEqual(FULL_RESPONSE.contradictions);
    expect(result.api?.metrics).toEqual(FULL_RESPONSE.metrics);
    expect(result.api?.messages).toEqual(FULL_RESPONSE.messages);
    expect(result.api?.guidance).toEqual(FULL_RESPONSE.guidance);
    expect(result.api?.meta).toEqual(FULL_RESPONSE.meta);
    expect(result.api?.project_type).toBe('website');

    // Provenance stays explicit: backend API, no fallback marker.
    expect(result.extractorMode).toBe('backend-api');
    expect(result.fallback).toBeUndefined();
  });

  it('preserves rejected claims (with error codes and retry count) and questions', async () => {
    stubAnalyze(FULL_RESPONSE);

    const result = await analyzeViaBackend('anything', 500);

    expect(result.api?.rejected_claims[0]).toMatchObject({
      id: 'rej-stripe',
      error_codes: ['QUOTE_NOT_FOUND'],
      retry_attempts: 1,
    });
    expect(result.api?.questions[0]).toMatchObject({
      id: 'q-missing-budget',
      priority: 'must',
      status: 'open',
      linked_item_id: 'missing-budget',
    });
  });

  it('preserves backend checklist and brief fields exactly (no client-side rebuild)', async () => {
    stubAnalyze(FULL_RESPONSE);

    const result = await analyzeViaBackend('anything', 500);

    expect(result.api?.checklist).toHaveLength(2);
    expect(result.api?.checklist[0]).toMatchObject({
      key: 'deadline',
      status: 'confirmed',
      linked_item_id: 'i-deadline',
      quote: 'target launch is October 18',
    });
    expect(result.api?.checklist[1]).toMatchObject({
      key: 'budget',
      status: 'missing',
      quote: null,
    });

    const budgetField = result.api?.brief_fields.budget;
    expect(budgetField).toMatchObject({
      label: 'Budget',
      value: 'To be confirmed',
      confirmed: false,
      quotes: [],
    });
    expect(result.api?.brief_fields.deadline.linked_item_ids).toEqual(['i-deadline']);
  });

  it('preserves contradictions together with their evidence (item ids and quotes)', async () => {
    stubAnalyze(FULL_RESPONSE);

    const result = await analyzeViaBackend('anything', 500);

    expect(result.contradictions).toEqual(FULL_RESPONSE.contradictions);
    expect(result.contradictions?.[0]?.item_ids).toEqual(['i-deadline', 'missing-budget']);
    expect(result.contradictions?.[0]?.quotes).toEqual([
      'super simple',
      'multi-vendor dashboards',
    ]);
  });

  it('uses backend metrics verbatim instead of recomputing them from items', async () => {
    stubAnalyze(FULL_RESPONSE);

    const result = await analyzeViaBackend('anything', 500);

    // computeBriefMetrics(items, verification) would yield 100 here (1/1 quotes), so
    // seeing the backend's 92.5 proves no client-side recomputation happened.
    expect(result.metrics?.confidenceScore).toBe(92.5);
    expect(result.verification.verifiedQuotesCount).toBe(1);
    expect(result.verification.totalQuotesChecked).toBe(2);
    expect(result.verification.caughtItems[0]?.rejectedQuote).toBe('Stripe checkout integration');
  });
});

describe('optional and nullable backend fields', () => {
  it('tolerates null messages/guidance/meta and nullable item fields', async () => {
    const sparse: AnalyzeResponse = {
      ...FULL_RESPONSE,
      items: [
        {
          id: 'i-minimal',
          label: 'Unclear',
          category: 'Vague term',
          text: '"modern" is subjective',
          quote: 'modern',
          start_offset: null,
          end_offset: null,
          reason: '',
          detail_keys: [],
          temporal_role: null,
          downgraded: false,
          reply_quote: null,
          confidence: 0.6,
        },
      ],
      rejected_claims: [],
      questions: [],
      brief_fields: {},
      checklist: [],
      contradictions: [],
      messages: null,
      guidance: null,
      meta: null,
    };

    const view = mapAnalyzeResponseToView(sparse);

    expect(view.api?.messages).toBeNull();
    expect(view.api?.guidance).toBeNull();
    expect(view.api?.meta).toBeNull();
    expect(view.api?.brief_fields).toEqual({});
    expect(view.api?.checklist).toEqual([]);
    expect(view.items).toHaveLength(1);
    expect(view.items[0]?.status).toBe('unclear');
    expect(view.contradictions).toEqual([]);
  });
});

describe('fallback data stays distinguishable from backend data', () => {
  it('omits `api` and keeps an explicit fallback marker when the API is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const result = await extractBrief('We need a website by Friday with a $2,000 budget.');

    expect(result.api).toBeUndefined();
    expect(result.fallback?.kind).toBe('network');
    expect(result.extractorMode).not.toBe('backend-api');
    expect(result.items.length).toBeGreaterThan(0);
  });

  it('exposes `api` and no fallback when the API succeeds', async () => {
    stubAnalyze(FULL_RESPONSE);

    const result = await extractBrief('We need a website by Friday.');

    expect(result.fallback).toBeUndefined();
    expect(result.api).toBeDefined();
    expect(result.extractorMode).toBe('backend-api');
  });
});

describe('toBriefMetrics', () => {
  it('maps snake_case backend metrics to the camelCase UI model', () => {
    expect(toBriefMetrics(FULL_RESPONSE.metrics)).toEqual({
      confidenceScore: 92.5,
      verifiedQuotes: 1,
      totalProposedQuotes: 2,
      readinessScore: 50,
      confirmedItems: 1,
      totalItems: 2,
    });
  });
});

/**
 * Two distinct missing requirements whose backend categories (Scope and Platform) both map to
 * the UI "Deliverables" category. This is the exact shape that previously produced duplicate
 * identical "To be confirmed" rows in the Draft Brief.
 */
const DUPLICATE_GAP_RESPONSE: AnalyzeResponse = {
  ...FULL_RESPONSE,
  items: [
    {
      id: 'missing-pages',
      label: 'Missing',
      category: 'Scope',
      text: 'Pages or screens to include are not specified',
      quote: null,
      start_offset: null,
      end_offset: null,
      reason: 'Not stated in the client request.',
      detail_keys: ['pages'],
      temporal_role: null,
      downgraded: false,
      reply_quote: null,
      confidence: 0.0,
    },
    {
      id: 'missing-platform',
      label: 'Missing',
      category: 'Platform',
      text: 'Target platform or tech stack is not specified',
      quote: null,
      start_offset: null,
      end_offset: null,
      reason: 'Not stated in the client request.',
      detail_keys: ['platform'],
      temporal_role: null,
      downgraded: false,
      reply_quote: null,
      confidence: 0.0,
    },
  ],
  rejected_claims: [],
  questions: [],
  brief_fields: {},
  checklist: [],
  contradictions: [],
};

describe('Draft Brief requirements keep their identity (no duplicate placeholder rows)', () => {
  it('renders each missing requirement with its own backend gap statement, not a shared placeholder', () => {
    const view = mapAnalyzeResponseToView(DUPLICATE_GAP_RESPONSE);

    // Both gaps land in the same UI category ...
    expect(view.items.map((i) => i.category)).toEqual(['Deliverables', 'Deliverables']);
    // ... but each keeps its own distinct, backend-grounded text instead of collapsing into
    // identical "To be confirmed" rows.
    expect(view.items.map((i) => i.value)).toEqual([
      'Pages or screens to include are not specified',
      'Target platform or tech stack is not specified',
    ]);
    expect(new Set(view.items.map((i) => i.value)).size).toBe(2);
    expect(view.items.every((i) => i.value !== 'To be confirmed')).toBe(true);
    // The gap is still clearly distinguished from real requirements as Missing.
    expect(view.items.every((i) => i.status === 'missing')).toBe(true);
  });

  it('never invents a requirement for a category the backend returned no item for', () => {
    const view = mapAnalyzeResponseToView({ ...DUPLICATE_GAP_RESPONSE, items: [] });
    expect(view.items).toEqual([]);
  });
});
