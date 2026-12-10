import { describe, expect, it } from 'vitest';
import { validateAllocation } from './allocation.ts';

const lines = [
  { orderItemId: 1, ordered: 3, allocated: 1 },
  { orderItemId: 2, ordered: 1, allocated: 0 },
];

describe('validateAllocation', () => {
  it('accepts quantities within the remaining units', () => {
    expect(validateAllocation(lines, [{ orderItemId: 1, quantity: 2 }])).toEqual({
      ok: true,
      units: 2,
    });
  });

  it('rejects an empty package', () => {
    expect(validateAllocation(lines, [])).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects a line that is not in the order', () => {
    expect(validateAllocation(lines, [{ orderItemId: 9, quantity: 1 }])).toEqual({
      ok: false,
      reason: 'unknown_item',
      orderItemId: 9,
    });
  });

  it('rejects the same line twice instead of summing it', () => {
    expect(
      validateAllocation(lines, [
        { orderItemId: 1, quantity: 1 },
        { orderItemId: 1, quantity: 1 },
      ]),
    ).toEqual({ ok: false, reason: 'duplicate_item', orderItemId: 1 });
  });

  it('rejects zero and fractional quantities', () => {
    expect(validateAllocation(lines, [{ orderItemId: 1, quantity: 0 }])).toEqual({
      ok: false,
      reason: 'invalid_quantity',
      orderItemId: 1,
    });
    expect(validateAllocation(lines, [{ orderItemId: 1, quantity: 1.5 }])).toEqual({
      ok: false,
      reason: 'invalid_quantity',
      orderItemId: 1,
    });
  });

  it('rejects more than the remaining units', () => {
    expect(validateAllocation(lines, [{ orderItemId: 1, quantity: 3 }])).toEqual({
      ok: false,
      reason: 'exceeds_remaining',
      orderItemId: 1,
    });
  });
});
