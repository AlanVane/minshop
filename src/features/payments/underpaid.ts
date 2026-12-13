import { toMinorUnits } from '../../money.ts';

/**
 * Parse the amount an underpaid charge actually delivered. Cents are integer
 * minor units; the UI may submit a comma decimal. The value cannot exceed the
 * original charge, and zero is not a partial payment.
 */
export function parseUnderpaidReceivedCents(
  raw: string,
  currency: string,
  maxCents: number,
): number | null {
  const value = Number(raw.trim().replace(',', '.'));
  if (!Number.isFinite(value)) return null;
  const cents = toMinorUnits(value, currency);
  if (!Number.isInteger(cents) || cents <= 0 || cents > maxCents) return null;
  return cents;
}
