import type { AccessGateDecision } from './accessGate.ts';
import { enI18n, type I18n } from '../../i18n/core.ts';

export type AdminGateDecision =
  | { action: 'allow' }
  | { action: 'redirect'; location: string }
  | { action: 'respond'; status: 401 | 403; message: string };

export interface AdminGateInput {
  /** Local `astro dev` has no Access edge in front of it. */
  dev: boolean;
  path: string;
  /** A password hash is set in D1 (the setup wizard has run). */
  credentialEnabled: boolean;
  /** The request carries a valid signed admin session cookie. */
  sessionValid: boolean;
  /** Result of accessGateDecision() — no JWT verification happens here. */
  access: AccessGateDecision;
  /** Whether an Access assertion in `access` actually verified. */
  accessIdentityValid: boolean;
}

/**
 * The pure precedence of the admin gate (see src/middleware.ts for the prose).
 * Kept free of DB/env/JWT access so every branch can be matrix-tested:
 *
 *   dev → allow
 *   password set → login/reset open, valid session open, API 401, HTML 303
 *   Access deny → 403; Access verify → allow or 403
 *   bootstrap → /admin/setup open, API 401, other HTML 303 to setup
 */
export function adminGateDecision(
  input: AdminGateInput,
  i18n: I18n = enI18n,
): AdminGateDecision {
  if (input.dev) return { action: 'allow' };

  if (input.credentialEnabled) {
    // The login and recovery pages must be reachable unauthenticated.
    if (input.path === '/admin/login' || input.path === '/admin/reset-password') {
      return { action: 'allow' };
    }
    if (input.sessionValid) return { action: 'allow' };
    // Not authenticated: humans go to the login form, API callers get 401.
    if (input.path.startsWith('/api/')) {
      return {
        action: 'respond',
        status: 401,
        message: i18n.t('admin.gate.authRequired'),
      };
    }
    return { action: 'redirect', location: '/admin/login' };
  }

  if (input.access.action === 'deny') {
    return { action: 'respond', status: 403, message: input.access.message };
  }
  if (input.access.action === 'verify') {
    if (input.accessIdentityValid) return { action: 'allow' };
    return {
      action: 'respond',
      status: 403,
      message: i18n.t('admin.access.invalidToken'),
    };
  }

  // Bootstrap (first run): no password and no Access configuration.
  if (input.path === '/admin/setup') return { action: 'allow' };
  if (input.path.startsWith('/api/')) {
    return {
      action: 'respond',
      status: 401,
      message: i18n.t('admin.gate.notSetUp'),
    };
  }
  return { action: 'redirect', location: '/admin/setup' };
}
