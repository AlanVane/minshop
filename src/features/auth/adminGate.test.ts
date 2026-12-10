import { describe, expect, it } from 'vitest';
import type { AccessGateDecision } from './accessGate';
import { adminGateDecision, type AdminGateInput } from './adminGate';

const bootstrap: AccessGateDecision = { action: 'bootstrap' };
const verify: AccessGateDecision = {
  action: 'verify',
  token: 'signed.jwt',
  teamDomain: 'https://team.cloudflareaccess.com',
  aud: 'aud',
};

const base: AdminGateInput = {
  dev: false,
  path: '/admin/products',
  credentialEnabled: true,
  sessionValid: true,
  access: bootstrap,
  accessIdentityValid: false,
};

describe('adminGateDecision', () => {
  it('allows local development', () => {
    expect(adminGateDecision({ ...base, dev: true })).toEqual({ action: 'allow' });
  });

  it('allows a valid password session', () => {
    expect(adminGateDecision(base)).toEqual({ action: 'allow' });
  });

  it('returns 401 for an invalid password session on an API request', () => {
    expect(
      adminGateDecision({
        ...base,
        path: '/api/admin/products',
        sessionValid: false,
      }),
    ).toEqual({
      action: 'respond',
      status: 401,
      message: 'Authentication required.',
    });
  });

  it('redirects an invalid password session on an HTML request', () => {
    expect(adminGateDecision({ ...base, sessionValid: false })).toEqual({
      action: 'redirect',
      location: '/admin/login',
    });
  });

  it('keeps the login and reset pages open when a password is set', () => {
    expect(
      adminGateDecision({ ...base, path: '/admin/login', sessionValid: false }),
    ).toEqual({ action: 'allow' });
    expect(
      adminGateDecision({
        ...base,
        path: '/admin/reset-password',
        sessionValid: false,
      }),
    ).toEqual({ action: 'allow' });
  });

  it('returns 403 when Cloudflare Access denies the request', () => {
    expect(
      adminGateDecision({
        ...base,
        credentialEnabled: false,
        access: {
          action: 'deny',
          message: 'Cloudflare Access authentication required.',
        },
      }),
    ).toEqual({
      action: 'respond',
      status: 403,
      message: 'Cloudflare Access authentication required.',
    });
  });

  it('allows a verified Access assertion', () => {
    expect(
      adminGateDecision({
        ...base,
        credentialEnabled: false,
        access: verify,
        accessIdentityValid: true,
      }),
    ).toEqual({ action: 'allow' });
  });

  it('returns 403 when an Access assertion fails verification', () => {
    expect(
      adminGateDecision({
        ...base,
        credentialEnabled: false,
        access: verify,
        accessIdentityValid: false,
      }),
    ).toEqual({
      action: 'respond',
      status: 403,
      message: 'Invalid Access token.',
    });
  });

  it('allows the bootstrap setup page', () => {
    expect(
      adminGateDecision({
        ...base,
        credentialEnabled: false,
        path: '/admin/setup',
      }),
    ).toEqual({ action: 'allow' });
  });

  it('returns 401 for bootstrap admin APIs', () => {
    expect(
      adminGateDecision({
        ...base,
        credentialEnabled: false,
        path: '/api/admin/products',
      }),
    ).toEqual({
      action: 'respond',
      status: 401,
      message: 'Admin not set up yet — complete /admin/setup first.',
    });
  });

  it('redirects bootstrap HTML requests to setup', () => {
    expect(adminGateDecision({ ...base, credentialEnabled: false })).toEqual({
      action: 'redirect',
      location: '/admin/setup',
    });
  });
});
