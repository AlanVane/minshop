import { describe, expect, it } from 'vitest';
import { MIN_ADMIN_PASSWORD, validatePasswordChange } from './passwordChange';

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

  it('rejects mismatched confirmation', () => {
    expect(validatePasswordChange({ ...valid, confirm: 'different' })).toMatch(/do not match/);
  });

  it('rejects reusing the current password', () => {
    expect(validatePasswordChange({ ...valid, next: valid.current, confirm: valid.current })).toMatch(
      /different/,
    );
  });
});
