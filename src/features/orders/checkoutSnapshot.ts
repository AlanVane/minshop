/**
 * Compact checkout snapshot — the cart as it crosses a provider boundary and
 * waits in `pending_payments`. Short keys are deliberate: Stripe caps a metadata
 * value at 500 characters. The full `ReservationItem` snapshot (which also
 * carries digital entitlements) lives in `checkout_reservations.items`; this is
 * the smaller, pre-payment summary a provider can echo back.
 *
 * The shape is short-lived (session / invoice TTL) and the reader accepts the
 * legacy array, so it is not versioned: a version byte would cost space in the
 * one place that is actually constrained.
 */

/** Keep a corrupt payload diagnosable without letting one row grow unbounded. */
export const SNAPSHOT_ISSUE_RAW_MAX = 4000;

export interface CheckoutSnapshotLine {
  product: { id: number };
  variantId: number | null;
  qty: number;
  name: string;
  unitPriceCents: number;
}

export interface CheckoutSnapshotItem {
  productId: number;
  variantId: number | null;
  name: string;
  priceCents: number;
  quantity: number;
}

const isInt = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min;

/** Encode the server-resolved checkout lines for provider metadata / D1. */
export function encodeCheckoutSnapshot(lines: readonly CheckoutSnapshotLine[]): string {
  return JSON.stringify(
    lines.map((line) => {
      const item: { id: number; v?: number; q: number; n: string; p: number } = {
        id: line.product.id,
        q: line.qty,
        n: line.name,
        p: line.unitPriceCents,
      };
      if (line.variantId != null) item.v = line.variantId;
      return item;
    }),
  );
}

/**
 * Parse the compact snapshot. Returns null for malformed data, [] for a valid
 * empty cart. Every field is checked because this value round-trips through a
 * provider and can be corrupted or truncated outside our control.
 */
export function parseCheckoutSnapshot(
  raw: string | null | undefined,
): CheckoutSnapshotItem[] | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const items: CheckoutSnapshotItem[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const item = row as Record<string, unknown>;
    const id = item.id;
    const quantity = item.q;
    const name = item.n;
    const priceCents = item.p;
    const variant = item.v;
    if (!isInt(id, 1) || !isInt(quantity, 1) || !isInt(priceCents, 0)) return null;
    if (typeof name !== 'string' || name.length === 0) return null;
    let variantId: number | null = null;
    if (variant != null) {
      if (!isInt(variant, 1)) return null;
      variantId = variant;
    }
    items.push({ productId: id, variantId, name, priceCents, quantity });
  }
  return items;
}
