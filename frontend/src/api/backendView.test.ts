import { describe, expect, it } from 'vitest';
import {
  mapBackendBriefFields,
  mapBackendChecklist,
  mapBackendContradictions,
  mapBackendQuestions,
  questionContextLines,
  resolveClientMessage,
  seedChecklistChecked,
  seedContradictionReviews,
  seedQuestionSelections,
  selectClientMessage,
  summarizeGuidance,
  toggleContradictionReview,
} from './backendView';
import type { BriefItem as ViewBriefItem } from '../types/brief';
import type {
  BriefField,
  BriefItem,
  ChecklistItem,
  ClientMessages,
  ContradictionFlag,
  Guidance,
  QuestionItem,
} from '../types/api';

/** Contract-accurate fixtures mirroring what POST /api/analyze returns. */
const BRIEF_FIELDS: Record<string, BriefField> = {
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
};

const CHECKLIST: ChecklistItem[] = [
  {
    id: 'check-deadline',
    key: 'deadline',
    label: 'Deadline',
    category: 'Dates',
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
    category: 'Constraints',
    status: 'missing',
    checked: false,
    text: 'No project budget or cap is stated',
    quote: null,
    linked_item_id: 'missing-budget',
  },
];

const QUESTIONS: QuestionItem[] = [
  {
    id: 'q-budget',
    priority: 'must',
    status: 'open',
    text: 'What is the approved budget range or cap for this website?',
    linked_item_id: 'missing-budget',
    source_quote: null,
    why: 'Not stated in the client request',
  },
  {
    id: 'q-modern',
    priority: 'nice',
    status: 'answered',
    text: 'What does "modern" mean in measurable terms?',
    linked_item_id: 'i-modern',
    source_quote: 'modern',
    why: 'Vague term',
  },
];

const MESSAGES: ClientMessages = {
  whatsapp: 'Hi! Confirmed so far: October 18.',
  sms: 'Thanks for the website brief (1 confirmed).',
  email: 'Subject: Quick confirmation on your website brief',
};

const GUIDANCE: Guidance = {
  stage_hint: 'clarify_must_haves',
  next_action: 'Review or send 1 must-ask question(s) to the client.',
  must_ask_remaining: 1,
  ready_to_send: false,
  priority_order: ['missing-budget'],
};

/** Fill an api `BriefItem` with contract defaults, overriding only what a test cares about. */
function apiItem(overrides: Partial<BriefItem> & Pick<BriefItem, 'id' | 'text'>): BriefItem {
  return {
    label: 'Confirmed',
    category: 'Constraints',
    quote: null,
    start_offset: null,
    end_offset: null,
    reason: '',
    detail_keys: [],
    temporal_role: null,
    downgraded: false,
    reply_quote: null,
    confidence: 1,
    ...overrides,
  };
}

const CONTRADICTION_ITEMS: BriefItem[] = [
  apiItem({
    id: 'i-fast',
    text: 'Launch in 2 weeks',
    category: 'Dates',
    label: 'Confirmed',
    quote: 'need it live in 2 weeks',
  }),
  apiItem({
    id: 'i-enterprise',
    text: 'Enterprise-grade scope',
    category: 'Features',
    label: 'Unclear',
    quote: 'full enterprise build',
  }),
  apiItem({
    id: 'i-budget',
    text: 'Budget under $5k',
    category: 'Constraints',
    quote: 'we only have $5k',
  }),
];

const CONTRADICTIONS: ContradictionFlag[] = [
  {
    id: 'contradiction-timeline-urgency',
    type: 'conflicting_timeline_urgency',
    description: 'A 2-week launch is requested alongside enterprise-grade scope.',
    item_ids: ['i-fast', 'i-enterprise'],
    quotes: ['need it live in 2 weeks', 'full enterprise build'],
  },
  {
    id: 'contradiction-budget',
    type: 'conflicting_budget',
    description: 'Budget under $5k conflicts with the requested scope.',
    item_ids: ['i-budget', 'i-enterprise'],
    quotes: ['we only have $5k'],
  },
];

