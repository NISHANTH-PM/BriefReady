import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mapBackendChecklist,
  mapBackendContradictions,
  mapBackendQuestions,
  summarizeGuidance,
} from '../api/backendView';
import type { AnalyzeResponse } from '../types/api';
import type { BriefItem, ChangeHistoryEntry } from '../types/brief';
import { loadDraft, normalizeBackendApi, saveDraft, type PersistedDraft } from './storage';

const ITEM: BriefItem = {
  id: 'i-1',
  category: 'Dates',
  label: 'Deadline',
  value: 'Launch soon',
  status: 'unclear',
  source_quote: 'launch soon',
  edited_by_user: false,
};

function makeApi(overrides: Partial<AnalyzeResponse> = {}): AnalyzeResponse {
  return {
    items: [
      {
        id: 'i-1',
        label: 'Unclear',
        category: 'Dates',
        text: 'Launch soon',
        quote: 'launch soon',
        start_offset: 0,
        end_offset: 11,
        reason: 'Vague relative date',
        detail_keys: [],
        temporal_role: 'commitment',
        downgraded: false,
        reply_quote: null,
        confidence: 0.4,
      },
    ],
    rejected_claims: [],
    questions: [
      {
        id: 'q-1',
        priority: 'must',
        status: 'open',
        text: 'When exactly is launch?',
        linked_item_id: 'i-1',
        source_quote: 'launch soon',
        why: 'No explicit date',
      },
    ],
    brief_fields: {
      deadline: {
        key: 'deadline',
        label: 'Deadline',
        value: 'To be confirmed',
        confirmed: false,
        linked_item_ids: ['i-1'],
        quotes: ['launch soon'],
      },
    },
    checklist: [
      {
        id: 'c-1',
        key: 'deliverable_homepage',
        label: 'Homepage',
        category: 'Deliverables',
        status: 'unclear',
        checked: false,
        text: 'Homepage',
        quote: null,
        linked_item_id: 'i-1',
      },
    ],
    contradictions: [
      {
        id: 'x-1',
        type: 'conflicting_deadline',
        description: 'Two conflicting launch dates',
        item_ids: ['i-1'],
        quotes: ['launch soon'],
      },
    ],
    metrics: {
      confidence_score: 0.4,
      verified_quotes: 1,
      total_proposed_quotes: 2,
      readiness_score: 35,
      confirmed_items: 0,
      total_items: 1,
      rejected_count: 1,
      retry_rounds: 0,
      contradiction_count: 1,
      quote_verification_rate: 0.5,
      readiness_band: 'low',
    },
    messages: { whatsapp: 'w', sms: 's', email: 'e' },
    guidance: {
      stage_hint: 'clarify_must_haves',
      next_action: 'Confirm the launch date',
      must_ask_remaining: 1,
      ready_to_send: false,
      priority_order: ['q-1'],
    },
    meta: null,
    project_type: 'website',
    ...overrides,
  };
}

const HISTORY_ENTRY: ChangeHistoryEntry = {
  id: 'chg::i-1::launch soon::r20-abcdef01',
  item_id: 'i-1',
  category: 'Dates',
  label: 'Deadline',
  previous_value: 'Launch soon',
  previous_status: 'unclear',
  proposed_value: 'October 18',
  proposed_status: 'confirmed',
  source_quote: 'launch soon',
  reply_quote: 'launch soon',
  decision: 'accepted',
  decided_at: 1_700_000_000_000,
  reason: null,
};

function createFakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    get length() {
      return map.size;
    },
  } as unknown as Storage;
}

function stubStorage(): Storage {
  const storage = createFakeStorage();
  vi.stubGlobal('window', { localStorage: storage });
  return storage;
}

