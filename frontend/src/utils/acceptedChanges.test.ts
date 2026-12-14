import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalyzeResponse } from '../types/api';
import type { BriefItem, ChangeHistoryEntry, ReplyUpdateProposal } from '../types/brief';
import {
  applyAcceptedProposal,
  deriveAcceptedChangesOverlay,
  statusForProposal,
} from './acceptedChanges';
import { recordAcceptedChange, recordRejectedProposal } from './changeHistory';
import { loadDraft, saveDraft, type PersistedDraft } from './storage';

const ITEM: BriefItem = {
  id: 'i-deadline',
  category: 'Dates',
  label: 'Deadline',
  value: 'To be confirmed',
  status: 'missing',
  source_quote: '',
  edited_by_user: false,
};

const UNRELATED_ITEM: BriefItem = {
  id: 'i-pages',
  category: 'Deliverables',
  label: 'Pages',
  value: '5 pages',
  status: 'confirmed',
  source_quote: '5-page site',
  edited_by_user: false,
};

const PROPOSAL: ReplyUpdateProposal = {
  item_id: 'i-deadline',
  category: 'Dates',
  current_label: 'Missing',
  proposed_label: 'Confirmed',
  current_text: 'Target launch is unspecified',
  proposed_text: 'October 20',
  reply_quote: 'Launch moved to October 20.',
  start_offset: 0,
  end_offset: 25,
  verified: true,
  reason: 'Verified against exact client reply sentence.',
};

const DECIDED_AT = 1_700_000_000_000;

function apiItem(
  id: string,
  overrides: Partial<AnalyzeResponse['items'][number]> = {}
): AnalyzeResponse['items'][number] {
  return {
    id,
    label: 'Missing' as const,
    category: 'Dates',
    text: 'Target launch is unspecified',
    quote: null,
    start_offset: null,
    end_offset: null,
    reason: '',
    detail_keys: ['deadline'],
    temporal_role: 'commitment' as const,
    downgraded: false,
    reply_quote: null,
    confidence: 1,
    ...overrides,
  };
}

function makeResponse(): AnalyzeResponse {
  return {
    items: [
      apiItem('i-deadline'),
      apiItem('i-pages', {
        label: 'Confirmed',
        category: 'Pages',
        text: '5-page site',
        quote: '5-page site',
        detail_keys: ['pages'],
        temporal_role: 'format',
      }),
    ],
    rejected_claims: [],
    questions: [
      {
        id: 'q-deadline',
        priority: 'must',
        status: 'open',
        text: 'What is the launch date?',
        linked_item_id: 'i-deadline',
        source_quote: null,
        why: 'Missing deadline',
      },
      {
        id: 'q-c-1',
        priority: 'must',
        status: 'open',
        text: 'The deadline conflicts with the scope — which matters most?',
        linked_item_id: null,
        source_quote: null,
        why: 'Contradiction follow-up',
      },
      {
        id: 'q-other',
        priority: 'nice',
        status: 'open',
        text: 'Anything else?',
        linked_item_id: 'i-pages',
        source_quote: null,
        why: null,
      },
    ],
    brief_fields: {
      deadline: {
        key: 'deadline',
        label: 'Deadline',
        value: 'To be confirmed',
        confirmed: false,
        linked_item_ids: [],
        quotes: [],
      },
      pages: {
        key: 'pages',
        label: 'Scope & Pages',
        value: '5-page site',
        confirmed: true,
        linked_item_ids: ['i-pages'],
        quotes: ['5-page site'],
      },
      features: {
        key: 'features',
        label: 'Features & Deliverables',
        value: '5-page site with launch on October 20',
        confirmed: true,
        linked_item_ids: ['i-deadline', 'i-pages'],
        quotes: ['5-page site', 'October 20'],
      },
    },
    checklist: [
      {
        id: 'check-deadline',
        key: 'deadline',
        label: 'Deadline',
        category: 'Dates',
        status: 'missing',
        checked: false,
        text: 'Target launch is unspecified',
        quote: null,
        linked_item_id: 'i-deadline',
      },
      {
        id: 'check-pages',
        key: 'pages',
        label: 'Pages',
        category: 'Scope',
        status: 'confirmed',
        checked: false,
        text: '5-page site',
        quote: '5-page site',
        linked_item_id: 'i-pages',
      },
    ],
    contradictions: [
      {
        id: 'c-1',
        type: 'conflicting_deadline',
        description: 'The deadline conflicts with the scope.',
        item_ids: ['i-deadline', 'i-pages'],
        quotes: ['October 20', '5-page site'],
      },
      {
        id: 'c-2',
        type: 'conflicting_budget',
        description: 'Unrelated contradiction.',
        item_ids: ['i-other'],
        quotes: [],
      },
    ],
    metrics: {
      confidence_score: 91,
      verified_quotes: 2,
      total_proposed_quotes: 2,
      readiness_score: 60,
      confirmed_items: 1,
      total_items: 2,
      rejected_count: 0,
      retry_rounds: 0,
      contradiction_count: 2,
      quote_verification_rate: 1,
      readiness_band: 'medium',
    },
    messages: { whatsapp: 'Original message', sms: 'Original message', email: 'Original message' },
    guidance: {
      stage_hint: 'clarify_must_haves',
      next_action: 'Confirm the deadline.',
      must_ask_remaining: 1,
      ready_to_send: false,
      priority_order: ['i-deadline'],
    },
    meta: null,
    project_type: 'website',
  };
}