const CONTRADICTION_QUESTIONS: QuestionItem[] = [
  {
    id: 'q-contradiction-timeline-urgency',
    priority: 'must',
    status: 'open',
    text: 'We noticed a potential conflict (...) — which priority should take precedence?',
    linked_item_id: 'i-fast',
    source_quote: 'need it live in 2 weeks',
    why: 'Contradiction detected',
  },
];

describe('mapBackendBriefFields', () => {
  it('preserves backend labels, values, completeness and evidence quotes', () => {
    const rows = mapBackendBriefFields(BRIEF_FIELDS);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      key: 'deadline',
      label: 'Deadline',
      value: 'October 18',
      confirmed: true,
      quotes: ['target launch is October 18'],
    });
    expect(rows[1]).toMatchObject({
      key: 'budget',
      label: 'Budget',
      value: 'To be confirmed',
      confirmed: false,
      quotes: [],
    });
  });

  it('keeps the backend field ordering', () => {
    expect(mapBackendBriefFields(BRIEF_FIELDS).map((r) => r.key)).toEqual(['deadline', 'budget']);
  });
});

describe('mapBackendChecklist', () => {
  it('preserves backend checklist status, category, text and quote (no client-side rebuild)', () => {
    const rows = mapBackendChecklist(CHECKLIST);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'check-deadline',
      label: 'Deadline',
      category: 'Dates',
      status: 'confirmed',
      text: 'October 18',
      quote: 'target launch is October 18',
      checked: false,
    });
    expect(rows[1]).toMatchObject({
      id: 'check-budget',
      status: 'missing',
      quote: null,
    });
  });

  it('applies local checkbox overrides without mutating the backend checklist', () => {
    const rows = mapBackendChecklist(CHECKLIST, { 'check-deadline': true });

    expect(rows[0]?.checked).toBe(true);
    // Backend source object is untouched.
    expect(CHECKLIST[0]?.checked).toBe(false);
  });
});

describe('mapBackendQuestions', () => {
  it('preserves question text, priority, status, rationale and quote', () => {
    const rows = mapBackendQuestions(QUESTIONS);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'q-budget',
      blocker: 'must-ask',
      status: 'open',
      text: 'What is the approved budget range or cap for this website?',
      why: 'Not stated in the client request',
      quote: null,
    });
    expect(rows[1]).toMatchObject({
      id: 'q-modern',
      blocker: 'nice-to-ask',
      status: 'answered',
      why: 'Vague term',
      quote: 'modern',
    });
  });
});

describe('questionContextLines', () => {
  it('shows rationale and evidence independently when both are present', () => {
    // Regression guard: `why ?? quote` used to hide the quote whenever a rationale existed.
    expect(questionContextLines({ why: 'Vague term', quote: 'modern' })).toEqual([
      'Vague term',
      '“modern”',
    ]);
  });

  it('shows only the rationale when there is no quote', () => {
    expect(questionContextLines({ why: 'Not stated in the client request', quote: null })).toEqual([
      'Not stated in the client request',
    ]);
  });

  it('shows only the quoted evidence when there is no rationale', () => {
    expect(questionContextLines({ why: null, quote: 'launch soon' })).toEqual(['“launch soon”']);
  });

  it('shows nothing when neither is present', () => {
    expect(questionContextLines({ why: null, quote: null })).toEqual([]);
  });
});

describe('seedChecklistChecked', () => {
  it('seeds checkbox state straight from the backend checklist', () => {
    expect(seedChecklistChecked(CHECKLIST)).toEqual({
      'check-deadline': false,
      'check-budget': false,
    });
  });

  it('resets overrides for a new analysis even when checklist ids overlap', () => {
    // First analysis: user checked the deadline entry.
    const firstOverrides = seedChecklistChecked(CHECKLIST);
    const afterToggle = { ...firstOverrides, 'check-deadline': true };

    // A second analysis returns a checklist that reuses the same id but is unchecked.
    const second = seedChecklistChecked([
      { ...CHECKLIST[0]!, checked: false },
    ]);

    expect(second).toEqual({ 'check-deadline': false });
    // The stale override from the previous analysis is not carried over.
    expect(afterToggle['check-deadline']).toBe(true);
    expect(second['check-deadline']).toBe(false);
  });

  it('returns an empty map for a missing checklist', () => {
    expect(seedChecklistChecked(null)).toEqual({});
    expect(seedChecklistChecked(undefined)).toEqual({});
    expect(seedChecklistChecked([])).toEqual({});
  });
});

