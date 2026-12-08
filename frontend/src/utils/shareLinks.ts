const EMAIL_SUBJECT = 'Project Clarifications';

function hasMessage(message: string): boolean {
  return message.trim().length > 0;
}

export function buildWhatsAppShareUrl(message: string): string | null {
  if (!hasMessage(message)) return null;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

export function buildEmailShareUrl(message: string): string | null {
  if (!hasMessage(message)) return null;
  return `mailto:?subject=${encodeURIComponent(EMAIL_SUBJECT)}&body=${encodeURIComponent(message)}`;
}
