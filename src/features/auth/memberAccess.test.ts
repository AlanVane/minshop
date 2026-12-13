import { describe, expect, it } from 'vitest';
import {
  isMemberPublicPath,
  memberAccessMode,
  publicProductVisibilitySql,
  readMemberAccessMode,
  readMemberAccessSettings,
} from './memberAccess';

describe('memberAccessMode', () => {
  it('defaults to off', () => {
    expect(memberAccessMode(undefined)).toBe('off');
    expect(memberAccessMode({ memberAccessMode: 'store' } as never)).toBe('store');
  });
});

// A settings read is what decides whether the storefront is gated, so a failed
// read must never look like "no settings" — memberAccessMode reads that as
// 'off' and the gate would fall open.
describe('readMemberAccessSettings', () => {
  it('returns the loaded settings', async () => {
    const settings = { memberAccessMode: 'store' } as never;
    await expect(readMemberAccessSettings(async () => settings)).resolves.toEqual({
      available: true,
      settings,
    });
  });

  it('reports an unreadable settings table instead of returning undefined', async () => {
    const result = await readMemberAccessSettings(async () => {
      throw new Error('D1_ERROR: no such table: settings');
    });
    expect(result).toEqual({ available: false });
    expect(result).not.toHaveProperty('settings');
  });
});

describe('readMemberAccessMode', () => {
  const dbWith = (value: string | null | Error) =>
    ({
      prepare() {
        return {
          async first() {
            if (value instanceof Error) throw value;
            return value === null ? null : { value };
          },
        };
      },
    }) as never;

  it('reads the mode without loading the full settings document', async () => {
    await expect(readMemberAccessMode(dbWith('store'))).resolves.toBe('store');
    await expect(readMemberAccessMode(dbWith('selective'))).resolves.toBe('selective');
    await expect(readMemberAccessMode(dbWith(null))).resolves.toBe('off');
  });

  it('returns null when even the mode row is unreadable', async () => {
    await expect(
      readMemberAccessMode(dbWith(new Error('no such table: settings'))),
    ).resolves.toBeNull();
  });
});

describe('isMemberPublicPath', () => {
  it('allows login, webhooks, and admin without a session', () => {
    expect(isMemberPublicPath('/login')).toBe(true);
    expect(isMemberPublicPath('/api/webhook/stripe')).toBe(true);
    expect(isMemberPublicPath('/api/paypal/return')).toBe(true);
    expect(isMemberPublicPath('/api/sumup/return')).toBe(true);
    expect(isMemberPublicPath('/admin/products')).toBe(true);
    expect(isMemberPublicPath('/products/tee')).toBe(false);
    expect(isMemberPublicPath('/api/products')).toBe(false);
    // Capability URLs carry their own token; email links must work on a new device.
    expect(isMemberPublicPath('/order/ord_token')).toBe(true);
    expect(isMemberPublicPath('/order/ord_token/download/itm_1')).toBe(true);
    expect(isMemberPublicPath('/pay/otk_token')).toBe(true);
  });
});

describe('publicProductVisibilitySql', () => {
  it('excludes product and category flags', () => {
    expect(publicProductVisibilitySql('p')).toContain('p.members_only = 0');
    expect(publicProductVisibilitySql('p')).toContain('c.members_only = 1');
  });
});
