import { afterEach, describe, expect, it, vi } from 'vitest';
import frontendVercel from '../vercel.json';
import rootVercel from '../../vercel.json';
import { getApiBaseUrl, mergeClientReply, mergeReplyOffline } from './api/briefApi';
import { buildClientQuestions } from './components/ClientQuestionsTab';
import type { BackendQuestionSnapshot, BriefItem, ContradictionItem } from './types/brief';
import {
  DRAFT_STORAGE_KEY,
  loadDraft,
  parseDraftJson,
  saveDraft,
  subscribeToDraftChanges,
} from './utils/storage';

describe('Round 3 Final: Reply 4-way classification, Contradiction Questions, Multi-Tab Storage, & Vercel Routing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('maps unanswered_questions and conflicting_information from MergeReplyResponse', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          sentences: [{ text: 'Budget is now $3,500.', start_offset: 0, end_offset: 20 }],
          proposed_updates: [
            {
              item_id: 'i-date',
              category: 'Deadline',
              current_label: 'Missing',
              proposed_label: 'Unclear',
              current_text: 'To be confirmed',
              proposed_text: 'Maybe next week.',
              reply_quote: 'Maybe next week.',
              start_offset: 21,
              end_offset: 37,
              verified: true,
              reason: 'Relative date remains Unclear.',
            },
          ],
          unanswered_questions: [
            {
              item_id: 'i-owner',
              question_id: 'q-owner',
              category: 'Content',
              question_text: 'Who will provide copy and product photos?',
            },
          ],
          conflicting_information: [
            {
              id: 'conf-1',
              item_id: 'i-budget',
              category: 'Budget',
              existing_value: '$500 max',
              existing_quote: 'Budget is tight ($500 max)',
              reply_quote: 'Budget is now $3,500.',
              explanation: 'Reply budget ($3,500) contradicts existing confirmed cap ($500 max).',
            },
          ],
          rejected_updates: [],
          mode: 'llm',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', {
      location: { hostname: 'briefreadydemo.vercel.app', port: '' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const items: BriefItem[] = [
      {
        id: 'i-budget',
        category: 'Constraints',
        label: 'Budget',
        value: '$500 max',
        status: 'confirmed',
        source_quote: 'Budget is tight ($500 max)',
        edited_by_user: false,
      },
      {
        id: 'i-date',
        category: 'Dates',
        label: 'Deadline',
        value: 'To be confirmed',
        status: 'missing',
        source_quote: '',
        edited_by_user: false,
      },
    ];

    const res = await mergeClientReply(items, 'Budget is now $3,500. Maybe next week.');
    expect(res.mode).toBe('backend-llm');
    expect(res.proposed_updates).toHaveLength(1);
    expect(res.proposed_updates[0].proposed_label).toBe('Unclear');
    expect(res.unanswered_questions).toEqual([
      {
        item_id: 'i-owner',
        question_id: 'q-owner',
        category: 'Content',
        question_text: 'Who will provide copy and product photos?',
      },
    ]);
    expect(res.conflicting_information).toHaveLength(1);
    expect(res.conflicting_information?.[0].existing_value).toBe('$500 max');
    expect(res.conflicting_information?.[0].reply_quote).toBe('Budget is now $3,500.');
  });

  it('produces unanswered_questions and conflicting_information in mergeReplyOffline', () => {
    const items: BriefItem[] = [
      {
        id: 'b1',
        category: 'Constraints',
        label: 'Budget',
        value: '$500 max',
        status: 'confirmed',
        source_quote: '$500 max',
        backend_category: 'Budget',
        edited_by_user: false,
      },
      {
        id: 'd1',
        category: 'Dates',
        label: 'Deadline',
        value: 'To be confirmed',
        status: 'missing',
        source_quote: '',
        backend_category: 'Deadline',
        edited_by_user: false,
        question: 'What is the target launch date?',
      },
      {
        id: 'c1',
        category: 'Responsibilities',
        label: 'Content',
        value: 'To be confirmed',
        status: 'missing',
        source_quote: '',
        backend_category: 'Content',
        edited_by_user: false,
        question: 'Who provides copy and images?',
      },
    ];

    const res = mergeReplyOffline(
      items,
      'Not $500 max, make it $3,500. Target launch is October 18.'
    );
    expect(res.proposed_updates.some((p) => p.item_id === 'b1')).toBe(true);
    expect(res.proposed_updates.some((p) => p.item_id === 'd1')).toBe(true);
    expect(res.conflicting_information?.some((c) => c.item_id === 'b1')).toBe(true);
    expect(res.unanswered_questions?.some((uq) => uq.item_id === 'c1')).toBe(true);
  });

  it('surfaces backend contradiction questions and fallback contradictions under must-ask', () => {
    const items: BriefItem[] = [
      {
        id: 'i1',
        category: 'Deliverables',
        label: 'Scope',
        value: 'super simple 1-page MVP',
        status: 'confirmed',
        source_quote: 'super simple 1-page MVP',
        edited_by_user: false,
      },
      {
        id: 'i2',
        category: 'Dates',
        label: 'Deadline',
        value: 'To be confirmed',
        status: 'missing',
        source_quote: '',
        edited_by_user: false,
        blocker_level: 'must-ask',
        question: 'What is the exact target date?',
      },
    ];

    const questionsSnapshot: BackendQuestionSnapshot[] = [
      {
        id: 'q-contradiction-1',
        priority: 'must',
        status: 'open',
        text: 'You asked for a super simple 1-page MVP by Friday alongside multi-vendor dashboards and enterprise SSO — should we phase those into v2?',
        linked_item_id: null,
        source_quote: 'super simple 1-page MVP',
        why: 'Contradiction detected',
      },
    ];

    const contradictions: ContradictionItem[] = [
      {
        id: 'c-1',
        type: 'scope_complexity_mismatch',
        description: 'Simple 1-page MVP conflicts with multi-vendor dashboards and enterprise SSO.',
        item_ids: ['i1'],
        quotes: ['super simple 1-page MVP', 'multi-vendor dashboards'],
      },
    ];

    const list = buildClientQuestions(items, questionsSnapshot, contradictions);
    expect(list[0].blocker).toBe('must-ask');
    expect(list[0].isContradiction).toBe(true);
    expect(list[0].why).toBe('Contradiction detected');
    expect(list.some((q) => q.id === 'i2' && q.blocker === 'must-ask')).toBe(true);

    // Offline fallback without snapshot still generates must-ask question from contradictions
    const fallbackList = buildClientQuestions(items, [], contradictions);
    expect(fallbackList.some((q) => q.isContradiction && q.blocker === 'must-ask')).toBe(true);
  });

  it('uses same-origin /api/* when VITE_API_BASE_URL is unset in Vercel production and previews', () => {
    vi.stubGlobal('window', { location: { hostname: 'briefreadydemo.vercel.app', port: '' } });
    expect(getApiBaseUrl()).toBe('');

    vi.stubGlobal('window', { location: { hostname: 'briefready-git-main-demo.vercel.app', port: '' } });
    expect(getApiBaseUrl()).toBe('');
  });

  it('safely validates persisted changeLog and synchronizes multi-tab storage events', () => {
    const store = new Map<string, string>();
    const listeners = new Set<(e: StorageEvent) => void>();

    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
      addEventListener: (_type: string, cb: (e: StorageEvent) => void) => listeners.add(cb),
      removeEventListener: (_type: string, cb: (e: StorageEvent) => void) => listeners.delete(cb),
    });

    saveDraft({
      sourceText: 'Launch Oct 18.',
      items: [
        {
          id: 'i1',
          category: 'Dates',
          label: 'Deadline',
          value: 'Oct 18',
          status: 'confirmed',
          source_quote: 'Oct 18',
          edited_by_user: true,
        },
      ],
      verification: null,
      changeLog: [
        {
          id: 'chg-1',
          item_id: 'i1',
          category: 'Deadline',
          previous_label: 'missing',
          new_label: 'confirmed',
          previous_value: 'To be confirmed',
          new_value: 'Oct 18',
          reply_quote: 'Launch is Oct 18.',
          timestamp: 123456,
        },
      ],
      updatedAt: 123456,
    });

    const loaded = loadDraft();
    expect(loaded?.changeLog).toHaveLength(1);
    expect(loaded?.changeLog?.[0].reply_quote).toBe('Launch is Oct 18.');

    // Corrupted changeLog entry is filtered out instead of crashing
    const partial = parseDraftJson(
      JSON.stringify({
        sourceText: 'abc',
        items: [{ id: '1', label: 'Scope', value: 'Site', status: 'confirmed' }],
        changeLog: [{ id: 'bad' }],
      })
    );
    expect(partial?.changeLog).toEqual([]);

    const received: Array<ReturnType<typeof loadDraft>> = [];
    const unsubscribe = subscribeToDraftChanges((draft) => received.push(draft));
    for (const cb of listeners) {
      cb({
        key: DRAFT_STORAGE_KEY,
        newValue: store.get(DRAFT_STORAGE_KEY) ?? null,
      } as StorageEvent);
      cb({ key: DRAFT_STORAGE_KEY, newValue: null } as StorageEvent);
    }
    unsubscribe();

    expect(received).toHaveLength(2);
    expect(received[0]?.items[0].value).toBe('Oct 18');
    expect(received[1]).toBeNull();
  });

  it('orders /api/:path* rewrite before SPA fallback in both root and frontend vercel.json', () => {
    for (const cfg of [frontendVercel, rootVercel]) {
      expect(cfg.rewrites.length).toBeGreaterThanOrEqual(2);
      expect(cfg.rewrites[0]).toEqual({
        source: '/api/:path*',
        destination: 'https://briefready-api-one.vercel.app/api/:path*',
      });
      expect(cfg.rewrites[1]).toEqual({
        source: '/(.*)',
        destination: '/index.html',
      });
    }
  });
});
