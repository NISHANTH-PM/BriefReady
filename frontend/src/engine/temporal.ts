import type { BriefItem, BriefQuestion, ReplyUpdateProposal, TemporalRole } from '../types/brief';

const TEMPORAL_ROLES: ReadonlySet<string> = new Set([
  'commitment',
  'reference',
  'format',
  'historical',
  'other',
]);

const NON_COMMITMENT_ROLES: ReadonlySet<TemporalRole> = new Set([
  'reference',
  'format',
  'historical',
  'other',
]);

const EXPLICIT_CALENDAR_DATE_RX =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?(?:,?\s+\d{4})?\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/i;

export function isTemporalRole(value: unknown): value is TemporalRole {
  return typeof value === 'string' && TEMPORAL_ROLES.has(value);
}

export function isKnownNonCommitmentDate(item: BriefItem): boolean {
  return (
    item.category === 'Dates' &&
    item.temporalRole != null &&
    NON_COMMITMENT_ROLES.has(item.temporalRole)
  );
}

export function isQuestionableItem(item: BriefItem): boolean {
  return !isKnownNonCommitmentDate(item);
}

export function isDeadlineCommitment(item: BriefItem): boolean {
  return item.category === 'Dates' && item.temporalRole === 'commitment';
}

export function hasExplicitCalendarDate(text: string): boolean {
  return Boolean(text && EXPLICIT_CALENDAR_DATE_RX.test(text));
}

export function getDeadlineEvidenceQuote(item: BriefItem): string {
  return (item.reply_quote || item.source_quote || '').trim();
}

export function isDeadlineEvidence(item: BriefItem): boolean {
  return (
    item.status === 'confirmed' &&
    isDeadlineCommitment(item) &&
    hasExplicitCalendarDate(getDeadlineEvidenceQuote(item))
  );
}

export function findProposalQuestion(
  proposal: ReplyUpdateProposal,
  questions: BriefQuestion[]
): BriefQuestion | null {
  if (!proposal.source_question_id) return null;
  const question = questions.find((item) => item.id === proposal.source_question_id);
  return question && question.status === 'open' && question.linked_item_id === proposal.item_id
    ? question
    : null;
}

export function hasValidQuestionProvenance(
  proposal: ReplyUpdateProposal,
  questions: BriefQuestion[]
): boolean {
  return findProposalQuestion(proposal, questions) !== null;
}
