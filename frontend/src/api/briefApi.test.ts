import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  DEFAULT_ANALYZE_TIMEOUT_MS,
  DEFAULT_MERGE_TIMEOUT_MS,
  DEV_API_BASE_URL,
  analyzeViaBackend,
  buildApiUrl,
  mergeClientReply,
  requestApi,
  resolveApiBaseUrl,
  toBackendItems,
} from './briefApi';
import type { QuestionItem } from '../types/api';
import type { BriefItem } from '../types/brief';

const ANALYZE_PAYLOAD = {
  items: [
    {
      id: 'i1',
      label: 'Confirmed',
      category: 'Deadline',
      text: 'By Friday',
      quote: 'by Friday',
      start_offset: 0,
      end_offset: 9,
      detail_keys: ['deadline'],
    },
  ],
  rejected_claims: [],
  questions: [],
  contradictions: [],
  metrics: {
    confidence_score: 92,
    verified_quotes: 1,
    total_proposed_quotes: 1,
    readiness_score: 80,
    confirmed_items: 1,
    total_items: 1,
  },
};

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

/** Await a promise that is expected to reject, returning the ApiError it threw. */
async function captureApiError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the request to fail, but it resolved.');
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

beforeEach(() => {
  // Keep the user's local .env.local override out of tests for same-origin behavior.
  vi.stubEnv('VITE_API_BASE_URL', '');
});

describe('resolveApiBaseUrl', () => {
  it('prefers an explicit VITE_API_BASE_URL override, even on localhost', () => {
    expect(resolveApiBaseUrl('https://briefready-api-one.vercel.app', 'localhost')).toBe(
      'https://briefready-api-one.vercel.app'
    );
  });

  it('strips trailing slashes and a redundant /api suffix', () => {
    expect(resolveApiBaseUrl('https://api.example.com/', 'example.com')).toBe(
      'https://api.example.com'
    );
    expect(resolveApiBaseUrl(' https://api.example.com/api/ ', 'example.com')).toBe(
      'https://api.example.com'
    );
  });

  it('targets the local backend on localhost and loopback hosts', () => {
    expect(resolveApiBaseUrl(undefined, 'localhost')).toBe(DEV_API_BASE_URL);
    expect(resolveApiBaseUrl(undefined, '127.0.0.1')).toBe(DEV_API_BASE_URL);
    expect(resolveApiBaseUrl(undefined, '[::1]')).toBe(DEV_API_BASE_URL);
  });

  it('uses same-origin requests in production instead of returning null', () => {
    expect(resolveApiBaseUrl(undefined, 'briefready.vercel.app')).toBe('');
    expect(resolveApiBaseUrl(undefined, 'briefready-git-main-team.vercel.app')).toBe('');
    expect(resolveApiBaseUrl(undefined, 'briefready.example.com')).toBe('');
  });

  it('falls back to same-origin when no browser hostname is available', () => {
    expect(resolveApiBaseUrl(undefined, undefined)).toBe('');
  });

  it('treats a blank override as "not configured"', () => {
    expect(resolveApiBaseUrl('   ', 'briefready.example.com')).toBe('');
    expect(resolveApiBaseUrl('   ', 'localhost')).toBe(DEV_API_BASE_URL);
  });
});

describe('buildApiUrl', () => {
  it('produces an absolute URL for a configured origin', () => {
    expect(buildApiUrl('/api/analyze', 'https://briefready-api-one.vercel.app')).toBe(
      'https://briefready-api-one.vercel.app/api/analyze'
    );
  });

  it('produces a relative URL for same-origin deployments', () => {
    expect(buildApiUrl('/api/analyze', '')).toBe('/api/analyze');
  });

  it('normalises a path without a leading slash', () => {
    expect(buildApiUrl('api/analyze', '')).toBe('/api/analyze');
  });
});

