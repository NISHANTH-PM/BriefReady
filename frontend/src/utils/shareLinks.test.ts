import { describe, expect, it } from 'vitest';
import { buildEmailShareUrl, buildWhatsAppShareUrl } from './shareLinks';

const message = 'Hi team,\nCan you confirm the launch date & budget?\nThanks!';

describe('client communication share links', () => {
  it('encodes the complete message in the WhatsApp click-to-chat URL', () => {
    const url = buildWhatsAppShareUrl(message);

    expect(url).toBe(`https://wa.me/?text=${encodeURIComponent(message)}`);
    expect(url).toContain(encodeURIComponent('launch date & budget'));
  });

  it('encodes the email subject and complete body', () => {
    const url = buildEmailShareUrl(message);

    expect(url).toBe(
      `mailto:?subject=${encodeURIComponent('Project Clarifications')}&body=${encodeURIComponent(message)}`
    );
    expect(url).toContain('subject=Project%20Clarifications');
    expect(url).toContain(`body=${encodeURIComponent(message)}`);
  });

  it('does not create share actions for empty messages', () => {
    expect(buildWhatsAppShareUrl('')).toBeNull();
    expect(buildEmailShareUrl('')).toBeNull();
    expect(buildWhatsAppShareUrl('   \n')).toBeNull();
    expect(buildEmailShareUrl('   \n')).toBeNull();
  });
});
