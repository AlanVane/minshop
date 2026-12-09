/**
 * Order-level fulfillment is derived from what actually left the shop, never
 * written by hand on a shipping order. Pure so the admin list, CSV, tests, and
 * the SQL projection can agree on the same three states.
 */

export type FulfillmentStatus = 'unfulfilled' | 'partially_fulfilled' | 'fulfilled';

/**
 * `shippableUnits` is the sum of physical order-line quantities. `shippedUnits`
 * is the sum inside shipped shipments. Digital lines never enter either side.
 */
export function deriveFulfillmentStatus(
  shippableUnits: number,
  shippedUnits: number,
): FulfillmentStatus {
  if (shippedUnits <= 0) return 'unfulfilled';
  if (shippableUnits <= 0) return 'fulfilled';
  return shippedUnits >= shippableUnits ? 'fulfilled' : 'partially_fulfilled';
}

/** Units of one order line still available to pack. */
export function remainingQuantity(ordered: number, allocated: number): number {
  return Math.max(0, ordered - allocated);
}
