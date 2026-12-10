import { describe, expect, it } from 'vitest';
import { signSession } from './session';
import {
  hashMemberCode,
  memberSessionCodeId,
  signMemberSession,
  verifyMemberCode,
} from './member';

const SECRET = 'test-auth-secret-for-member-sessions';

/** A token in the pre-domain-separation format, signed with the raw secret. */
async function legacyMemberToken(codeId: number, secret: string, now: number): Promise<string> {
  const payload = `v1.${codeId}.${Math.floor(now) + 30 * 24 * 60 * 60}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${payload}.${hex}`;
}

describe('member access codes', () => {
  it('hashes and verifies a code', async () => {
    const encoded = await hashMemberCode('club-access-code-1234');
    expect(encoded.startsWith('pbkdf2-sha256$')).toBe(true);
    await expect(verifyMemberCode('club-access-code-1234', encoded)).resolves.toBe(true);
    await expect(verifyMemberCode('wrong-code-here!!', encoded)).resolves.toBe(false);
  });

  it('round-trips a signed member session', async () => {
    const token = await signMemberSession(7, SECRET, 1_700_000_000);
    await expect(memberSessionCodeId(token, SECRET, 1_700_000_000)).resolves.toBe(7);
    await expect(memberSessionCodeId(token, SECRET, 1_700_000_000 + 31 * 24 * 60 * 60)).resolves.toBeNull();
    await expect(memberSessionCodeId(token, 'other-secret', 1_700_000_000)).resolves.toBeNull();
  });

  it('rejects the pre-domain-separation member token', async () => {
    const now = 1_700_000_000;
    const legacy = await legacyMemberToken(7, SECRET, now);
    await expect(memberSessionCodeId(legacy, SECRET, now)).resolves.toBeNull();
  });

  it('does not accept an admin session token as a member session', async () => {
    const now = 1_700_000_000;
    const admin = await signSession(SECRET, 'admin-password-hash', 3600, now);
    await expect(memberSessionCodeId(admin, SECRET, now)).resolves.toBeNull();
  });
});
