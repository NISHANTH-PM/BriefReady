import type { QuestionItem } from '../types/api';
import type { BriefItem, MessageTone } from '../types/brief';

/**
 * Generates a client-ready follow-up message in WhatsApp/Chat (3-5 short casual lines),
 * SMS (compact, no sign-off), or Email (subject line + structured recap + formal sign-off).
 * Follows: quick recap of Confirmed -> clarifying questions for Unclear -> missing blockers -> polite sign-off.
 */
export function draftClientMessage(items: BriefItem[], tone: MessageTone): string {
  const confirmed = items.filter((i) => i.status === 'confirmed');
  const unclear = items.filter((i) => i.status === 'unclear');
  const missing = items.filter((i) => i.status === 'missing');

  const confirmedSummary =
    confirmed.length > 0
      ? confirmed
          .slice(0, 3)
          .map((i) => i.value)
          .join(', ')
      : 'your initial request';

  const unclearQuestions = unclear
    .map((i) => i.question || `Clarify "${i.source_quote || i.label}"`)
    .slice(0, 3);

  const missingQuestions = missing
    .sort((a, b) => (a.blocker_level === 'must-ask' ? -1 : 1) - (b.blocker_level === 'must-ask' ? -1 : 1))
    .map((i) => i.question || `Confirm ${i.label}`)
    .slice(0, 4);

  if (tone === 'whatsapp') {
    const lines: string[] = [];
    lines.push(`Hey! Got your message — noted on: ${confirmedSummary}.`);

    if (unclearQuestions.length > 0) {
      lines.push(`Quick clarify: ${unclearQuestions[0]}`);
    }

    if (missingQuestions.length > 0) {
      const topMissing = missingQuestions.slice(0, 2).join(' Also, ');
      lines.push(`Before I quote accurately: ${topMissing}`);
    }

    lines.push(`Once we lock these in, I'll send over a clear timeline & price!`);
    return lines.join('\n\n');
  }

  // SMS mode: single compact paragraph, no greeting/sign-off block.
  if (tone === 'sms') {
    const parts: string[] = [];
    parts.push(`Hi! Noted on ${confirmedSummary}.`);
    if (unclearQuestions.length > 0) {
      parts.push(`Quick Q: ${unclearQuestions[0]}`);
    }
    if (missingQuestions.length > 0) {
      parts.push(`Need: ${missingQuestions.slice(0, 2).join('; ')}`);
    }
    parts.push(`Thanks!`);
    return parts.join(' ');
  }

  // Email mode: Subject line + structured sections + formal sign-off
  const sections: string[] = [];
  sections.push('Subject: Quick follow-up to confirm your project brief & timeline');
  sections.push('');
  sections.push('Hi there,');
  sections.push('');
  sections.push('Thanks for reaching out! Here is a quick recap of what I have confirmed from your note:');
  if (confirmed.length > 0) {
    confirmed.forEach((item) => {
      sections.push(`- ${item.label}: ${item.value}`);
    });
  } else {
    sections.push('- Initial project inquiry received (scope details pending)');
  }

  if (unclearQuestions.length > 0) {
    sections.push('');
    sections.push('A few quick clarifications so we are aligned on expectations:');
    unclearQuestions.forEach((q, idx) => {
      sections.push(`${idx + 1}. ${q}`);
    });
  }

  if (missingQuestions.length > 0) {
    sections.push('');
    sections.push('Key decisions needed before I can lock in an accurate quote and schedule:');
    missingQuestions.forEach((q, idx) => {
      sections.push(`${idx + 1}. ${q}`);
    });
  }

  sections.push('');
  sections.push('Once you share these details, I will send over a concrete scope, timeline, and estimate.');
  sections.push('');
  sections.push('Best regards,');
  sections.push('[Your Name]');

  return sections.join('\n');
}

/**
 * Filter questions down to the ones the user has selected.
 *
 * Selection is stored as `false` to deselect (matching the Round1 `questionChecks` contract), so
 * anything that is not explicitly `false` is treated as selected. Pure: returns a new array and
 * never mutates the input or the selection map.
 */
export function selectQuestions<T extends { id: string }>(
  questions: T[],
  selections: Record<string, boolean>
): T[] {
  return questions.filter((question) => selections[question.id] !== false);
}

/**
 * Compose the client message from the client questions, in the active channel's tone.
 *
 * Only the supplied questions are included, so callers pass the already-selected subset — the
 * preview, copy and share all reflect exactly the questions the user kept. The question text is
 * the backend-derived content; nothing is re-worded or invented here.
 */
export function buildQuestionMessage(
  questions: Array<Pick<QuestionItem, 'text'>>,
  tone: MessageTone
): string {
  const list = questions.map((question, index) => `${index + 1}. ${question.text}`).join('\n');

  if (tone === 'email') {
    return `Subject: A few questions before we start\n\nHi,\n\nThanks for the details. To build the right thing, could you confirm:\n\n${list}\n\nThanks,\n[Your name]`;
  }

  if (tone === 'sms') {
    return `Hi! A few quick questions before we start:\n${list}\n\nThanks!`;
  }

  return `Hi, a few quick questions:\n${list}\n\nThanks!`;
}
