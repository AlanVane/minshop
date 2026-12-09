import { env } from 'cloudflare:workers';
import type { AstroCookies } from 'astro';
import { getConfig } from '../../config';
import { getSetting } from '../settings/db';
import { getEmailProvider } from '../email';
import { loginLinkEmail } from '../email/loginLink';
import { signToken, verifyToken } from './token';
import { normalizeOrderEmail } from '../orders/email.ts';

/**
 * Passwordless customer auth (magic-link). Default adapter for the storefront
 * "accounts" feature — no passwords stored, so no hashing/reset/breach liability.
 * Reuses the signed-token primitive (token.ts) and the EmailProvider seam.
 * Swapping to OAuth = replacing this module; the /account pages depend on these
 * functions.
 *
 * Two independent secrets domains: a magic-link token is scoped to
 * `customer-magic`, a session cookie to `customer-session`. Same-secret reuse
 * let a 15-minute login link be replayed as a 30-day cookie. The nonce table
 * also makes the link itself single-use; the token carries only the nonce, and
 * the email/expiry stay server-side.
 */
const MAGIC_TTL = 15 * 60; // login link valid 15 min
const SESSION_TTL = 30 * 24 * 3600; // session cookie valid 30 days
const COOKIE = 'customer_session';

const now = () => Date.now() / 1000;

/** Purpose-scoped HMAC keys; neither token can validate in the other's role. */
const magicKey = (secret: string) => `customer-magic:${secret}`;
const sessionKey = (secret: string) => `customer-session:${secret}`;

/** Nonces are stored hashed so a D1 read cannot mint a usable login link. */
async function hashNonce(nonce: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Accounts are usable only when the feature is on AND the signing secret is set.
 * The on/off flag is the Settings → Features toggle (D1 `accounts_enabled`),
 * falling back to the build-time `features.accounts` default when unset.
 */
export async function accountsEnabled(): Promise<boolean> {
  const override = await getSetting(env.DB, 'accounts_enabled');
  const on = override == null ? getConfig().features.accounts : override === '1';
  if (!on || !env.AUTH_SECRET) return false;
  return (await getEmailProvider()) !== null;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/**
 * Email a magic sign-in link. From the caller's view this always "succeeds" — we
 * never reveal whether anything is attached to the address (there's no account
 * record to enumerate). In dev the link is also logged so you can test without
 * email delivery.
 */
export async function requestLogin(email: string, origin: string): Promise<void> {
  const secret = env.AUTH_SECRET;
  if (!secret) return;
  const addr = normalizeOrderEmail(email) ?? '';
  if (!addr) return;

  // The token is only a capability to consume this nonce; the email it signs in
  // is read from the row, not trusted from the URL.
  const nonce = crypto.randomUUID();
  await env.DB.batch([
    // Housekeeping is bounded: both used and unused rows are dead after expiry.
    env.DB.prepare("DELETE FROM customer_login_nonces WHERE expires_at <= datetime('now')"),
    env.DB.prepare(
      `INSERT INTO customer_login_nonces (nonce_hash, email, expires_at)
       VALUES (?, ?, datetime('now', ?))`,
    ).bind(await hashNonce(nonce), addr, `+${MAGIC_TTL} seconds`),
  ]);

  const token = await signToken(nonce, magicKey(secret), MAGIC_TTL, now());
  const link = `${origin}/account/verify?token=${encodeURIComponent(token)}`;

  if (import.meta.env.DEV) console.log(`[magic-link] ${addr} → ${link}`);

  const emailer = await getEmailProvider();
  if (emailer) {
    try {
      const storeName = (await getSetting(env.DB, 'store_name')) || getConfig().storeName;
      await emailer.send(loginLinkEmail(addr, link, storeName));
    } catch (err) {
      console.error('Login email failed:', err);
    }
  }
}

/**
 * Verify and consume a magic-link token → the email it was issued for, or null.
 * The UPDATE is the atomic gate: concurrent replays race on `used_at IS NULL`,
 * and only one can return the row.
 */
export async function verifyLoginToken(token: string | null): Promise<string | null> {
  const secret = env.AUTH_SECRET;
  if (!secret) return null;
  const nonce = await verifyToken(token, magicKey(secret), now());
  if (!nonce) return null;
  try {
    const row = await env.DB.prepare(
      `UPDATE customer_login_nonces
          SET used_at = datetime('now')
        WHERE nonce_hash = ? AND used_at IS NULL
          AND datetime(expires_at) > datetime('now')
        RETURNING email`,
    )
      .bind(await hashNonce(nonce))
      .first<{ email: string }>();
    return row?.email ?? null;
  } catch (err) {
    // Pre-migration or a transient D1 failure must fail closed, not mint a
    // session from an unverified link.
    console.error('Magic-link nonce check failed:', err);
    return null;
  }
}

/** Issue the signed session cookie for a verified email. */
export async function setCustomerSession(
  cookies: AstroCookies,
  email: string,
  secure: boolean,
): Promise<void> {
  const secret = env.AUTH_SECRET;
  if (!secret) return;
  const token = await signToken(email, sessionKey(secret), SESSION_TTL, now());
  cookies.set(COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL,
  });
}

export function clearCustomerSession(cookies: AstroCookies): void {
  cookies.delete(COOKIE, { path: '/' });
}

/** The logged-in customer's email (verified session cookie), or null. */
export async function getCustomerEmail(cookies: AstroCookies): Promise<string | null> {
  const secret = env.AUTH_SECRET;
  if (!secret) return null;
  return verifyToken(cookies.get(COOKIE)?.value ?? null, sessionKey(secret), now());
}