describe('summarizeGuidance', () => {
  it('summarises backend guidance for display', () => {
    const summary = summarizeGuidance(GUIDANCE);

    expect(summary).not.toBeNull();
    expect(summary).toMatchObject({
      stageHint: 'clarify_must_haves',
      stageLabel: 'Clarify must-haves',
      nextAction: 'Review or send 1 must-ask question(s) to the client.',
      mustAskRemaining: 1,
      readyToSend: false,
    });
  });

  it('returns null when guidance is null or undefined (never invents guidance)', () => {
    expect(summarizeGuidance(null)).toBeNull();
    expect(summarizeGuidance(undefined)).toBeNull();
  });

  it('falls back to the raw stage hint for unknown stages', () => {
    const summary = summarizeGuidance({ ...GUIDANCE, stage_hint: 'brand_new_stage' });
    expect(summary?.stageLabel).toBe('brand_new_stage');
  });
});

describe('selectClientMessage', () => {
  it('uses the backend message for the active channel', () => {
    expect(selectClientMessage(MESSAGES, 'whatsapp')).toBe(MESSAGES.whatsapp);
    expect(selectClientMessage(MESSAGES, 'email')).toBe(MESSAGES.email);
  });

  it('resolves the sms channel from the backend messages', () => {
    expect(selectClientMessage(MESSAGES, 'sms')).toBe(MESSAGES.sms);
  });

  it('returns null when there is no backend response so the caller can fall back', () => {
    expect(selectClientMessage(null, 'whatsapp')).toBeNull();
    expect(selectClientMessage(undefined, 'email')).toBeNull();
  });

  it('returns null for a blank channel message so the composer is not copied empty', () => {
    const blank: ClientMessages = { whatsapp: '   ', sms: '', email: '' };
    expect(selectClientMessage(blank, 'whatsapp')).toBeNull();
    expect(selectClientMessage(blank, 'email')).toBeNull();
    expect(selectClientMessage(blank, 'sms')).toBeNull();
  });
});

describe('seedQuestionSelections', () => {
  it('starts every backend question selected', () => {
    expect(seedQuestionSelections(QUESTIONS)).toEqual({
      'q-budget': true,
      'q-modern': true,
    });
  });

  it('resets prior deselections for a new analysis even when ids overlap', () => {
    // Previous analysis: user deselected the budget question.
    const afterDeselect = { 'q-budget': false, 'q-modern': true };

    // A second analysis returns questions reusing the same ids; selection must be fresh.
    const second = seedQuestionSelections(QUESTIONS.map((q) => ({ ...q })));

    expect(second).toEqual({ 'q-budget': true, 'q-modern': true });
    // The stale map from the previous analysis is untouched.
    expect(afterDeselect['q-budget']).toBe(false);
  });

  it('returns an empty map for missing or empty questions', () => {
    expect(seedQuestionSelections(null)).toEqual({});
    expect(seedQuestionSelections(undefined)).toEqual({});
    expect(seedQuestionSelections([])).toEqual({});
  });
});

/** View-model items with an unanswered item, so the local composer has something to recap. */
const VIEW_ITEMS: ViewBriefItem[] = [
  {
    id: 'c1',
    category: 'Deliverables',
    label: 'Site',
    value: '5-page marketing site',
    status: 'confirmed',
    source_quote: 'a marketing site',
    edited_by_user: false,
  },
  {
    id: 'm1',
    category: 'Constraints',
    label: 'Budget',
    value: 'Budget',
    status: 'missing',
    source_quote: '',
    edited_by_user: false,
    question: 'What is the approved budget?',
    blocker_level: 'must-ask',
  },
];

