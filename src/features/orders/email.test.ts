import { describe, expect, it } from 'vitest';
import { normalizeOrderEmail } from './email';

describe('normalizeOrderEmail', () => {
  it('trims and lower-cases an address', () => {
    expect(normalizeOrderEmail(' Buyer@Example.com ')).toBe('buyer@example.com');
  });

  it('treats blank and missing addresses as absent', () => {
    expect(normalizeOrderEmail('   ')).toBeNull();
    expect(normalizeOrderEmail(null)).toBeNull();
    expect(normalizeOrderEmail(undefined)).toBeNull();
  });
});
