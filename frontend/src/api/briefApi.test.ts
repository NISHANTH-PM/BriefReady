import { describe, expect, it } from 'vitest';
import { mapBackendAnalyzeResponse, toBackendItems } from './briefApi';

describe('backend API mapping', () => {
  it('preserves temporal roles, full questions, and authoritative backend outputs', () => {
    const result = mapBackendAnalyzeResponse({
      items: [
        {
          id: 'deadline-1',
          label: 'Confirmed',
          category: 'Deadline',
          text: 'Launch by October 18',
          quote: 'October 18',
          start_offset: 10,
          end_offset: 20,
          temporal_role: 'commitment',
        },
      ],
      rejected_claims: [],
      questions: [
        {
          id: 'q-1',
          priority: 'must',
          status: 'open',
          text: 'Which exact date should we target?',
          linked_item_id: 'deadline-1',
          source_quote: 'October 18',
          why: 'Deadline confirmation',
        },
        {
          id: 'q-2',
          priority: 'nice',
          status: 'open',
          text: 'Who approves the launch?',
          linked_item_id: 'deadline-1',
          source_quote: null,
          why: 'Approval owner',
        },
      ],
      brief_fields: {
        deadline: {
          key: 'deadline',
          label: 'Deadline',
          value: 'October 18',
          confirmed: true,
          linked_item_ids: ['deadline-1'],
          quotes: ['October 18'],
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
          text: 'Launch by October 18',
          quote: 'October 18',
          linked_item_id: 'deadline-1',
        },
      ],
      project_type: 'website',
      metrics: {
        confidence_score: 100,
        verified_quotes: 1,
        total_proposed_quotes: 1,
        readiness_score: 100,
        confirmed_items: 1,
        total_items: 1,
      },
    });

    expect(result.items[0].temporalRole).toBe('commitment');
    expect(result.questions).toHaveLength(2);
    expect(result.questions?.[1]).toMatchObject({
      id: 'q-2',
      status: 'open',
      why: 'Approval owner',
    });
    expect(result.briefFields?.deadline.confirmed).toBe(true);
    expect(result.checklist?.[0]).toMatchObject({
      key: 'deadline',
      linked_item_id: 'deadline-1',
    });
    expect(result.projectType).toBe('website');
  });

  it('sends item temporal roles back to the backend', () => {
    const items = toBackendItems([
      {
        id: 'deadline-1',
        category: 'Dates',
        label: 'Deadline',
        value: 'Launch October 18',
        status: 'confirmed',
        source_quote: 'October 18',
        edited_by_user: false,
        temporalRole: 'commitment',
      },
    ]);

    expect(items[0].temporal_role).toBe('commitment');
  });
});