describe('resolveClientMessage', () => {
  it('keeps the backend-generated client message available for every tone', () => {
    expect(resolveClientMessage(MESSAGES, VIEW_ITEMS, 'whatsapp')).toBe(MESSAGES.whatsapp);
    expect(resolveClientMessage(MESSAGES, VIEW_ITEMS, 'sms')).toBe(MESSAGES.sms);
    expect(resolveClientMessage(MESSAGES, VIEW_ITEMS, 'email')).toBe(MESSAGES.email);
  });

  it('never replaces the backend message with a question-derived message', () => {
    // The composer would produce a numbered question list from the unanswered item; the resolved
    // client message must not be that list while a backend message exists.
    const resolved = resolveClientMessage(MESSAGES, VIEW_ITEMS, 'whatsapp');
    expect(resolved).not.toMatch(/^\d+\. /m);
    expect(resolved).toBe(MESSAGES.whatsapp);
  });

  it('falls back to the local composer when the backend response is absent', () => {
    const message = resolveClientMessage(null, VIEW_ITEMS, 'whatsapp');
    expect(message).toContain('5-page marketing site');
  });

  it('falls back when the backend channel message is blank', () => {
    const blank: ClientMessages = { whatsapp: '   ', sms: '', email: '' };
    expect(resolveClientMessage(blank, VIEW_ITEMS, 'email')).toContain('Subject:');
  });
});

describe('offline fallback stays distinguishable', () => {
  it('yields empty rows and null guidance when no backend response exists', () => {
    // The components branch on `Array.isArray(backendSurface)` / non-null guidance, so an
    // absent backend response must surface as "no backend data" rather than derived rows.
    expect(mapBackendBriefFields(null)).toEqual([]);
    expect(mapBackendChecklist(undefined)).toEqual([]);
    expect(mapBackendQuestions(null)).toEqual([]);
    expect(summarizeGuidance(null)).toBeNull();
    expect(selectClientMessage(null, 'whatsapp')).toBeNull();
  });
});

describe('empty backend collections do not crash', () => {
  it('handles empty brief fields, checklist and questions', () => {
    expect(mapBackendBriefFields({})).toEqual([]);
    expect(mapBackendChecklist([])).toEqual([]);
    expect(mapBackendQuestions([])).toEqual([]);
  });

  it('still returns a guidance summary when questions are empty', () => {
    const summary = summarizeGuidance({ ...GUIDANCE, must_ask_remaining: 0, ready_to_send: true });
    expect(summary?.mustAskRemaining).toBe(0);
    expect(summary?.readyToSend).toBe(true);
  });
});

