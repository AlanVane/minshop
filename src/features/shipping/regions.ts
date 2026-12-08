/**
 * Region/state names are merchant-authored free text. Compare them the way a
 * shopper types them: Unicode-normalized, trimmed, collapsed whitespace, and
 * case-insensitive. Stored names keep their original casing for display.
 */
export function normalizeRegion(region: string): string {
  return region.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
