const EMAIL_SUBJECT = "Project Clarifications";

function hasMessage(message) {
  return message.trim().length > 0;
}

export function buildWhatsAppShareUrl(message) {
  if (!hasMessage(message)) return null;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

export function buildSmsShareUrl(message) {
  if (!hasMessage(message)) return null;
  return `sms:?&body=${encodeURIComponent(message)}`;
}

export function buildEmailShareUrl(message) {
  if (!hasMessage(message)) return null;
  return `mailto:?subject=${encodeURIComponent(EMAIL_SUBJECT)}&body=${encodeURIComponent(message)}`;
}