describe('mapBackendContradictions', () => {
  it('maps the backend contradiction contract (type label, description, quotes verbatim)', () => {
    const rows = mapBackendContradictions(
      CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      CONTRADICTION_QUESTIONS
    );

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'contradiction-timeline-urgency',
      type: 'conflicting_timeline_urgency',
      typeLabel: 'Timeline urgency conflict',
      description: 'A 2-week launch is requested alongside enterprise-grade scope.',
      quotes: ['need it live in 2 weeks', 'full enterprise build'],
    });
  });

  it('resolves both conflicting sides from item_ids with their verified text and evidence', () => {
    const rows = mapBackendContradictions(
      CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      CONTRADICTION_QUESTIONS
    );
    const sides = rows[0]!.sides;

    expect(sides).toHaveLength(2);
    expect(sides[0]).toMatchObject({
      itemId: 'i-fast',
      label: 'Confirmed',
      category: 'Dates',
      text: 'Launch in 2 weeks',
      quote: 'need it live in 2 weeks',
    });
    expect(sides[1]).toMatchObject({
      itemId: 'i-enterprise',
      label: 'Unclear',
      category: 'Features',
      text: 'Enterprise-grade scope',
      quote: 'full enterprise build',
    });
    // Evidence quotes are kept verbatim and never re-paired onto a side by position.
    expect(rows[0]!.quotes).toEqual(['need it live in 2 weeks', 'full enterprise build']);
  });

  it('links the backend clarification question via the q-<id> convention', () => {
    const rows = mapBackendContradictions(
      CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      CONTRADICTION_QUESTIONS
    );

    expect(rows[0]!.relatedQuestionId).toBe('q-contradiction-timeline-urgency');
    expect(rows[0]!.relatedQuestionText).toContain('which priority should take precedence');
    // The backend generated no question for the budget contradiction.
    expect(rows[1]!.relatedQuestionId).toBeNull();
    expect(rows[1]!.relatedQuestionText).toBeNull();
  });

  it('handles missing evidence and unresolved item_ids gracefully', () => {
    const rows = mapBackendContradictions(
      [
        {
          id: 'contradiction-x',
          type: 'brand_new_type',
          description: 'Unknown conflict',
          item_ids: ['id-that-does-not-resolve'],
          quotes: [],
        },
      ],
      CONTRADICTION_ITEMS,
      CONTRADICTION_QUESTIONS
    );

    expect(rows[0]!.sides).toEqual([]); // item_ids that resolve to no verified item are dropped
    expect(rows[0]!.quotes).toEqual([]); // no evidence supplied
    expect(rows[0]!.typeLabel).toBe('brand new type'); // unknown type falls back to a spaced label
    expect(rows[0]!.relatedQuestionId).toBeNull();
    expect(rows[0]!.relatedQuestionText).toBeNull();
  });

  it('keeps a side quote null when the verified item has no quote', () => {
    const items = [apiItem({ id: 'i-1', text: 'No quote item', quote: null })];
    const rows = mapBackendContradictions(
      [{ id: 'c', type: 'conflicting_budget', description: 'd', item_ids: ['i-1'], quotes: [] }],
      items,
      []
    );

    expect(rows[0]!.sides[0]!.quote).toBeNull();
  });

  it('returns an empty list for missing or empty contradictions', () => {
    expect(mapBackendContradictions([], CONTRADICTION_ITEMS, CONTRADICTION_QUESTIONS)).toEqual([]);
    expect(mapBackendContradictions(null, null, null)).toEqual([]);
    expect(mapBackendContradictions(undefined, undefined, undefined)).toEqual([]);
  });

  it('does not mutate the backend contradiction objects', () => {
    const before = JSON.stringify(CONTRADICTIONS);
    mapBackendContradictions(CONTRADICTIONS, CONTRADICTION_ITEMS, CONTRADICTION_QUESTIONS);
    expect(JSON.stringify(CONTRADICTIONS)).toBe(before);
  });
});

