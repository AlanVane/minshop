/** Shared admin password policy. */
export const MIN_ADMIN_PASSWORD = 8;

export interface PasswordChangeInput {
  currentOk: boolean;
  current: string;
  next: string;
  confirm: string;
}

/** Why a password change is invalid, or null when it is allowed. */
export function validatePasswordChange(input: PasswordChangeInput): string | null {
  if (!input.currentOk) return 'Current password is incorrect.';
  if (input.next.length < MIN_ADMIN_PASSWORD) {
    return `New password must be at least ${MIN_ADMIN_PASSWORD} characters.`;
  }
  if (input.next !== input.confirm) return 'New passwords do not match.';
  if (input.next === input.current) return 'New password must be different from the current one.';
  return null;
}
