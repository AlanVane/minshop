import { enI18n, type I18n } from '../../i18n/core.ts';

/** Shared admin password policy. */
export const MIN_ADMIN_PASSWORD = 8;
export const MAX_ADMIN_PASSWORD = 128;

export interface PasswordChangeInput {
  currentOk: boolean;
  current: string;
  next: string;
  confirm: string;
}

/** The same rule for the setup, change, and recovery forms. */
export function validNewAdminPassword(password: string, confirmation: string): boolean {
  return (
    !!password.trim() &&
    password.length >= MIN_ADMIN_PASSWORD &&
    password.length <= MAX_ADMIN_PASSWORD &&
    password === confirmation
  );
}

/** Why a password change is invalid, or null when it is allowed. */
export function validatePasswordChange(
  input: PasswordChangeInput,
  i18n: I18n = enI18n,
): string | null {
  if (!input.currentOk) return i18n.t('admin.password.errors.currentIncorrect');
  if (!input.next.trim() || input.next.length < MIN_ADMIN_PASSWORD) {
    return i18n.t('admin.password.errors.tooShort', { min: MIN_ADMIN_PASSWORD });
  }
  if (input.next.length > MAX_ADMIN_PASSWORD) {
    return i18n.t('admin.password.errors.tooLong', { max: MAX_ADMIN_PASSWORD });
  }
  if (input.next !== input.confirm) return i18n.t('admin.password.errors.mismatch');
  if (input.next === input.current) return i18n.t('admin.password.errors.sameAsCurrent');
  return null;
}
