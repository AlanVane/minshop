/**
 * Pure currency-scaling math — NO imports, so it's safe to use from unit-tested
 * code (e.g. parseProductForm) without pulling in the Cloudflare runtime.
 *
 * Money is stored as integer MINOR units (what Stripe uses): cents for USD/EUR,
 * pence for GBP, whole yen for JPY, thousandths for BHD. The scale per currency
 * comes from Intl's ISO 4217 data, so nothing here hardcodes 100.
 *
 * NOTE: correct for display + storage across normal currencies, but a few
 * Stripe-specific quirks aren't captured — HUF/TWD/UGX charge as zero-decimal at
 * Stripe despite 2 ISO digits, and 3-decimal currencies must be rounded to
 * multiples of 10. Add an override map here if you ever sell in those.
 */

/** Upstream default currency, shared by config and the MCP. */
export const DEFAULT_CURRENCY = 'usd';

/** Decimal places a currency uses (2 USD, 0 JPY, 3 BHD). */
export function currencyDecimals(currency: string): number {
  return (
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

/** Minor units per major unit (100 USD, 1 JPY, 1000 BHD). */
export function minorUnitsPerMajor(currency: string): number {
  return 10 ** currencyDecimals(currency);
}

/**
 * English name for a currency's minor unit, for admin copy. Prefer showing major
 * amounts with the currency code (`Price (GBP)`) when possible; use this when
 * the prose must name the subunit (e.g. "stored as pence").
 */
export function minorUnitName(currency: string): string {
  switch (currency.toUpperCase()) {
    case 'GBP':
      return 'pence';
    case 'EUR':
      return 'cents';
    case 'USD':
    case 'CAD':
    case 'AUD':
    case 'NZD':
      return 'cents';
    case 'JPY':
    case 'KRW':
    case 'VND':
      return 'units';
    case 'BHD':
    case 'KWD':
    case 'OMR':
      return 'fils';
    default:
      return currencyDecimals(currency) === 0 ? 'units' : 'minor units';
  }
}

/** Major-unit number → integer minor units (19.99 USD → 1999; 1000 JPY → 1000). */
export function toMinorUnits(major: number, currency: string): number {
  return Math.round(major * minorUnitsPerMajor(currency));
}

/** Integer minor units → major-unit number (1999 USD → 19.99; 1000 JPY → 1000). */
export function toMajorUnits(minor: number, currency: string): number {
  return minor / minorUnitsPerMajor(currency);
}

// `new Intl.NumberFormat` is expensive to construct, so cache one formatter per
// locale + currency and reuse it (a product listing calls this once per item).
const priceFormatters = new Map<string, Intl.NumberFormat>();

/**
 * Format minor units for display, in an EXPLICIT currency and (optionally) an
 * Intl locale tag; the default keeps the original en-US output.
 *
 * The currency is required on purpose. `config.formatPrice` defaults it to the
 * store's configured currency, which reads deployment vars — harmless in a
 * route, but it makes any caller binding-aware. Presentation builders take the
 * currency from their caller instead, so they stay pure and unit-testable.
 */
export function formatMoney(cents: number, currency: string, intl = 'en-US'): string {
  const code = currency.toUpperCase();
  const cacheKey = `${intl}|${code}`;
  let formatter = priceFormatters.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.NumberFormat(intl, { style: 'currency', currency: code });
    priceFormatters.set(cacheKey, formatter);
  }
  return formatter.format(toMajorUnits(cents, currency));
}
