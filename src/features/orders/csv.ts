/**
 * One CSV cell. Quotes commas/quotes/newlines as usual, and neutralises values
 * a spreadsheet would evaluate as a formula. Emails and tracking numbers are
 * user-controlled, so a leading `=`, `+`, `-`, `@`, tab, or CR is prefixed with
 * an apostrophe; the cell then renders as text instead of executing.
 */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

export function csvField(value: unknown): string {
  const raw = value == null ? '' : String(value);
  const safe = FORMULA_LEAD.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