describe('requestApi transport errors', () => {
  it('returns parsed JSON on success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: true })));
    await expect(requestApi<{ ok: boolean }>('/api/health', { timeoutMs: 500 })).resolves.toEqual({
      ok: true,
    });
  });

  it('maps a 429 response to a clear rate-limit error using Retry-After', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: 'Too many requests' }), {
            status: 429,
            headers: { 'Retry-After': '30', 'Content-Type': 'application/json' },
          })
      )
    );

    const error = await captureApiError(requestApi('/api/analyze', { method: 'POST', timeoutMs: 500 }));

    expect(error.kind).toBe('http');
    expect(error.status).toBe(429);
    expect(error.message).toContain('429');
    expect(error.message).toContain('30s');
    expect(error.detail).toBe('Too many requests');
  });

  it('surfaces the backend detail for a 400 response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: 'text is too long' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    );

    const error = await captureApiError(requestApi('/api/analyze', { method: 'POST', timeoutMs: 500 }));

    expect(error.kind).toBe('http');
    expect(error.status).toBe(400);
    expect(error.message).toContain('text is too long');
  });

  it('reports other HTTP failures with their status code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('upstream exploded', { status: 500 }))
    );

    const error = await captureApiError(requestApi('/api/analyze', { timeoutMs: 500 }));

    expect(error.kind).toBe('http');
    expect(error.status).toBe(500);
    expect(error.message).toContain('500');
    expect(error.detail).toBe('upstream exploded');
  });

  it('classifies a rejected fetch as a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const error = await captureApiError(requestApi('/api/analyze', { timeoutMs: 500 }));

    expect(error.kind).toBe('network');
    expect(error.message).toContain('Could not reach');
  });

  it('reports a timeout when the API never responds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            );
          })
      )
    );

    const error = await captureApiError(requestApi('/api/analyze', { timeoutMs: 10 }));

    expect(error.kind).toBe('timeout');
    expect(error.message).toContain('10ms');
  });

  it('rejects a successful response whose body is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html>not json</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          })
      )
    );

    const error = await captureApiError(requestApi('/api/analyze', { timeoutMs: 500 }));

    expect(error.kind).toBe('invalid-response');
  });
});

describe('analyzeViaBackend', () => {
  it('maps a valid backend response and marks it as backend-api', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(ANALYZE_PAYLOAD)));

    const result = await analyzeViaBackend('by Friday', 500);

    expect(result.extractorMode).toBe('backend-api');
    expect(result.fallback).toBeUndefined();
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.status).toBe('confirmed');
    expect(result.metrics?.confidenceScore).toBe(92);
  });

  it('posts to the same-origin /api/analyze route in production', async () => {
    vi.stubGlobal('window', { location: { hostname: 'briefready.vercel.app' } });
    const fetchMock = vi.fn(async () => jsonResponse(ANALYZE_PAYLOAD));
    vi.stubGlobal('fetch', fetchMock);

    await analyzeViaBackend('by Friday', 500);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analyze',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('rejects a response without an items array', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ items: 'nope', metrics: ANALYZE_PAYLOAD.metrics }))
    );

    const error = await captureApiError(analyzeViaBackend('by Friday', 500));

    expect(error.kind).toBe('invalid-response');
    expect(error.message).toContain('items array');
  });

  it('rejects a response with missing metrics (contract drift)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ ...ANALYZE_PAYLOAD, metrics: { confidence_score: 92 } }))
    );

    const error = await captureApiError(analyzeViaBackend('by Friday', 500));

    expect(error.kind).toBe('invalid-response');
    expect(error.message).toContain('verified_quotes');
  });
});

const MERGE_RESPONSE = {
  sentences: [{ text: 'Launch is October 18.', start_offset: 0, end_offset: 21 }],
  proposed_updates: [
    {
      item_id: 'i-deadline',
      category: 'Deadline',
      current_label: 'Unclear',
      proposed_label: 'Confirmed',
      current_text: 'target launch is October 18',
      proposed_text: 'October 18',
      reply_quote: 'Launch is October 18.',
      start_offset: 0,
      end_offset: 21,
      temporal_role: 'commitment',
      source_question_id: 'q-deadline',
      verified: true,
      reason: 'Verified against exact client reply sentence.',
    },
  ],
  rejected_updates: [
    {
      id: 'reply-reject-1',
      category: 'Budget',
      text: 'Recharge fees cover the build',
      quote: 'Recharge fees cover the build',
      error_codes: ['QUOTE_NOT_FOUND'],
      reason: 'Proposed reply quote was not found verbatim in any reply sentence.',
      retry_attempts: 0,
    },
  ],
  items: [],
};

const MERGE_QUESTIONS: QuestionItem[] = [
  {
    id: 'q-deadline',
    priority: 'must',
    status: 'open',
    text: 'What exact launch date are you targeting?',
    linked_item_id: 'i-deadline',
    source_quote: null,
    why: 'No launch date stated',
  },
];

