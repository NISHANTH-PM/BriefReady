import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ANALYZE_TIMEOUT_MS } from '../api/briefApi';
import { ExtractionError, extractBrief } from './extractor';

const INPUT = 'We need a landing page by Friday with a $2,000 budget.';

const VALID_PAYLOAD = {
  items: [
    {
      id: 'i1',
      label: 'Confirmed',
      category: 'Deadline',
      text: 'by Friday',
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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('extractBrief fallback labelling', () => {
  it('returns backend data with no fallback marker when the API succeeds', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(VALID_PAYLOAD)));

    const result = await extractBrief(INPUT);

    expect(result.extractorMode).toBe('backend-api');
    expect(result.fallback).toBeUndefined();
  });

  it('keeps the offline fallback but records why it was used', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    const result = await extractBrief(INPUT);

    expect(result.extractorMode).not.toBe('backend-api');
    expect(result.fallback?.kind).toBe('network');
    expect(result.fallback?.message).toContain('Could not reach');
    expect(result.items.length).toBeGreaterThan(0);
  });

  it('surfaces a rate limit instead of silently serving offline results', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: 'slow down' }), {
            status: 429,
            headers: { 'Retry-After': '12', 'Content-Type': 'application/json' },
          })
      )
    );

    await expect(extractBrief(INPUT)).rejects.toMatchObject({
      name: 'ExtractionError',
      code: 'RATE_LIMIT',
    });
  });

  it('surfaces a rejected payload as an API error', async () => {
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

    const error = await extractBrief(INPUT).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ExtractionError);
    expect((error as ExtractionError).code).toBe('API_REJECTED');
    expect((error as ExtractionError).message).toContain('text is too long');
  });

  it('labels a timed-out analysis as an explicit offline fallback, not a live result', async () => {
    vi.useFakeTimers();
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

    const pending = extractBrief(INPUT);
    await vi.advanceTimersByTimeAsync(DEFAULT_ANALYZE_TIMEOUT_MS);
    const result = await pending;

    // The fallback stays visible and names the timeout; it is never presented as API data.
    expect(result.extractorMode).not.toBe('backend-api');
    expect(result.api).toBeUndefined();
    expect(result.fallback?.kind).toBe('timeout');
    expect(result.fallback?.message).toContain('may still be processing');
  });

  it('rethrows a caller cancellation instead of serving offline results', async () => {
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

    const controller = new AbortController();
    const pending = extractBrief(INPUT, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'ApiError', kind: 'aborted' });
  });
});
