import { describe, expect, it } from 'vitest';
import { parseUnderpaidReceivedCents } from './underpaid';

describe('parseUnderpaidReceivedCents', () => {
  it('accepts a partial amount in minor units', () => {
    expect(parseUnderpaidReceivedCents('12.34', 'usd', 5000)).toBe(1234);
    expect(parseUnderpaidReceivedCents('12,34', 'usd', 5000)).toBe(1234);
  });

  it('handles zero-decimal currencies', () => {
    expect(parseUnderpaidReceivedCents('1200', 'jpy', 2000)).toBe(1200);
  });

  it('rejects zero, overpayments and junk', () => {
    expect(parseUnderpaidReceivedCents('0', 'usd', 5000)).toBeNull();
    expect(parseUnderpaidReceivedCents('50.01', 'usd', 5000)).toBeNull();
    expect(parseUnderpaidReceivedCents('nope', 'usd', 5000)).toBeNull();
    expect(parseUnderpaidReceivedCents('', 'usd', 5000)).toBeNull();
  });

  it('accepts the exact charge total', () => {
    expect(parseUnderpaidReceivedCents('50.00', 'usd', 5000)).toBe(5000);
  });
});
