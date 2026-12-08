import { describe, expect, it } from 'vitest';
import type {
  BriefChecklistItem,
  BriefField,
  BriefItem,
  BriefQuestion,
  ReplyUpdateProposal,
  TemporalRole,
} from '../types/brief';
import { reconcileBriefFields, reconcileChecklist } from './checklist';
import { applyReplyProposal } from './replyMerge';
import { isDeadlineEvidence } from './temporal';

const missingDeadline: BriefItem = {
  id: 'deadline-1',
  category: 'Dates',
  label: 'Deadline',
  value: 'To be confirmed',
  status: 'missing',
  source_quote: '',
  edited_by_user: false,
  temporalRole: null,
};

const deadlineQuestion: BriefQuestion = {
  id: 'q-deadline',
  priority: 'must',
  status: 'open',
  text: 'When should the site launch?',
  linked_item_id: 'deadline-1',
  source_quote: null,
};

const missingFields: Record<string, BriefField> = {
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
    value: '5 pages',
    confirmed: true,
    linked_item_ids: ['pages-1'],
    quotes: ['5 pages'],
  },
};

function deadlineProposal(overrides: Partial<ReplyUpdateProposal> = {}): ReplyUpdateProposal {
  return {
    item_id: 'deadline-1',
    category: 'Deadline',
    current_label: 'Missing',
    proposed_label: 'Confirmed',
    current_text: 'To be confirmed',
    proposed_text: 'Launch is October 18',
    reply_quote: 'Launch is October 18',
    start_offset: 0,
    end_offset: 20,
    temporal_role: 'commitment',
    source_question_id: 'q-deadline',
    verified: true,
    reason: 'Verified reply',
    ...overrides,
  };
}

function dateItem(role: TemporalRole, quote = 'October 18'): BriefItem {
  return {
    id: `deadline-${role}`,
    category: 'Dates',
    label: 'Deadline',
    value: 'Confirmed date',
    status: 'confirmed',
    source_quote: quote,
    edited_by_user: false,
    temporalRole: role,
  };
}

describe('checklist reconciliation', () => {
  it('keeps the deadline banner after accepting a valid commitment-date proposal', () => {
    const nextItems = applyReplyProposal(
      [missingDeadline],
      deadlineProposal(),
      [deadlineQuestion]
    );
    const nextFields = reconcileBriefFields(nextItems, missingFields);

    expect(nextItems[0]).toMatchObject({
      status: 'confirmed',
      temporalRole: 'commitment',
      reply_quote: 'Launch is October 18',
    });
    expect(nextFields?.deadline).toMatchObject({
      confirmed: true,
      linked_item_ids: ['deadline-1'],
    });
    expect(nextFields?.deadline.value).toContain('October 18');
    expect(nextFields?.pages).toEqual(missingFields.pages);
  });

  it('never treats historical, reference, or format dates as deadlines', () => {
    for (const role of ['historical', 'reference', 'format'] as const) {
      const item = dateItem(role);
      const fields = reconcileBriefFields([item], {
        deadline: {
          ...missingFields.deadline,
          value: 'stale date',
          confirmed: true,
        },
      });

      expect(isDeadlineEvidence(item)).toBe(false);
      expect(fields?.deadline.confirmed).toBe(false);
      expect(fields?.deadline.value).toBe('To be confirmed');
    }
  });

  it('updates linked checklist entries after local item edits', () => {
    const checklist: BriefChecklistItem[] = [
      {
        id: 'check-features',
        key: 'features',
        label: 'Features & Deliverables',
        category: 'Features',
        status: 'confirmed',
        checked: true,
        text: 'Old feature text',
        quote: 'old quote',
        linked_item_id: 'feature-1',
      },
      {
        id: 'check-platform',
        key: 'platform',
        label: 'Platform',
        category: 'Platform',
        status: 'confirmed',
        checked: false,
        text: 'Shopify',
        quote: 'Shopify',
        linked_item_id: null,
      },
    ];
    const editedItems: BriefItem[] = [
      {
        id: 'feature-1',
        category: 'Features',
        label: 'Feature',
        value: 'Updated feature text',
        status: 'unclear',
        source_quote: 'updated quote',
        edited_by_user: true,
      },
    ];

    const result = reconcileChecklist(editedItems, checklist);

    expect(result?.[0]).toMatchObject({
      status: 'unclear',
      checked: true,
      text: 'Updated feature text',
      quote: 'updated quote',
    });
    expect(result?.[1]).toEqual(checklist[1]);
  });

  it('keeps the reconciled deadline after a storage round trip', () => {
    const nextItems = applyReplyProposal(
      [missingDeadline],
      deadlineProposal(),
      [deadlineQuestion]
    );
    const restored = JSON.parse(
      JSON.stringify({ items: nextItems, fields: missingFields })
    ) as { items: BriefItem[]; fields: Record<string, BriefField> };

    expect(reconcileBriefFields(restored.items, restored.fields)?.deadline.confirmed).toBe(true);
  });
});
