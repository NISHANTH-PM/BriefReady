/**
 * Deep-link builders for sharing the drafted client message.
 *
 * Mirrors the Round1 `shareLinks.js` contract so the React app restores WhatsApp / SMS / email
 * sharing. Every payload is URL-encoded; an empty (or whitespace-only) message yields `null` so
 * callers can disable/guard the share action instead of emitting a broken link. Pure functions —
 * no DOM access — so they are safe to unit test.
 */
const EMAIL_SUBJECT = 'Project Clarifications';

function hasMessage(message: string): boolean {
  return message.trim().length > 0;
}

/** WhatsApp share link (`wa.me`), or null when there is nothing to share. */
export function buildWhatsAppShareUrl(message: string): string | null {
  if (!hasMessage(message)) return null;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/** SMS share link (`sms:`), or null when there is nothing to share. */
export function buildSmsShareUrl(message: string): string | null {
  if (!hasMessage(message)) return null;
  return `sms:?&body=${encodeURIComponent(message)}`;
}

/** Email share link (`mailto:` with a fixed subject), or null when there is nothing to share. */
export function buildEmailShareUrl(message: string): string | null {
  if (!hasMessage(message)) return null;
  return `mailto:?subject=${encodeURIComponent(EMAIL_SUBJECT)}&body=${encodeURIComponent(message)}`;
}
