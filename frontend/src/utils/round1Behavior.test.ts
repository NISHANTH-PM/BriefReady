import { describe, expect, it } from 'vitest';
import {
  assignUniqueItemIds,
  buildQuestionMessage,
  getSelectedQuestions,
} from '../../../Round1/questionUtils.js';

const dynamicItems = [
  { label: 'C', cat: 'Feature', claim: 'Booking flow' },
  { label: 'U', cat: 'Vague term', claim: 'Clean design' },
  { label: 'M', cat: 'Scope', claim: 'Pages are not listed' },
  { label: 'M', cat: 'Deadline', claim: 'No deadline' },
  { label: 'C', cat: 'Budget', claim: 'Budget: $2,000' },
  { label: 'U', cat: 'Date', claim: 'Next Friday is relative' },
  { label: 'M', cat: 'Tooling', claim: 'Subscription tool is not stated', downgraded: true },
];

function toQuestions(items: Array<{ id: number; claim: string }>) {
  return items.map((item) => ({ id: `q-${item.id}`, text: `Question for ${item.claim}` }));
}

describe('Round1 dynamically extracted question selection', () => {
  it('assigns seven unique IDs across confirmed, unclear, missing, and downgraded items', () => {
    const items = assignUniqueItemIds(dynamicItems);
    const ids = items.map((item) => item.id);

    expect(ids).toHaveLength(7);
    expect(new Set(ids).size).toBe(7);
    expect(ids.every((id) => Number.isSafeInteger(id) && id >= 0)).toBe(true);
    expect(toQuestions(items)).toHaveLength(7);
    expect(new Set(toQuestions(items).map((question) => question.id)).size).toBe(7);
  });

  it('preserves existing valid unique IDs and replaces invalid or duplicate IDs without collisions', () => {
    const items = assignUniqueItemIds([
      { id: 12, label: 'C' },
      { id: 12, label: 'U' },
      { label: 'M' },
      { id: -1, label: 'M' },
      { id: 4, label: 'C' },
    ]);

    expect(items[0].id).toBe(12);
    expect(items[4].id).toBe(4);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(items.every((item) => Number.isSafeInteger(item.id) && item.id >= 0)).toBe(true);
  });

  it('leaves six selected, generates exactly those six, and restores a question when rechecked', () => {
    const questions = toQuestions(assignUniqueItemIds(dynamicItems));
    const questionChecks: Record<string, boolean> = {};

    questionChecks[questions[2].id] = false;
    expect(getSelectedQuestions(questions, questionChecks)).toHaveLength(6);
    const messageAfterUncheck = buildQuestionMessage(questions, questionChecks, 'Email');
    expect(messageAfterUncheck).not.toContain(questions[2].text);
    for (const question of questions.filter((item) => item.id !== questions[2].id)) {
      expect(messageAfterUncheck).toContain(question.text);
    }

    questionChecks[questions[2].id] = true;
    expect(getSelectedQuestions(questions, questionChecks)).toHaveLength(7);
    expect(buildQuestionMessage(questions, questionChecks, 'Email')).toContain(questions[2].text);
  });

  it('supports all unchecked, preserves selections across tone changes, and resets on re-analysis', () => {
    const questions = toQuestions(assignUniqueItemIds(dynamicItems));
    const questionChecks: Record<string, boolean> = {};
    questions.forEach((question) => {
      questionChecks[question.id] = false;
    });
    expect(getSelectedQuestions(questions, questionChecks)).toHaveLength(0);
    const emptyEmail = buildQuestionMessage(questions, questionChecks, 'Email');
    expect(questions.every((question) => !emptyEmail.includes(question.text))).toBe(true);

    questionChecks[questions[0].id] = true;
    questionChecks[questions[3].id] = true;
    const emailMessage = buildQuestionMessage(questions, questionChecks, 'Email');
    const whatsappMessage = buildQuestionMessage(questions, questionChecks, 'WhatsApp');
    expect(getSelectedQuestions(questions, questionChecks)).toHaveLength(2);
    for (const message of [emailMessage, whatsappMessage]) {
      expect(message).toContain(questions[0].text);
      expect(message).toContain(questions[3].text);
      expect(
        questions
          .filter((question) => question.id !== questions[0].id && question.id !== questions[3].id)
          .every((question) => !message.includes(question.text))
      ).toBe(true);
    }

    const resetChecks: Record<string, boolean> = {};
    expect(getSelectedQuestions(questions, resetChecks)).toHaveLength(7);
    expect(buildQuestionMessage(questions, resetChecks, 'Email')).toContain(questions[2].text);
  });
});