function viewItem(overrides: Partial<BriefItem> = {}): BriefItem {
  return {
    id: 'i-deadline',
    category: 'Dates',
    label: 'Deadline',
    value: 'To be confirmed',
    status: 'unclear',
    source_quote: 'target launch is October 18',
    start_offset: 10,
    end_offset: 32,
    edited_by_user: false,
    backend_category: 'Deadline',
    original_text: 'target launch is October 18',
    ...overrides,
  };
}

/** Stub fetch with a merge-reply JSON body and return the mock for call inspection. */
function stubMergeFetch(body: unknown) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    void init;
    return jsonResponse(body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function mergeRequestBody(fetchMock: ReturnType<typeof stubMergeFetch>): {
  items: Array<Record<string, unknown>>;
  questions: unknown[];
  reply: string;
} {
  const init = fetchMock.mock.calls[0]?.[1];
  return JSON.parse(String(init?.body ?? '{}'));
}

describe('toBackendItems', () => {
  it('sends the original source text even after the user edits the display value', () => {
    const [item] = toBackendItems([
      viewItem({ value: 'USER REWROTE THIS', original_text: 'target launch is October 18', edited_by_user: true }),
    ]);

    expect(item?.text).toBe('target launch is October 18');
    expect(item?.text).not.toBe('USER REWROTE THIS');
  });

  it('preserves stable ids, source quotes and offsets', () => {
    const [item] = toBackendItems([
      viewItem({ id: 'i-scope', source_quote: 'a five page site', start_offset: 3, end_offset: 19 }),
    ]);

    expect(item).toMatchObject({
      id: 'i-scope',
      quote: 'a five page site',
      start_offset: 3,
      end_offset: 19,
    });
  });
});

describe('mergeClientReply request mapping', () => {
  it('posts original source text rather than the edited display value', async () => {
    const fetchMock = stubMergeFetch(MERGE_RESPONSE);

    await mergeClientReply(
      [viewItem({ value: 'USER REWROTE THIS', edited_by_user: true })],
      'Launch is October 18.',
      MERGE_QUESTIONS
    );

    const body = mergeRequestBody(fetchMock);
    expect(body.items[0]?.text).toBe('target launch is October 18');
    expect(body.items[0]?.text).not.toBe('USER REWROTE THIS');
  });

  it('forwards the current clarification questions', async () => {
    const questions: QuestionItem[] = [
      {
        id: 'q-deadline',
        priority: 'must',
        status: 'open',
        text: 'What exact launch date are you targeting?',
        linked_item_id: 'i-deadline',
        source_quote: null,
        why: 'No launch date stated',
      },
    ];
    const fetchMock = stubMergeFetch(MERGE_RESPONSE);

    await mergeClientReply([viewItem()], 'Launch is October 18.', questions);

    const body = mergeRequestBody(fetchMock);
    expect(body.questions).toEqual(questions);
  });

  it('uses a merge budget comparable to analyze (cold starts + LLM validation)', () => {
    expect(DEFAULT_MERGE_TIMEOUT_MS).toBeGreaterThanOrEqual(15000);
  });
});

describe('mergeClientReply response handling', () => {
  it('maps verified proposed updates with their provenance', async () => {
    stubMergeFetch(MERGE_RESPONSE);

    const result = await mergeClientReply([viewItem()], 'Launch is October 18.', MERGE_QUESTIONS);

    expect(result.mode).toBe('backend-api');
    expect(result.proposed_updates).toHaveLength(1);
    expect(result.proposed_updates[0]).toMatchObject({
      item_id: 'i-deadline',
      proposed_label: 'Confirmed',
      proposed_text: 'October 18',
      reply_quote: 'Launch is October 18.',
      temporal_role: 'commitment',
      source_question_id: 'q-deadline',
      verified: true,
    });
  });

  it('preserves rejected updates and their reasons instead of discarding them', async () => {
    stubMergeFetch(MERGE_RESPONSE);

    const result = await mergeClientReply([viewItem()], 'Launch is October 18.', MERGE_QUESTIONS);

    expect(result.rejected_count).toBe(1);
    expect(result.rejected_updates).toHaveLength(1);
    expect(result.rejected_updates[0]?.reason).toContain('not found verbatim');
    expect(result.rejected_updates[0]?.error_codes).toEqual(['QUOTE_NOT_FOUND']);
  });

  it('keeps reply evidence separate from the original source evidence', async () => {
    const item = viewItem({ source_quote: 'target launch is October 18' });
    const snapshot = JSON.parse(JSON.stringify(item));
    stubMergeFetch(MERGE_RESPONSE);

    const result = await mergeClientReply([item], 'Launch is October 18.', MERGE_QUESTIONS);

    expect(result.proposed_updates[0]?.reply_quote).toBe('Launch is October 18.');
    // The original source evidence on the item is never overwritten by reply evidence.
    expect(item).toEqual(snapshot);
  });

  it('rejects a partial response instead of reporting an empty verified result', async () => {
    stubMergeFetch({ proposed_updates: [] });

    const error = await captureApiError(
      mergeClientReply([viewItem()], 'Launch is October 18.', MERGE_QUESTIONS)
    );
    expect(error.kind).toBe('invalid-response');
  });

  it('surfaces a non-JSON success response instead of switching verifier modes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>invalid</html>', { status: 200 }))
    );

    const error = await captureApiError(
      mergeClientReply([viewItem()], 'Launch is October 18.', MERGE_QUESTIONS)
    );
    expect(error.kind).toBe('invalid-response');
  });

  it('rejects a proposal for an item outside the submitted open-item set', async () => {
    stubMergeFetch({
      ...MERGE_RESPONSE,
      proposed_updates: [
        {
          ...MERGE_RESPONSE.proposed_updates[0],
          item_id: 'unrelated-item',
          source_question_id: null,
        },
      ],
    });

    const error = await captureApiError(
      mergeClientReply([viewItem()], 'Launch is October 18.', MERGE_QUESTIONS)
    );
    expect(error.kind).toBe('invalid-response');
  });

  it('returns a valid empty backend result as no matches', async () => {
    stubMergeFetch({
      sentences: [],
      proposed_updates: [],
      rejected_updates: [],
      items: [],
    });

    const result = await mergeClientReply([viewItem()], 'No answer was provided.', MERGE_QUESTIONS);

    expect(result.mode).toBe('backend-api');
    expect(result.proposed_updates).toEqual([]);
  });

  it('does not auto-apply proposed updates to the source items', async () => {
    const items = [viewItem({ value: 'To be confirmed', status: 'unclear' })];
    const snapshot = JSON.parse(JSON.stringify(items));
    stubMergeFetch(MERGE_RESPONSE);

    const result = await mergeClientReply(items, 'Launch is October 18.', MERGE_QUESTIONS);

    expect(result.proposed_updates).toHaveLength(1);
    // Nothing is applied until the user explicitly accepts a proposal.
    expect(items).toEqual(snapshot);
  });

  it('surfaces an HTTP 400 rejection instead of silently falling back offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: 'reply is too long' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    );

    const error = await captureApiError(mergeClientReply([viewItem()], 'Launch is October 18.'));

    expect(error.kind).toBe('http');
    expect(error.status).toBe(400);
    expect(error.message).toContain('reply is too long');
  });
});

