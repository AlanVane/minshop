import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The checkout forms used request.formData(), which buffers an unbounded body.
// The bounded urlencoded reader must run before any field access, refuse an
// oversized body with 413, and refuse multipart rather than parse it.
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const pages = {
  'checkout page': {
    source: read('src/pages/checkout.astro'),
    call: 'readUrlEncodedForm(Astro.request, MAX_FORM_BYTES)',
    firstUse: 'const fld',
  },
  'express page': {
    source: read('src/pages/express.astro'),
    call: 'readUrlEncodedForm(Astro.request, MAX_FORM_BYTES)',
    firstUse: 'const fld',
  },
  'checkout endpoint': {
    source: read('src/pages/api/checkout.ts'),
    call: 'readUrlEncodedForm(request, MAX_FORM_BYTES)',
    firstUse: 'form.get("product_id")',
  },
};

describe('checkout form body limit', () => {
  for (const [name, { source, call, firstUse }] of Object.entries(pages)) {
    it(`${name} reads the body before touching any field`, () => {
      expect(source).toContain(call);
      expect(source.indexOf(call)).toBeLessThan(source.indexOf(firstUse));
    });

    it(`${name} answers 413 when the body is too large`, () => {
      expect(source).toMatch(/status: 413/);
      expect(source).toContain("checkout.pay.bodyTooLarge");
    });

    it(`${name} refuses multipart instead of buffering it`, () => {
      expect(source).toMatch(/status: 415/);
      expect(source).not.toContain('formData()');
    });
  }

  it('bounds the JSON checkout body before parsing', () => {
    const source = read('src/pages/api/checkout.ts');
    expect(source).toContain('readBoundedText(request, MAX_JSON_BYTES)');
    expect(source).not.toContain('request.text()');
    expect(source).toContain('raw === null');
  });
});
