import { describe, expect, it } from 'vitest';
import type { BriefItem } from '../types/brief';
import { draftClientMessage } from '../utils/messageFormatter';
import { extractBriefSync } from './extractor';
import { buildClientQuestions } from './questions';
import {
  findProposalQuestion,
  isDeadlineCommitment,
  isQuestionableItem,
} from './temporal';

function dateItem(
  id: string,
  role: BriefItem['temporalRole'],
  status: BriefItem['status'] = 'unclear'
): BriefItem {
  return {
    id,
    category: 'Dates',
    label: id,
    value: id,
    status,
    source_quote: 'October 18',
    edited_by_user: false,
    temporalRole: role,
    blocker_level: 'must-ask',
    question: `Question for ${id}`,
  };
}

describe('temporal role rules', () => {
  it('treats only commitment dates as deadlines', () => {
    expect(isDeadlineCommitment(dateItem('commitment', 'commitment'))).toBe(true);
    expect(isDeadlineCommitment(dateItem('historical', 'historical'))).toBe(false);
    expect(isDeadlineCommitment(dateItem('reference', 'reference'))).toBe(false);
    expect(isDeadlineCommitment(dateItem('format', 'format'))).toBe(false);
    expect(isDeadlineCommitment(dateItem('unknown', null))).toBe(false);
  });

  it('does not create questions for known non-commitment dates', () => {
    const items = [
      dateItem('historical', 'historical'),
      dateItem('reference', 'reference'),
      dateItem('format', 'format'),
    ];

    expect(items.every((item) => isQuestionableItem(item))).toBe(false);
    expect(buildClientQuestions(items)).toEqual([]);
    expect(draftClientMessage(items, 'email')).not.toContain('Question for historical');
  });

  it('keeps commitment dates question-worthy', () => {
    const items = [dateItem('commitment', 'commitment')];

    expect(buildClientQuestions(items)).toEqual([
      {
        id: 'q-commitment',
        category: 'Dates',
        status: 'unclear',
        blocker: 'must-ask',
        text: 'Question for commitment',
      },
    ]);
  });

  it('does not recreate questions the backend marked answered', () => {
    const items = [dateItem('commitment', 'commitment')];

    expect(
      buildClientQuestions(items, [
        {
          id: 'q-commitment',
          priority: 'must',
          status: 'answered',
          text: 'Question for commitment',
          linked_item_id: 'commitment',
          source_quote: null,
        },
      ])
    ).toEqual([]);
  });

  it('does not treat offline dates as commitment deadlines', () => {
    const result = extractBriefSync('Deliver the website by October 18.');
    const dates = result.items.filter((item) => item.category === 'Dates');

    expect(dates.length).toBeGreaterThan(0);
    expect(dates.every((item) => item.temporalRole == null)).toBe(true);
    expect(dates.every((item) => !isDeadlineCommitment(item))).toBe(true);
  });

  it('requires reply provenance to match both the question and item', () => {
    const proposal = {
      item_id: 'commitment',
      category: 'Deadline',
      current_label: 'Unclear' as const,
      proposed_label: 'Confirmed' as const,
      current_text: 'October 18',
      proposed_text: 'Launch October 18',
      reply_quote: 'Launch October 18',
      start_offset: 0,
      end_offset: 16,
      source_question_id: 'q-other',
      verified: true,
      reason: 'Verified',
    };
    const questions = [
      {
        id: 'q-other',
        priority: 'must' as const,
        status: 'open' as const,
        text: 'Unrelated question',
        linked_item_id: 'other',
        source_quote: null,
      },
    ];

    expect(findProposalQuestion(proposal, questions)).toBeNull();
  });
});
