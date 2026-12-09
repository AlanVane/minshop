/**
 * The one customer-email identity rule: trim surrounding whitespace and
 * lower-case. Orders are keyed by this value, so every write and lookup uses it
 * instead of repeating the expression (and letting the two drift apart).
 */
export function normalizeOrderEmail(email: string | null | undefined): string | null {
  const normalized = email?.trim().toLowerCase();
  return normalized ? normalized : null;
}
