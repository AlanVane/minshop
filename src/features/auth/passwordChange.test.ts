import { describe, expect, it } from 'vitest';
import {
  MAX_ADMIN_PASSWORD,
  MIN_ADMIN_PASSWORD,
  validNewAdminPassword,
  validatePasswordChange,
} from './passwordChange';

const valid = {
  currentOk: true,
  current: 'old-password',
  next: 'new-password',
  confirm: 'new-password',
};

describe('validatePasswordChange', () => {
  it('accepts a valid change', () => {
    expect(validatePasswordChange(valid)).toBeNull();
  });

  it('rejects an incorrect current password', () => {
    expect(validatePasswordChange({ ...valid, currentOk: false })).toMatch(/Current password/);
  });

  it('rejects a short new password', () => {
    expect(
      validatePasswordChange({ ...valid, next: 'x'.repeat(MIN_ADMIN_PASSWORD - 1) }),
    ).toMatch(/at least/);
  });

  it('rejects an overlong new password', () => {
    expect(
      validatePasswordChange({ ...valid, next: 'x'.repeat(MAX_ADMIN_PASSWORD + 1) }),
    ).toMatch(/at most/);
  });

  it('rejects mismatched confirmation', () => {
    expect(validatePasswordChange({ ...valid, confirm: 'different' })).toMatch(/do not match/);
  });

  it('rejects reusing the current password', () => {
    expect(validatePasswordChange({ ...valid, next: valid.current, confirm: valid.current })).toMatch(
      /different/,
    );
  });
});

describe('validNewAdminPassword', () => {
  it('requires the shared length bounds and a matching confirmation', () => {
    expect(validNewAdminPassword('new-password', 'new-password')).toBe(true);
    expect(validNewAdminPassword('short', 'short')).toBe(false);
    expect(validNewAdminPassword('x'.repeat(MAX_ADMIN_PASSWORD + 1), 'x'.repeat(MAX_ADMIN_PASSWORD + 1))).toBe(false);
    expect(validNewAdminPassword('new-password', 'different')).toBe(false);
    expect(validNewAdminPassword('   ', '   ')).toBe(false);
  });
});