describe('request lifecycle and timeout strategy', () => {
  it('allows an analysis request to run past the previous 15s client limit', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', delayedJsonResponse(ANALYZE_PAYLOAD, 20000));

    const pending = analyzeViaBackend('by Friday');
    await vi.advanceTimersByTimeAsync(20000);
    const result = await pending;

    expect(result.extractorMode).toBe('backend-api');
    expect(result.items).toHaveLength(1);
  });

  it('allows a merge request to run past the previous 15s client limit', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', delayedJsonResponse(MERGE_RESPONSE, 20000));

    const pending = mergeClientReply([viewItem()], 'Launch is October 18.', MERGE_QUESTIONS);
    await vi.advanceTimersByTimeAsync(20000);
    const result = await pending;

    expect(result.mode).toBe('backend-api');
    expect(result.proposed_updates).toHaveLength(1);
  });

  it('keeps both operations bounded and above the old 15s limit', () => {
    expect(Number.isFinite(DEFAULT_ANALYZE_TIMEOUT_MS)).toBe(true);
    expect(Number.isFinite(DEFAULT_MERGE_TIMEOUT_MS)).toBe(true);
    expect(DEFAULT_ANALYZE_TIMEOUT_MS).toBeGreaterThan(15000);
    expect(DEFAULT_MERGE_TIMEOUT_MS).toBeGreaterThan(15000);
    expect(DEFAULT_ANALYZE_TIMEOUT_MS).toBeLessThanOrEqual(120000);
    expect(DEFAULT_MERGE_TIMEOUT_MS).toBeLessThanOrEqual(120000);
  });

  it('stops waiting at its own deadline instead of hanging indefinitely', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());

    const pending = captureApiError(analyzeViaBackend('by Friday'));
    await vi.advanceTimersByTimeAsync(DEFAULT_ANALYZE_TIMEOUT_MS);
    const error = await pending;

    expect(error.kind).toBe('timeout');
    expect(error.message).toContain('60s');
    expect(error.message).toContain('may still be processing');
  });

  it('distinguishes a timeout from a network failure', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const timeoutPromise = captureApiError(requestApi('/api/analyze', { timeoutMs: 10 }));
    await vi.advanceTimersByTimeAsync(10);
    const timeoutError = await timeoutPromise;

    vi.useRealTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    const networkError = await captureApiError(requestApi('/api/analyze', { timeoutMs: 10 }));

    expect(timeoutError.kind).toBe('timeout');
    expect(networkError.kind).toBe('network');
    expect(timeoutError.message).not.toBe(networkError.message);
  });

  it('classifies a caller abort as cancelled, not as a timeout or network failure', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const pending = captureApiError(requestApi('/api/analyze', { signal: controller.signal }));

    controller.abort();
    const error = await pending;

    expect(error.kind).toBe('aborted');
  });

  it('rejects immediately when the caller signal was already aborted', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort();

    const error = await captureApiError(
      requestApi('/api/analyze', { signal: controller.signal })
    );

    expect(error.kind).toBe('aborted');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not retry a timed-out merge or fall back to offline proposals', async () => {
    vi.useFakeTimers();
    const fetchMock = hangingFetch();
    vi.stubGlobal('fetch', fetchMock);

    const pending = captureApiError(mergeClientReply([viewItem()], 'Launch is October 18.'));
    await vi.advanceTimersByTimeAsync(DEFAULT_MERGE_TIMEOUT_MS);
    const error = await pending;

    expect(error.kind).toBe('timeout');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing offline fallback for genuine network failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const result = await mergeClientReply([viewItem()], 'Launch is October 18.');

    expect(result.mode).toBe('offline-verifier');
  });

  it('does not map an unrelated dated event to a kickoff or launch requirement offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const result = await mergeClientReply(
      [viewItem()],
      'Figma files arrive October 10.',
      MERGE_QUESTIONS
    );

    expect(result.mode).toBe('offline-verifier');
    expect(result.proposed_updates).toEqual([]);
  });

  it('does not map a speed metric to an unrelated vague-term item offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const result = await mergeClientReply(
      [
        viewItem({
          id: 'premium',
          label: 'Premium feel',
          category: 'Vague Terms',
          backend_category: undefined,
          source_quote: 'feel premium',
          original_text: 'The site should feel premium.',
        }),
        viewItem({
          id: 'fast',
          label: 'Fast mobile load',
          category: 'Vague Terms',
          backend_category: undefined,
          source_quote: 'load fast on mobile',
          original_text: 'The pages should load fast on mobile.',
        }),
      ],
      'Fast means the mobile pages load within 2.5 seconds.'
    );

    expect(result.mode).toBe('offline-verifier');
    expect(result.proposed_updates.map((proposal) => proposal.item_id)).toEqual(['fast']);
  });

  it('keeps HTTP 400 and 429 handling unchanged', async () => {
    for (const status of [400, 429]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify({ detail: 'request refused' }), {
              status,
              headers: { 'Content-Type': 'application/json' },
            })
        )
      );

      const error = await captureApiError(mergeClientReply([viewItem()], 'Launch is October 18.'));

      expect(error.kind).toBe('http');
      expect(error.status).toBe(status);
    }
  });
});

/** Resolve a JSON response after a delay, rejecting if the request is aborted first. */
function delayedJsonResponse(body: unknown, delayMs: number) {
  return vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(jsonResponse(body)), delayMs);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      })
  );
}

/** A fetch that never settles on its own and only rejects when aborted. */
function hangingFetch() {
  return vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        );
      })
  );
}
