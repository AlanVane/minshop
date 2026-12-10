import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A label record is proof money was spent. The shipment page once nested the
// whole label section under canLabel, so a refunded (or otherwise no-longer
// labelable) order hid the purchased/uncertain banner while the charge stayed
// real. Pin the contract: the banner renders from the record alone, and only
// the quote/buy UI stays behind canLabel.
const source = readFileSync(
  new URL(
    '../../src/pages/admin/orders/[id]/shipments/[shipment].astro',
    import.meta.url,
  ),
  'utf8',
);

const bannerStart = source.indexOf('{labelBannerState && (');
const buyStart = source.indexOf('{canLabel && labelBannerState === null && (');
const banner = bannerStart > -1 ? source.slice(bannerStart, buyStart) : '';

describe('shipment label banner', () => {
  it('renders the banner before the buy section', () => {
    expect(bannerStart).toBeGreaterThan(-1);
    expect(buyStart).toBeGreaterThan(bannerStart);
  });

  it('derives the banner from the label record, not label eligibility', () => {
    expect(source).toMatch(/const labelBannerState:/);
    expect(source).toContain("labelRecord.status === 'purchased'");
    expect(source).toContain('labelInFlight');
    expect(source).toContain('labelUncertain');
    expect(source).toContain('labelUnreconciled');
  });

  it('shows reconcile, force-discard, and the label link without canLabel', () => {
    expect(banner).toContain('label_reconcile');
    expect(banner).toContain('label_force_discard');
    expect(banner).toContain('labelUnreconciledHelp');
    expect(banner).toContain('labelPurchased');
    expect(banner).toContain('labelInFlight');
  });

  it('keeps only the quote/buy forms behind canLabel', () => {
    expect(banner).not.toContain('buy_label');
    expect(banner).not.toContain('label_rates');
    expect(source.slice(buyStart)).toContain('buy_label');
    expect(source.slice(buyStart)).toContain('label_rates');
  });
});
