/**
 * Packing rules, pure so the API and tests use one implementation.
 *
 * A shipment may split an order line by quantity, but it may never exceed what
 * is left, and one line may appear only once per shipment. Cross-order packing
 * is not representable by design: `shipment_items.order_item_id` is joined
 * through the shipment's own order.
 */

export interface AllocationLine {
  orderItemId: number;
  ordered: number;
  allocated: number;
}

export interface AllocationRequest {
  orderItemId: number;
  quantity: number;
}

export type AllocationError =
  | 'empty'
  | 'unknown_item'
  | 'duplicate_item'
  | 'invalid_quantity'
  | 'exceeds_remaining';

export type AllocationResult =
  | { ok: true; units: number }
  | { ok: false; reason: AllocationError; orderItemId?: number };

export function validateAllocation(
  lines: readonly AllocationLine[],
  requests: readonly AllocationRequest[],
): AllocationResult {
  if (requests.length === 0) return { ok: false, reason: 'empty' };

  const byId = new Map(lines.map((line) => [line.orderItemId, line]));
  const seen = new Set<number>();
  let units = 0;

  for (const request of requests) {
    if (!Number.isSafeInteger(request.orderItemId) || request.orderItemId <= 0) {
      return { ok: false, reason: 'unknown_item' };
    }
    if (seen.has(request.orderItemId)) {
      return { ok: false, reason: 'duplicate_item', orderItemId: request.orderItemId };
    }
    seen.add(request.orderItemId);

    const line = byId.get(request.orderItemId);
    if (!line) {
      return { ok: false, reason: 'unknown_item', orderItemId: request.orderItemId };
    }
    if (!Number.isSafeInteger(request.quantity) || request.quantity <= 0) {
      return { ok: false, reason: 'invalid_quantity', orderItemId: request.orderItemId };
    }
    const remaining = Math.max(0, line.ordered - line.allocated);
    if (request.quantity > remaining) {
      return { ok: false, reason: 'exceeds_remaining', orderItemId: request.orderItemId };
    }
    units += request.quantity;
  }

  return { ok: true, units };
}