describe('mapBackendContradictions — linked vs. empty item_ids', () => {
  // A valid backend contradiction whose `item_ids` is empty (the UI must not silently omit it).
  const EMPTY_LINK_CONTRADICTIONS: ContradictionFlag[] = [
    {
      id: 'contradiction-timeline-urgency',
      type: 'conflicting_timeline_urgency',
      description: 'Conflicting timeline and urgency requirements.',
      item_ids: [],
      quotes: ['tomorrow', 'no rush'],
    },
  ];
  const EMPTY_LINK_QUESTIONS: QuestionItem[] = [
    {
      id: 'q-contradiction-timeline-urgency',
      priority: 'must',
      status: 'open',
      text: 'Timing conflicts — which should take precedence?',
      linked_item_id: null,
      source_quote: 'no rush',
      why: 'Contradiction detected',
    },
  ];

  it('resolves the linked-requirement display when item_ids are present', () => {
    const rows = mapBackendContradictions(
      CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      CONTRADICTION_QUESTIONS
    );

    // sides.length > 0 drives the existing linked-requirement display.
    expect(rows[0]!.sides.map((s) => s.itemId)).toEqual(['i-fast', 'i-enterprise']);
  });

  it('yields no sides (neutral-state condition) when item_ids is empty', () => {
    const rows = mapBackendContradictions(
      EMPTY_LINK_CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      EMPTY_LINK_QUESTIONS
    );

    expect(rows).toHaveLength(1);
    // sides.length === 0 is the condition that renders the neutral state; the frontend never
    // invents requirement ids or infers links from the quotes.
    expect(rows[0]!.sides).toEqual([]);
  });

  it('keeps the description, type label and quotes verbatim when item_ids is empty', () => {
    const rows = mapBackendContradictions(
      EMPTY_LINK_CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      EMPTY_LINK_QUESTIONS
    );

    expect(rows[0]!.description).toBe('Conflicting timeline and urgency requirements.');
    expect(rows[0]!.typeLabel).toBe('Timeline urgency conflict');
    expect(rows[0]!.quotes).toEqual(['tomorrow', 'no rush']);
  });

  it('keeps quotes and the clarification-question linkage in both cases', () => {
    const linked = mapBackendContradictions(
      CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      CONTRADICTION_QUESTIONS
    )[0]!;
    const empty = mapBackendContradictions(
      EMPTY_LINK_CONTRADICTIONS,
      CONTRADICTION_ITEMS,
      EMPTY_LINK_QUESTIONS
    )[0]!;

    // Linked case: quotes preserved verbatim and the q-<id> question is resolved.
    expect(linked.quotes).toEqual(['need it live in 2 weeks', 'full enterprise build']);
    expect(linked.relatedQuestionId).toBe('q-contradiction-timeline-urgency');
    expect(linked.relatedQuestionText).toContain('which priority should take precedence');

    // Empty-link case: quotes and the clarification-question linkage stay visible too.
    expect(empty.quotes).toEqual(['tomorrow', 'no rush']);
    expect(empty.relatedQuestionId).toBe('q-contradiction-timeline-urgency');
    expect(empty.relatedQuestionText).toBe('Timing conflicts — which should take precedence?');
  });

  it('leaves review/undo behaviour unaffected by empty item_ids', () => {
    const seeded = seedContradictionReviews(EMPTY_LINK_CONTRADICTIONS);
    expect(seeded).toEqual({ 'contradiction-timeline-urgency': false });

    const reviewed = toggleContradictionReview(seeded, 'contradiction-timeline-urgency');
    expect(reviewed['contradiction-timeline-urgency']).toBe(true);

    const undone = toggleContradictionReview(reviewed, 'contradiction-timeline-urgency');
    expect(undone['contradiction-timeline-urgency']).toBe(false);
    expect(seeded['contradiction-timeline-urgency']).toBe(false); // prior map untouched
  });
});

describe('contradiction review state', () => {
  it('seeds every contradiction as unreviewed', () => {
    expect(seedContradictionReviews(CONTRADICTIONS)).toEqual({
      'contradiction-timeline-urgency': false,
      'contradiction-budget': false,
    });
  });

  it('marks a contradiction reviewed and undoes it without mutating prior state', () => {
    const seeded = seedContradictionReviews(CONTRADICTIONS);
    const reviewed = toggleContradictionReview(seeded, 'contradiction-budget');

    expect(reviewed['contradiction-budget']).toBe(true);
    expect(seeded['contradiction-budget']).toBe(false); // prior map untouched

    const undone = toggleContradictionReview(reviewed, 'contradiction-budget');
    expect(undone['contradiction-budget']).toBe(false);
    expect(reviewed['contradiction-budget']).toBe(true); // prior map untouched
  });

  it('resets review state for a new analysis even when contradiction ids overlap', () => {
    const first = seedContradictionReviews(CONTRADICTIONS);
    const afterReview = toggleContradictionReview(first, 'contradiction-budget');
    expect(afterReview['contradiction-budget']).toBe(true);

    // A second analysis returns the same ids (fresh backend objects); the acknowledgement from
    // the previous analysis must not be inherited.
    const second = seedContradictionReviews(CONTRADICTIONS.map((c) => ({ ...c })));
    expect(second['contradiction-budget']).toBe(false);
    expect(second['contradiction-timeline-urgency']).toBe(false);
  });

  it('returns an empty map for missing or empty contradictions', () => {
    expect(seedContradictionReviews(null)).toEqual({});
    expect(seedContradictionReviews(undefined)).toEqual({});
    expect(seedContradictionReviews([])).toEqual({});
  });
});
