import { describe, expect, it } from 'vitest';
import { buildEmailShareUrl, buildSmsShareUrl, buildWhatsAppShareUrl } from './shareLinks';

/** A message with characters that must be URL-encoded (spaces, newlines, &, ?, #, +, unicode). */
const TRICKY = 'Hi there!\nBudget & scope?\n100% + "quotes" — café #1';

describe('buildWhatsAppShareUrl', () => {
  it('builds a wa.me link and URL-encodes the message', () => {
    const url = buildWhatsAppShareUrl('Hello world');
    expect(url).toBe('https://wa.me/?text=Hello%20world');
  });

  it('encodes newlines, ampersands, hashes, plus signs and unicode', () => {
    const url = buildWhatsAppShareUrl(TRICKY);
    expect(url).not.toBeNull();
    expect(url!.startsWith('https://wa.me/?text=')).toBe(true);
    // The raw payload must not leak unencoded URL-significant characters.
    expect(url).not.toContain('\n');
    expect(url).not.toContain(' ');
    expect(url).not.toContain('&scope');
    expect(url).not.toContain('#1');
    // Decoding round-trips back to the exact message.
    expect(decodeURIComponent(url!.replace('https://wa.me/?text=', ''))).toBe(TRICKY);
  });

  it('returns null for empty or whitespace-only messages', () => {
    expect(buildWhatsAppShareUrl('')).toBeNull();
    expect(buildWhatsAppShareUrl('   \n  ')).toBeNull();
  });
});

describe('buildSmsShareUrl', () => {
  it('builds an sms: deep link with an encoded body', () => {
    const url = buildSmsShareUrl('Hello world');
    expect(url).toBe('sms:?&body=Hello%20world');
  });

  it('encodes the body so the link stays valid', () => {
    const url = buildSmsShareUrl(TRICKY);
    expect(url).not.toBeNull();
    expect(url!.startsWith('sms:?&body=')).toBe(true);
    expect(url).not.toContain('\n');
    expect(decodeURIComponent(url!.replace('sms:?&body=', ''))).toBe(TRICKY);
  });

  it('returns null for empty or whitespace-only messages', () => {
    expect(buildSmsShareUrl('')).toBeNull();
    expect(buildSmsShareUrl('  ')).toBeNull();
  });
});

describe('buildEmailShareUrl', () => {
  it('builds a mailto: link with the fixed subject and an encoded body', () => {
    const url = buildEmailShareUrl('Hello world');
    expect(url).toBe('mailto:?subject=Project%20Clarifications&body=Hello%20world');
  });

  it('encodes subject and body independently', () => {
    const url = buildEmailShareUrl(TRICKY);
    expect(url).not.toBeNull();
    expect(url!.startsWith('mailto:?subject=Project%20Clarifications&body=')).toBe(true);
    // No raw newlines and no raw ampersand from the body leaking into the query string.
    expect(url).not.toContain('\n');
    expect(decodeURIComponent(url!.split('&body=')[1]!)).toBe(TRICKY);
  });

  it('returns null for empty or whitespace-only messages', () => {
    expect(buildEmailShareUrl('')).toBeNull();
    expect(buildEmailShareUrl('\t\n')).toBeNull();
  });
});
