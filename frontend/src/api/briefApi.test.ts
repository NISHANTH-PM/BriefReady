import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeViaBackend,
  ApiError,
  DEFAULT_BACKEND_TIMEOUT_MS,
  mergeClientReply,
} from './briefApi';
import { extractBrief, ExtractionError } from '../engine/extractor';
import { loadDraft } from '../utils/storage';

describe('Phase 1: real backend API & honest error/fallback handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses a client timeout above the 40s backend budget', () => {
    expect(DEFAULT_BACKEND_TIMEOUT_MS).toBeGreaterThan(40_000);
  });

  it('surfaces HTTP 429 rate-limit cleanly without silent regex fallback', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: 'Rate limit exceeded.' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '15' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', port: '5173' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    await expect(extractBrief('Build a 5-page Shopify site')).rejects.toMatchObject({
      name: 'ExtractionError',
      code: 'RATE_LIMIT',
      canUseOfflineFallback: true,
    } satisfies Partial<ExtractionError>);
  });

  it('surfaces HTTP 503 missing API key error cleanly', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: 'MOCK_LLM=false requires LLM_API_KEY to be set.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', {
      location: { hostname: 'briefreadydemo.vercel.app', port: '' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    await expect(analyzeViaBackend('Build a 5-page site')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'CONFIG_ERROR',
      status: 503,
    } satisfies Partial<ApiError>);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analyze',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('never offers offline fallback for HTTP 400 validation errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: 'Input exceeds maximum length of 8,000 characters.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', port: '5173' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    await expect(analyzeViaBackend('x'.repeat(100))).rejects.toMatchObject({
      code: 'VALIDATION',
      canUseOfflineFallback: false,
    });
  });

  it('maps meta.mode honestly between llm, rules_fallback, and mock', async () => {
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', port: '5173' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    for (const [backendMode, expected] of [
      ['llm', 'backend-llm'],
      ['rules_fallback', 'backend-rules-fallback'],
      ['mock', 'backend-mock'],
    ] as const) {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            items: [],
            rejected_claims: [],
            questions: [],
            contradictions: [],
            metrics: {
              confidence_score: 100,
              verified_quotes: 0,
              total_proposed_quotes: 0,
              readiness_score: 0,
              confirmed_items: 0,
              total_items: 0,
            },
            meta: {
              mode: backendMode,
              provider: 'openai_compatible',
              extractor_model: 'test-model',
              checker_model: 'test-checker',
              fallback_reason: backendMode === 'rules_fallback' ? '429 rate limit' : null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', fetchMock);

      const res = await analyzeViaBackend('We need a 5-page site.');
      expect(res.extractorMode).toBe(expected);
    }
  });

  it('throws ApiError from mergeClientReply on backend failure instead of silent offline fallback', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', port: '5173' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    await expect(
      mergeClientReply(
        [
          {
            id: 'm1',
            category: 'Dates',
            label: 'Deadline',
            value: 'To be confirmed',
            status: 'missing',
            source_quote: '',
            edited_by_user: false,
          },
        ],
        'Launch is October 18.'
      )
    ).rejects.toMatchObject({
      name: 'ApiError',
      code: 'NETWORK_ERROR',
      canUseOfflineFallback: true,
    });
  });

  it('safely handles corrupted localStorage without crashing', () => {
    const store = new Map<string, string>([
      ['briefready_verifier_draft_v2', '{broken-json'],
    ]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });

    expect(loadDraft()).toBeNull();
    expect(store.has('briefready_verifier_draft_v2')).toBe(false);
  });

  it('rejects empty, whitespace, and >8000 char inputs client-side cleanly', async () => {
    await expect(extractBrief('')).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    await expect(extractBrief('   \n\t ')).rejects.toMatchObject({ code: 'EMPTY_INPUT' });
    await expect(extractBrief('a'.repeat(8001))).rejects.toMatchObject({ code: 'TOO_LONG' });
  });

  it('drops invalid item shapes in localStorage instead of crashing', () => {
    const store = new Map<string, string>([
      [
        'briefready_verifier_draft_v2',
        JSON.stringify({
          sourceText: 'hello',
          items: [{ id: 'bad', status: 'INVALID_STATUS' }],
          extractorMode: 'heuristic',
        }),
      ],
    ]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    expect(loadDraft()).toBeNull();
  });
});
