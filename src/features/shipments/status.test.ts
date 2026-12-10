import { describe, expect, it } from 'vitest';
import { deriveFulfillmentStatus, remainingQuantity } from './status.ts';

describe('deriveFulfillmentStatus', () => {
  it('is unfulfilled until a package ships', () => {
    expect(deriveFulfillmentStatus(5, 0)).toBe('unfulfilled');
  });

  it('is partially fulfilled between the first and last unit', () => {
    expect(deriveFulfillmentStatus(5, 1)).toBe('partially_fulfilled');
    expect(deriveFulfillmentStatus(5, 4)).toBe('partially_fulfilled');
  });

  it('is fulfilled when every physical unit has shipped', () => {
    expect(deriveFulfillmentStatus(5, 5)).toBe('fulfilled');
    expect(deriveFulfillmentStatus(5, 6)).toBe('fulfilled');
  });

  it('treats an order with no physical line as fulfilled once something shipped', () => {
    expect(deriveFulfillmentStatus(0, 0)).toBe('unfulfilled');
    expect(deriveFulfillmentStatus(0, 1)).toBe('fulfilled');
  });
});

describe('remainingQuantity', () => {
  it('never goes negative after a concurrent pack', () => {
    expect(remainingQuantity(3, 2)).toBe(1);
    expect(remainingQuantity(3, 3)).toBe(0);
    expect(remainingQuantity(3, 5)).toBe(0);
  });
});
