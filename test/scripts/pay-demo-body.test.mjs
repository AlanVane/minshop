import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The demo POST used request.formData(), which buffers an unbounded body. The
// bounded reader must run first, and the urlencoded body must be rebuilt into the
// FormData that settleDemoCheckout takes. A source assertion stops a refactor
// from restoring the unbounded parse.
const source = readFileSync(
  new URL('../../src/pages/pay/[publicId].astro', import.meta.url),
  'utf8',
);

describe('demo /pay POST body limit', () => {
  it('reads the POST body through the bounded reader', () => {
    expect(source).toContain("from '../../features/http/requestBody'");
    expect(source).toMatch(/MAX_DEMO_FORM_BYTES\s*=\s*\d+\s*\*\s*1024/);
    expect(source).toContain('readBoundedText(Astro.request, MAX_DEMO_FORM_BYTES)');
  });

  it('returns 413 before any form parsing or settlement', () => {
    const boundedAt = source.indexOf('readBoundedText(Astro.request');
    const formAt = source.indexOf('new FormData()');
    const settleAt = source.indexOf('settleDemoCheckout(');
    expect(boundedAt).toBeGreaterThan(-1);
    expect(formAt).toBeGreaterThan(boundedAt);
    expect(settleAt).toBeGreaterThan(formAt);
    expect(source).toMatch(/if \(body === null\) return new Response\(.*\{ status: 413 \}\);/);
  });

  it('never parses the request directly', () => {
    expect(source).not.toContain('Astro.request.formData()');
  });
});
