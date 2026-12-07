import type { BriefItem, MessageTone } from '../types/brief';

/**
 * Generates a client-ready follow-up message in either WhatsApp/Chat (3-5 short casual lines)
 * or Email (subject line + structured recap + formal sign-off).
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