function acceptedHistory(): ChangeHistoryEntry[] {
  return recordAcceptedChange([], ITEM, PROPOSAL, DECIDED_AT);
}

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('accepted proposal application', () => {
  it('updates the intended requirement and records the decision', () => {
    const history = acceptedHistory();
    const next = applyAcceptedProposal(
      [ITEM, UNRELATED_ITEM],
      history,
      PROPOSAL,
      DECIDED_AT + 1
    );

    const updated = next.items.find((item) => item.id === 'i-deadline');
    expect(updated).toMatchObject({
      value: 'October 20',
      status: 'confirmed',
      reply_quote: 'Launch moved to October 20.',
      edited_by_user: true,
    });
    expect(statusForProposal(PROPOSAL)).toBe('confirmed');
  });

  it('leaves unrelated requirements unchanged', () => {
    const next = applyAcceptedProposal([ITEM, UNRELATED_ITEM], [], PROPOSAL, DECIDED_AT);

    expect(next.items.find((item) => item.id === 'i-pages')).toEqual(UNRELATED_ITEM);
  });

  it('preserves existing reply-history behaviour, source evidence and ordering', () => {
    const pending = recordAcceptedChange([], ITEM, PROPOSAL, DECIDED_AT);
    const rejected = recordRejectedProposal(
      pending,
      UNRELATED_ITEM,
      { ...PROPOSAL, item_id: 'i-pages', reply_quote: 'Keep the pages as discussed.' },
      'Not applicable',
      DECIDED_AT + 1
    );
    const next = applyAcceptedProposal([ITEM, UNRELATED_ITEM], rejected, PROPOSAL, DECIDED_AT + 2);

    // The already-accepted entry is not duplicated or reordered.
    expect(next.history.map((entry) => entry.decision)).toEqual(['accepted', 'rejected']);
    expect(next.history[0]).toMatchObject({
      previous_value: 'To be confirmed',
      previous_status: 'missing',
      proposed_value: 'October 20',
      source_quote: null,
      reply_quote: 'Launch moved to October 20.',
    });
  });
});