function baseDraft(overrides: Partial<PersistedDraft> = {}): PersistedDraft {
  return {
    sourceText: 'client message',
    items: [ITEM],
    verification: null,
    updatedAt: 1,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('draft backend response persistence', () => {
  it('saves and restores the complete backend response', () => {
    stubStorage();
    const api = makeApi();

    saveDraft(baseDraft({ backendApi: api }));
    const loaded = loadDraft();

    expect(loaded).not.toBeNull();
    expect(loaded?.backendApi).toEqual(api);
  });

  it('restores contradictions, questions, checklist and guidance', () => {
    stubStorage();
    saveDraft(baseDraft({ backendApi: makeApi() }));
    const api = loadDraft()?.backendApi;
    expect(api).toBeDefined();
    if (!api) return;

    // The restored response drives the same backend-derived view surfaces as a live analysis.
    const questions = mapBackendQuestions(api.questions);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ id: 'q-1', blocker: 'must-ask', why: 'No explicit date' });

    const checklist = mapBackendChecklist(api.checklist);
    expect(checklist).toHaveLength(1);
    expect(checklist[0]).toMatchObject({ id: 'c-1', checked: false, category: 'Deliverables' });

    const contradictions = mapBackendContradictions(api.contradictions, api.items, api.questions);
    expect(contradictions).toHaveLength(1);
    expect(contradictions[0]).toMatchObject({ id: 'x-1', description: 'Two conflicting launch dates' });
    expect(contradictions[0]?.sides[0]?.itemId).toBe('i-1');

    const guidance = summarizeGuidance(api.guidance);
    expect(guidance).toMatchObject({ nextAction: 'Confirm the launch date', mustAskRemaining: 1 });
  });

  it('restores Task 5 change history alongside the backend response', () => {
    stubStorage();
    saveDraft(baseDraft({ backendApi: makeApi(), history: [HISTORY_ENTRY] }));

    const loaded = loadDraft();

    expect(loaded?.backendApi?.project_type).toBe('website');
    expect(loaded?.history).toHaveLength(1);
    expect(loaded?.history?.[0]).toMatchObject({
      decision: 'accepted',
      previous_value: 'Launch soon',
      proposed_value: 'October 18',
    });
  });

  it('loads older drafts that have no backend response', () => {
    stubStorage();
    // A pre-Task-6 draft: valid sourceText/items, no backendApi, no history.
    saveDraft(baseDraft());

    const loaded = loadDraft();

    expect(loaded).not.toBeNull();
    expect(loaded?.sourceText).toBe('client message');
    expect(loaded?.backendApi).toBeUndefined();
    expect(loaded?.history).toBeUndefined();
  });

  it('replaces stale persisted analysis data when a new analysis is saved', () => {
    stubStorage();
    saveDraft(baseDraft({ backendApi: makeApi({ project_type: 'analysis-A' }) }));
    expect(loadDraft()?.backendApi?.project_type).toBe('analysis-A');

    // A new analysis overwrites the single draft slot with its own response.
    saveDraft(baseDraft({ backendApi: makeApi({ project_type: 'analysis-B' }) }));

    const loaded = loadDraft();
    expect(loaded?.backendApi?.project_type).toBe('analysis-B');
    expect(loaded?.backendApi?.project_type).not.toBe('analysis-A');
  });
});

describe('malformed persisted backend data', () => {
  it('rejects malformed shapes in normalizeBackendApi without throwing', () => {
    const valid = makeApi();

    expect(normalizeBackendApi(undefined)).toBeUndefined();
    expect(normalizeBackendApi(null)).toBeUndefined();
    expect(normalizeBackendApi('not-an-object')).toBeUndefined();
    expect(normalizeBackendApi(42)).toBeUndefined();
    expect(normalizeBackendApi([])).toBeUndefined();
    // Missing required array/object fields.
    expect(normalizeBackendApi({})).toBeUndefined();
    expect(normalizeBackendApi({ items: [], questions: [] })).toBeUndefined();
    expect(normalizeBackendApi({ ...valid, contradictions: 'nope' })).toBeUndefined();
    expect(normalizeBackendApi({ ...valid, brief_fields: [] })).toBeUndefined();
    expect(normalizeBackendApi({ ...valid, metrics: null })).toBeUndefined();
    // A structurally valid response is preserved.
    expect(normalizeBackendApi(valid)).toEqual(valid);
  });

  it('drops a malformed persisted backend response but still loads the rest of the draft', () => {
    const storage = stubStorage();
    // Simulate a corrupted draft written directly to storage.
    const corrupted = {
      ...baseDraft({ history: [HISTORY_ENTRY] }),
      backendApi: { items: 'broken', questions: null },
    };
    storage.setItem('briefready_verifier_draft_v2', JSON.stringify(corrupted));

    const loaded = loadDraft();

    expect(loaded).not.toBeNull();
    expect(loaded?.sourceText).toBe('client message');
    expect(loaded?.items).toHaveLength(1);
    // Malformed backend data is dropped rather than trusted or crashing the app.
    expect(loaded?.backendApi).toBeUndefined();
    // Task 5 history is unaffected.
    expect(loaded?.history).toHaveLength(1);
  });

  it('returns null for entirely unparseable persisted data', () => {
    const storage = stubStorage();
    storage.setItem('briefready_verifier_draft_v2', '{ not valid json');

    expect(loadDraft()).toBeNull();
  });
});

