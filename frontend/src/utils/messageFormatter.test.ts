import { describe, expect, it } from 'vitest';
import { buildQuestionMessage, draftClientMessage, selectQuestions } from './messageFormatter';
import { buildWhatsAppShareUrl } from './shareLinks';
import type { BriefItem, MessageTone } from '../types/brief';

/** Minimal BriefItem fixture; only the fields the composer reads are meaningful. */
function item(overrides: Partial<BriefItem> & Pick<BriefItem, 'id' | 'status'>): BriefItem {
  return {
    category: 'Deliverables',
    label: 'Scope',
    value: 'A marketing site',
    source_quote: 'a marketing site',
    edited_by_user: false,
    ...overrides,
  };
}

const ITEMS: BriefItem[] = [
  item({ id: 'c1', status: 'confirmed', label: 'Site', value: '5-page marketing site' }),
  item({
    id: 'u1',
    status: 'unclear',
    label: 'Audience',
    source_quote: 'for everyone',
    question: 'Who exactly is the target audience?',
  }),
  item({
    id: 'm1',
    status: 'missing',
    label: 'Budget',
    question: 'What is the approved budget?',
    blocker_level: 'must-ask',
  }),
];

describe('draftClientMessage', () => {
  it('produces a distinct single-paragraph SMS message', () => {
    const sms = draftClientMessage(ITEMS, 'sms');

    // Compact: one paragraph, no blank-line-separated blocks.
    expect(sms).not.toContain('\n\n');
    expect(sms).toContain('5-page marketing site');
    expect(sms).toContain('Who exactly is the target audience?');
    expect(sms).toContain('What is the approved budget?');
    expect(sms.startsWith('Hi!')).toBe(true);
    expect(sms.endsWith('Thanks!')).toBe(true);
  });

  it('keeps WhatsApp and Email output different from SMS', () => {
    const sms = draftClientMessage(ITEMS, 'sms');
    const whatsapp = draftClientMessage(ITEMS, 'whatsapp');
    const email = draftClientMessage(ITEMS, 'email');

    expect(whatsapp).not.toBe(sms);
    expect(email).not.toBe(sms);
    // Email keeps its subject line; SMS never has one.
    expect(email).toContain('Subject:');
    expect(sms).not.toContain('Subject:');
  });

  it('returns an SMS message even when only confirmed items exist', () => {
    const sms = draftClientMessage([ITEMS[0]!], 'sms');
    expect(sms).toContain('5-page marketing site');
    expect(sms).not.toContain('\n\n');
  });
});

describe('selectQuestions', () => {
  const questions = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }];

  it('treats a missing key as selected (default on)', () => {
    expect(selectQuestions(questions, {}).map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);
  });

  it('treats an explicit false as deselected', () => {
    expect(selectQuestions(questions, { q2: false }).map((q) => q.id)).toEqual(['q1', 'q3']);
  });

  it('keeps the original question objects (no copying or re-wording)', () => {
    const selected = selectQuestions(questions, { q1: false });
    expect(selected[0]).toBe(questions[1]);
  });

  it('does not mutate the input array or selection map', () => {
    const selections = { q1: false };
    const before = [...questions];
    selectQuestions(questions, selections);
    expect(questions).toEqual(before);
    expect(selections).toEqual({ q1: false });
  });

  it('returns an empty array when everything is deselected', () => {
    expect(selectQuestions(questions, { q1: false, q2: false, q3: false })).toEqual([]);
  });
});

describe('buildQuestionMessage', () => {
  const selected = [
    { text: 'What is the approved budget?' },
    { text: 'When must it go live?' },
  ];

  it('numbers only the selected questions, in order', () => {
    const message = buildQuestionMessage(selected, 'whatsapp');
    expect(message).toContain('1. What is the approved budget?');
    expect(message).toContain('2. When must it go live?');
  });

  it('omits questions that were not passed in (selected subset only)', () => {
    const message = buildQuestionMessage([selected[0]!], 'whatsapp');
    expect(message).toContain('What is the approved budget?');
    expect(message).not.toContain('When must it go live?');
  });

  it('renders tone-specific wrappers for whatsapp, email and sms', () => {
    const whatsapp = buildQuestionMessage(selected, 'whatsapp');
    const email = buildQuestionMessage(selected, 'email');
    const sms = buildQuestionMessage(selected, 'sms');

    expect(email).toContain('Subject:');
    expect(sms).not.toContain('Subject:');
    expect(whatsapp).not.toContain('Subject:');
    expect(new Set([whatsapp, email, sms]).size).toBe(3);
  });

  it('lists nothing when no questions are selected', () => {
    const message = buildQuestionMessage([], 'whatsapp');
    expect(message).not.toMatch(/^\d+\. /m);
  });

  it('accepts every MessageTone without throwing', () => {
    const tones: MessageTone[] = ['whatsapp', 'email', 'sms'];
    for (const tone of tones) {
      expect(() => buildQuestionMessage(selected, tone)).not.toThrow();
    }
  });
});

describe('selected-question preview and sharing', () => {
  const questions = [
    { id: 'q1', text: 'Who is the target audience?' },
    { id: 'q2', text: 'When must it go live?' },
  ];

  it('preview reflects only the selected questions', () => {
    const preview = buildQuestionMessage(selectQuestions(questions, { q1: false }), 'whatsapp');
    expect(preview).toContain('When must it go live?');
    expect(preview).not.toContain('Who is the target audience?');
  });

  it('shares exactly the selected-questions message (encoded)', () => {
    const message = buildQuestionMessage(selectQuestions(questions, { q2: false }), 'whatsapp');
    const url = buildWhatsAppShareUrl(message);

    expect(url).not.toBeNull();
    // The share payload round-trips to the same selected-questions message...
    expect(decodeURIComponent(url!.split('text=')[1]!)).toBe(message);
    // ...and excludes the deselected question entirely.
    expect(message).not.toContain('When must it go live?');
    expect(decodeURIComponent(url!)).not.toContain('When must it go live?');
  });
});