describe('accepted-changes overlay', () => {
  it('updates a brief field only when the link is unambiguous', () => {
    const overlay = deriveAcceptedChangesOverlay(makeResponse(), acceptedHistory());
    const deadline = overlay.briefFields.find((field) => field.key === 'deadline');

    // The backend field has no link, so the accepted missing-item change cannot be mapped
    // without guessing. It stays the original value and is reported as unmapped.
    expect(deadline).toMatchObject({
      value: 'To be confirmed',
      provenance: 'backend',
    });
    expect(overlay.hasUnmappedAcceptedChange).toBe(true);

    const linked = makeResponse();
    linked.brief_fields.deadline = {
      key: 'deadline',
      label: 'Deadline',
      value: 'To be confirmed',
      confirmed: false,
      linked_item_ids: ['i-deadline'],
      quotes: [],
    };
    const linkedOverlay = deriveAcceptedChangesOverlay(linked, acceptedHistory());
    const linkedField = linkedOverlay.briefFields.find((field) => field.key === 'deadline');

    expect(linkedField).toMatchObject({
      key: 'deadline',
      value: 'October 20',
      confirmed: true,
      provenance: 'accepted-reply',
      originalValue: 'To be confirmed',
      replyQuote: 'Launch moved to October 20.',
    });
  });

  it('does not fabricate a field update when the relationship is ambiguous', () => {
    const overlay = deriveAcceptedChangesOverlay(makeResponse(), acceptedHistory());
    const features = overlay.briefFields.find((field) => field.key === 'features');

    expect(features).toMatchObject({
      value: '5-page site with launch on October 20',
      provenance: 'stale-ambiguous',
      acceptedEntryId: null,
      replyQuote: null,
    });
    // The unrelated, single-item field is still shown as backend analysis.
    expect(overlay.briefFields.find((field) => field.key === 'pages')).toMatchObject({
      value: '5-page site',
      provenance: 'backend',
    });
  });

  it('flags affected contradictions without resolving or rewriting them', () => {
    const response = makeResponse();
    const before = JSON.stringify(response);
    const overlay = deriveAcceptedChangesOverlay(response, acceptedHistory());

    expect(overlay.affectedContradictionIds).toEqual(['c-1']);
    expect(overlay.affectedContradictionIds).not.toContain('c-2');
    // Detection data is evidence: it must remain byte-for-byte untouched.
    expect(JSON.stringify(response)).toBe(before);
    expect(response.contradictions).toHaveLength(2);
  });

  it('flags affected checklist entries without completing them', () => {
    const response = makeResponse();
    const overlay = deriveAcceptedChangesOverlay(response, acceptedHistory());

    expect(overlay.affectedChecklistIds).toEqual(['check-deadline']);
    expect(overlay.affectedChecklistIds).not.toContain('check-pages');
    // Acceptance is not a completion signal.
    const deadline = response.checklist.find((entry) => entry.id === 'check-deadline');
    expect(deadline).toMatchObject({ status: 'missing', checked: false });
  });

  it('reports stale metrics provenance instead of inventing recalculated numbers', () => {
    const response = makeResponse();
    const overlay = deriveAcceptedChangesOverlay(response, acceptedHistory());

    expect(overlay.hasAcceptedChanges).toBe(true);
    expect(overlay.acceptedCount).toBe(1);
    // The original metrics are preserved unchanged; the UI labels them as original analysis.
    expect(response.metrics.readiness_score).toBe(60);
    expect(response.metrics.confirmed_items).toBe(1);
  });

  it('keeps question provenance accurate for directly linked and contradiction-linked rows', () => {
    const overlay = deriveAcceptedChangesOverlay(makeResponse(), acceptedHistory());

    expect(overlay.affectedQuestionIds).toContain('q-deadline');
    expect(overlay.affectedQuestionIds).toContain('q-c-1');
    expect(overlay.affectedQuestionIds).not.toContain('q-other');
    // Generated messages themselves are never rewritten locally.
    expect(makeResponse().messages?.whatsapp).toBe('Original message');
  });

  it('ignores rejected proposals and leaves the brief untouched', () => {
    const rejected = recordRejectedProposal([], ITEM, PROPOSAL, 'Client retracted it', DECIDED_AT);
    const overlay = deriveAcceptedChangesOverlay(makeResponse(), rejected);

    expect(overlay.hasAcceptedChanges).toBe(false);
    expect(overlay.acceptedCount).toBe(0);
    expect(overlay.briefFields.every((field) => field.provenance === 'backend')).toBe(true);
    expect(overlay.affectedChecklistIds).toEqual([]);
    expect(overlay.affectedContradictionIds).toEqual([]);
  });

  it('resets overlays when a new analysis starts with no history', () => {
    const overlay = deriveAcceptedChangesOverlay(makeResponse(), []);

    expect(overlay.hasAcceptedChanges).toBe(false);
    expect(overlay.acceptedCount).toBe(0);
    expect(overlay.hasUnmappedAcceptedChange).toBe(false);
    expect(overlay.briefFields.find((field) => field.key === 'deadline')?.value).toBe(
      'To be confirmed'
    );
  });

  it('survives persistence and reload with provenance intact', () => {
    vi.stubGlobal('window', { localStorage: createFakeStorage() });
    const response = makeResponse();
    // A field the accepted item is unambiguously linked to.
    response.brief_fields.deadline.linked_item_ids = ['i-deadline'];
    const history = acceptedHistory();
    const draft: PersistedDraft = {
      sourceText: 'client message',
      items: [ITEM, UNRELATED_ITEM],
      verification: null,
      history,
      backendApi: response,
      updatedAt: 1,
    };

    saveDraft(draft);
    const loaded = loadDraft();
    const overlay = deriveAcceptedChangesOverlay(loaded?.backendApi, loaded?.history);

    const deadline = overlay.briefFields.find((field) => field.key === 'deadline');
    expect(deadline).toMatchObject({
      value: 'October 20',
      provenance: 'accepted-reply',
      replyQuote: 'Launch moved to October 20.',
    });
    expect(overlay.affectedChecklistIds).toEqual(['check-deadline']);
  });

  it('returns a safe empty overlay when no backend analysis exists', () => {
    const overlay = deriveAcceptedChangesOverlay(null, acceptedHistory());

    expect(overlay.hasAcceptedChanges).toBe(true);
    expect(overlay.acceptedCount).toBe(1);
    expect(overlay.briefFields).toEqual([]);
    expect(overlay.affectedChecklistIds).toEqual([]);
    expect(overlay.affectedContradictionIds).toEqual([]);
    expect(overlay.affectedQuestionIds).toEqual([]);
  });

  it('does not mutate the persisted analysis snapshot', () => {
    const response = makeResponse();
    const before = JSON.stringify(response);
    deriveAcceptedChangesOverlay(response, acceptedHistory());

    expect(JSON.stringify(response)).toBe(before);
  });
});