describe('malformed nested backend data', () => {
  it('rejects responses whose array elements are not usable objects', () => {
    const valid = makeApi();

    expect(normalizeBackendApi({ ...valid, items: [null] })).toBeUndefined();
    expect(normalizeBackendApi({ ...valid, items: [{ id: 'i-1' }] })).toBeUndefined();
    expect(normalizeBackendApi({ ...valid, checklist: ['nope'] })).toBeUndefined();
    // Unknown question status would crash the questions badge lookup.
    expect(
      normalizeBackendApi({ ...valid, questions: [{ id: 'q', text: 't', status: 'unknown' }] })
    ).toBeUndefined();
    expect(normalizeBackendApi({ ...valid, questions: [{ id: 'q', text: 't' }] })).toBeUndefined();
    // `type` is `.replace`d and `item_ids`/`quotes` are iterated by the UI.
    expect(
      normalizeBackendApi({ ...valid, contradictions: [{ ...valid.contradictions[0], type: 7 }] })
    ).toBeUndefined();
    expect(
      normalizeBackendApi({ ...valid, contradictions: [{ ...valid.contradictions[0], quotes: 'x' }] })
    ).toBeUndefined();
    expect(
      normalizeBackendApi({ ...valid, contradictions: [{ ...valid.contradictions[0], item_ids: 'x' }] })
    ).toBeUndefined();
  });

  it('rejects malformed nested metrics and brief fields', () => {
    const valid = makeApi();

    expect(normalizeBackendApi({ ...valid, metrics: {} })).toBeUndefined();
    expect(
      normalizeBackendApi({ ...valid, metrics: { ...valid.metrics, readiness_score: 'high' } })
    ).toBeUndefined();
    expect(
      normalizeBackendApi({ ...valid, metrics: { ...valid.metrics, confirmed_items: Number.NaN } })
    ).toBeUndefined();
    // A brief field value that is not an object would crash `mapBackendBriefFields`.
    expect(normalizeBackendApi({ ...valid, brief_fields: { deadline: null } })).toBeUndefined();
    expect(normalizeBackendApi({ ...valid, brief_fields: { deadline: { key: 'deadline' } } })).toBeUndefined();
    expect(
      normalizeBackendApi({
        ...valid,
        brief_fields: { deadline: { ...valid.brief_fields.deadline, confirmed: 'yes' } },
      })
    ).toBeUndefined();
  });

  it('rejects malformed messages and guidance but allows absent optional sections', () => {
    const valid = makeApi();

    // `selectClientMessage` calls `.trim()` on the channel value.
    expect(normalizeBackendApi({ ...valid, messages: { whatsapp: 5, email: 'e' } })).toBeUndefined();
    expect(
      normalizeBackendApi({ ...valid, guidance: { ...valid.guidance, ready_to_send: 'nope' } })
    ).toBeUndefined();
    // Optional sections may be present-and-null or absent.
    expect(normalizeBackendApi({ ...valid, messages: null, guidance: null })).toBeDefined();
    expect(normalizeBackendApi({ ...valid, messages: undefined, guidance: undefined })).toBeDefined();
  });

  it('never throws on hostile nested values', () => {
    const valid = makeApi();
    const hostile: unknown[] = [
      { ...valid, items: [undefined, null, 42] },
      { ...valid, brief_fields: { a: 'x', b: 7 } },
      { ...valid, metrics: [] },
      { ...valid, messages: 'oops' },
      { ...valid, guidance: 123 },
      { ...valid, contradictions: [[]] },
    ];

    for (const value of hostile) {
      expect(() => normalizeBackendApi(value)).not.toThrow();
      expect(normalizeBackendApi(value)).toBeUndefined();
    }
  });

  it('drops a draft with malformed nested backend data but keeps Task 5 history', () => {
    const storage = stubStorage();
    const valid = makeApi();
    const corrupted = {
      ...baseDraft({ history: [HISTORY_ENTRY] }),
      backendApi: {
        ...valid,
        contradictions: [{ id: 'x-1', type: null, item_ids: [], quotes: [] }],
      },
    };
    storage.setItem('briefready_verifier_draft_v2', JSON.stringify(corrupted));

    const loaded = loadDraft();

    expect(loaded).not.toBeNull();
    expect(loaded?.backendApi).toBeUndefined();
    expect(loaded?.history).toHaveLength(1);
  });
});
