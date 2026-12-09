import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import type { AstroCookies } from 'astro';
import { env } from 'cloudflare:workers';
import { getEmailProvider } from '../email';
import { loginLinkEmail } from '../email/loginLink';
import { getSetting } from '../settings/db';
import {
  getCustomerEmail,
  requestLogin,
  setCustomerSession,
  verifyLoginToken,
} from './customer';

vi.mock('../email', () => ({ getEmailProvider: vi.fn() }));
vi.mock('../email/loginLink', () => ({ loginLinkEmail: vi.fn() }));
vi.mock('../settings/db', () => ({ getSetting: vi.fn() }));

const testEnv = env as unknown as { AUTH_SECRET?: string; DB: D1Database };
const sendEmail = vi.fn(async (_message: { text: string }) => {});
const nonces = new Map<string, { email: string; expiresAt: number; usedAt: number | null }>();

const nowSeconds = () => Math.floor(Date.now() / 1000);

function statement(sql: string, binds: unknown[] = []) {
  return {
    sql,
    binds,
    bind(...args: unknown[]) {
      return statement(sql, args);
    },
    async run() {
      if (sql.includes('INSERT INTO customer_login_nonces')) {
        const [hash, email, modifier] = binds as [string, string, string];
        const seconds = Number(modifier.replace('+', '').replace(' seconds', ''));
        nonces.set(hash, { email, expiresAt: nowSeconds() + seconds, usedAt: null });
      }
      if (sql.includes('DELETE FROM customer_login_nonces')) {
        for (const [hash, row] of nonces) {
          if (row.expiresAt <= nowSeconds()) nonces.delete(hash);
        }
      }
      return {};
    },
    async first() {
      if (!sql.includes('UPDATE customer_login_nonces')) return null;
      const hash = String(binds[0]);
      const row = nonces.get(hash);
      if (!row || row.usedAt !== null || row.expiresAt <= nowSeconds()) return null;
      row.usedAt = nowSeconds();
      return { email: row.email };
    },
  };
}

function fakeDb(): D1Database {
  return {
    prepare(sql: string) {
      return statement(sql);
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      for (const st of statements) await st.run();
      return [];
    },
  } as unknown as D1Database;
}

function fakeCookies(): AstroCookies {
  let value: string | undefined;
  return {
    set(_name: string, next: string) {
      value = next;
    },
    get(_name: string) {
      return value === undefined ? undefined : { value };
    },
    delete() {
      value = undefined;
    },
  } as unknown as AstroCookies;
}

beforeEach(() => {
  vi.clearAllMocks();
  nonces.clear();
  testEnv.AUTH_SECRET = 'test-customer-auth-secret';
  testEnv.DB = fakeDb();
  vi.mocked(getSetting).mockResolvedValue('Test Store' as never);
  vi.mocked(getEmailProvider).mockResolvedValue({ send: sendEmail } as never);
  vi.mocked(loginLinkEmail).mockImplementation(
    ((to: string, link: string) => ({ to, subject: 'Sign in', text: link, html: link })) as never,
  );
});

describe('customer magic-link auth', () => {
  it('consumes a link once and rejects it as a session cookie', async () => {
    await requestLogin(' Customer@Example.com ', 'https://shop.test');
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const message = sendEmail.mock.calls[0][0] as { text: string };
    const token = new URL(message.text).searchParams.get('token');
    expect(token).toBeTruthy();

    expect(await verifyLoginToken(token)).toBe('customer@example.com');
    expect(await verifyLoginToken(token)).toBeNull();

    const cookies = fakeCookies();
    cookies.set('customer_session', token!);
    expect(await getCustomerEmail(cookies)).toBeNull();
  });

  it('validates a session issued under the session key', async () => {
    const cookies = fakeCookies();
    await setCustomerSession(cookies, 'customer@example.com', false);
    expect(await getCustomerEmail(cookies)).toBe('customer@example.com');
  });
});
