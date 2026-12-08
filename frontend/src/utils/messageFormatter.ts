import { isQuestionableItem } from '../engine/temporal';
import type { BriefGuidance, BriefItem, MessageTone } from '../types/brief';

/**
 * Generates a client-ready follow-up message in WhatsApp/Chat (3-5 short casual lines),
 * SMS (compact <= 300 chars), or Email (subject line + structured recap + formal sign-off).
 * Follows: quick recap of Confirmed -> clarifying questions for Unclear -> missing blockers -> polite sign-off.
 */
export function draftClientMessage(items: BriefItem[], tone: MessageTone): string {
  const confirmed = items.filter((i) => i.status === 'confirmed');
  const unclear = items.filter((i) => i.status === 'unclear' && isQuestionableItem(i));
  const missing = items.filter((i) => i.status === 'missing' && isQuestionableItem(i));

  const confirmedSummary =
    confirmed.length > 0
      ? confirmed.map((i) => i.value).join(', ')
      : 'your initial request';
  const smsSummary =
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

  if (tone === 'sms') {
    const firstQ = missingQuestions[0] || unclearQuestions[0];
    if (firstQ) {
      const base = `Hi! Noted on ${smsSummary}. Quick Q before quoting: ${firstQ}`;
      return base.length > 300 ? `${base.slice(0, 297)}...` : base;
    }
    return `Hi! Brief confirmed (${smsSummary}). Ready to send timeline & quote — reply YES to proceed!`;
  }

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
  sections.push('Project Team');

  return sections.join('\n');
}

/**
 * Computes graceful fallback guidance when backend `guidance` is unavailable
 * or after the user edits/resolves items locally.
 */
export function computeFallbackGuidance(items: BriefItem[]): BriefGuidance {
  const unresolved = items.filter(
    (i) => (i.status === 'missing' || i.status === 'unclear') && isQuestionableItem(i)
  );
  const mustAsk = unresolved.filter(
    (i) => i.blocker_level === 'must-ask' || i.status === 'missing'
  );
  const priorityOrder = [...unresolved]
    .sort((a, b) => {
      const aMust = a.blocker_level === 'must-ask' || a.status === 'missing' ? 0 : 1;
      const bMust = b.blocker_level === 'must-ask' || b.status === 'missing' ? 0 : 1;
      return aMust - bMust;
    })
    .map((i) => i.id);

  if (items.length === 0) {
    return {
      stage_hint: 'paste',
      next_action: 'Paste a client message or pick a sample to build your verified brief.',
      must_ask_remaining: 0,
      ready_to_send: false,
      priority_order: [],
    };
  }

  if (mustAsk.length > 0) {
    return {
      stage_hint: 'resolve',
      next_action: `Resolve ${mustAsk.length} key ${mustAsk.length === 1 ? 'detail' : 'details'} or ask the client before quoting.`,
      must_ask_remaining: mustAsk.length,
      ready_to_send: false,
      priority_order: priorityOrder,
    };
  }

  if (unresolved.length > 0) {
    return {
      stage_hint: 'resolve',
      next_action: `Clarify ${unresolved.length} optional ${unresolved.length === 1 ? 'item' : 'items'}, or send your follow-up now.`,
      must_ask_remaining: 0,
      ready_to_send: true,
      priority_order: priorityOrder,
    };
  }

  return {
    stage_hint: 'send',
    next_action: 'Your brief is 100% confirmed — copy and send your client message!',
    must_ask_remaining: 0,
    ready_to_send: true,
    priority_order: [],
  };
}
