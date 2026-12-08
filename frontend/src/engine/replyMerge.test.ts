import { describe, expect, it } from 'vitest';
import type { BriefItem, BriefQuestion, ReplyUpdateProposal } from '../types/brief';
import { applyReplyProposal } from './replyMerge';

const item: BriefItem = {
  id: 'deadline-1',
  category: 'Dates',
  label: 'Deadline',
  value: 'To be confirmed',
  status: 'missing',
  source_quote: '',
  edited_by_user: false,
  temporalRole: null,
};

const question: BriefQuestion = {
  id: 'q-1',
  priority: 'must',
  status: 'open',
  text: 'What is the launch date?',
  linked_item_id: 'deadline-1',
  source_quote: null,
};

function proposal(overrides: Partial<ReplyUpdateProposal> = {}): ReplyUpdateProposal {
  return {
    item_id: 'deadline-1',
    category: 'Deadline',
    current_label: 'Missing',
    proposed_label: 'Confirmed',
    current_text: 'To be confirmed',
    proposed_text: 'Launch October 18',
    reply_quote: 'Launch October 18',
    start_offset: 0,
    end_offset: 16,
    temporal_role: 'commitment',
    source_question_id: 'q-1',
    verified: true,
    reason: 'Verified sentence',
    ...overrides,
  };
}

describe('reply proposal application', () => {
  it('preserves an accepted temporal role', () => {
    const result = applyReplyProposal([item], proposal(), [question]);

    expect(result[0]).toMatchObject({
      status: 'confirmed',
      value: 'Launch October 18',
      temporalRole: 'commitment',
      reply_quote: 'Launch October 18',
      edited_by_user: true,
    });
  });

  it('does not update an unrelated item', () => {
    const result = applyReplyProposal([item], proposal({ item_id: 'other' }), [question]);

    expect(result[0]).toBe(item);
  });

  it('does not update when the source question belongs to a different item', () => {
    const otherQuestion = { ...question, linked_item_id: 'other' };
    const result = applyReplyProposal([item], proposal(), [otherQuestion]);

    expect(result[0]).toBe(item);
  });

  it('does not update when the proposal references a nonexistent question', () => {
    const result = applyReplyProposal(
      [item],
      proposal({ source_question_id: 'q-does-not-exist' }),
      [question]
    );

    expect(result[0]).toBe(item);
  });

  it('does not apply proposals without question provenance', () => {
    const result = applyReplyProposal(
      [item],
      proposal({ source_question_id: null }),
      [question]
    );

    expect(result[0]).toBe(item);
  });

  it('applies multiple proposals only to their matching item and question', () => {
    const budgetItem: BriefItem = {
      ...item,
      id: 'budget-1',
      category: 'Constraints',
      label: 'Budget',
      backend_category: 'Budget',
    };
    const budgetQuestion: BriefQuestion = {
      ...question,
      id: 'q-budget',
      linked_item_id: 'budget-1',
      text: 'What is the approved budget?',
    };
    const deadlineProposal = proposal();
    const budgetProposal = proposal({
      item_id: 'budget-1',
      category: 'Budget',
      current_label: 'Missing',
      proposed_text: '$4,500',
      reply_quote: '$4,500',
      source_question_id: 'q-budget',
    });

    const afterDeadline = applyReplyProposal(
      [item, budgetItem],
      deadlineProposal,
      [question, budgetQuestion]
    );
    const afterBudget = applyReplyProposal(
      afterDeadline,
      budgetProposal,
      [question, budgetQuestion]
    );

    expect(afterBudget).toMatchObject([
      { id: 'deadline-1', value: 'Launch October 18', status: 'confirmed' },
      { id: 'budget-1', value: '$4,500', status: 'confirmed' },
    ]);
  });

  it('does not let a proposal for one item use another item’s question', () => {
    const budgetQuestion: BriefQuestion = {
      ...question,
      id: 'q-budget',
      linked_item_id: 'budget-1',
    };
    const result = applyReplyProposal(
      [item],
      proposal({ source_question_id: 'q-budget' }),
      [question, budgetQuestion]
    );

    expect(result[0]).toBe(item);
  });
});
