import { describe, expect, it } from 'vitest';
import {
  encodeCheckoutSnapshot,
  parseCheckoutSnapshot,
  type CheckoutSnapshotLine,
} from './checkoutSnapshot';

const line = (overrides: Partial<CheckoutSnapshotLine> = {}): CheckoutSnapshotLine => ({
  product: { id: 7 },
  variantId: null,
  qty: 2,
  name: 'Mug',
  unitPriceCents: 2100,
  ...overrides,
});

describe('checkout snapshot codec', () => {
  it('round-trips lines and omits a null variant to save metadata space', () => {
    const encoded = encodeCheckoutSnapshot([
      line(),
      line({ product: { id: 9 }, variantId: 3, name: 'Tee — Large', qty: 1, unitPriceCents: 2500 }),
    ]);
    expect(JSON.parse(encoded)).toEqual([
      { id: 7, q: 2, n: 'Mug', p: 2100 },
      { id: 9, v: 3, q: 1, n: 'Tee — Large', p: 2500 },
    ]);
    expect(parseCheckoutSnapshot(encoded)).toEqual([
      { productId: 7, variantId: null, name: 'Mug', priceCents: 2100, quantity: 2 },
      { productId: 9, variantId: 3, name: 'Tee — Large', priceCents: 2500, quantity: 1 },
    ]);
  });

  it('accepts the legacy array shape written before the codec', () => {
    expect(parseCheckoutSnapshot('[{"id":7,"q":2,"n":"Mug","p":2100,"v":null}]')).toEqual([
      { productId: 7, variantId: null, name: 'Mug', priceCents: 2100, quantity: 2 },
    ]);
  });

  it('treats a valid empty snapshot as empty, not malformed', () => {
    expect(parseCheckoutSnapshot('[]')).toEqual([]);
  });

  it('rejects malformed snapshots instead of silently returning no lines', () => {
    for (const raw of [
      'not json',
      '{}',
      '[null]',
      '[{"id":0,"q":1,"n":"Mug","p":100}]',
      '[{"id":7,"q":0,"n":"Mug","p":100}]',
      '[{"id":7,"q":1.5,"n":"Mug","p":100}]',
      '[{"id":7,"q":1,"n":"","p":100}]',
      '[{"id":7,"q":1,"n":"Mug","p":-1}]',
      '[{"id":7,"q":1,"n":"Mug","p":100,"v":0}]',
      '[{"id":"7","q":1,"n":"Mug","p":100}]',
    ]) {
      expect(parseCheckoutSnapshot(raw), raw).toBeNull();
    }
    expect(parseCheckoutSnapshot(null)).toBeNull();
    expect(parseCheckoutSnapshot(undefined)).toBeNull();
  });
});
