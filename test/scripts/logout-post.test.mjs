import { describe, expect, it } from 'vitest';

// Deliberately .mjs, not .ts: tsconfig's `types` is pinned to the Cloudflare
// types, so node builtins have no declarations in a .ts file here.
import { readFileSync } from 'node:fs';

const source = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// Signing out is a state change, and the old pages did it on GET: any
// cross-site link or prefetch could log the user out. The pages must reject
// GET, and the UI must submit a POST form.
describe('logout requires POST', () => {
  it.each(['src/pages/admin/logout.astro', 'src/pages/account/logout.astro'])(
    '%s rejects GET before touching the session',
    (path) => {
      const page = source(path);
      const check = page.search(/request\.method !== 'POST'/);
      expect(check).toBeGreaterThan(-1);
      expect(page).toMatch(/status:\s*405/);
      expect(page).toMatch(/Allow:\s*'POST'/);
      // The method gate must come first, or a GET would already have cleared it.
      const afterCheck = page.slice(check);
      expect(afterCheck).toMatch(/cookies\.delete|clearCustomerSession\(/);
    },
  );

  it.each([
    ['src/layouts/AdminLayout.astro', '/admin/logout'],
    ['src/pages/account/index.astro', '/account/logout'],
  ])('%s submits a POST form to %s instead of linking', (path, action) => {
    const component = source(path);
    expect(component).toMatch(
      new RegExp(`<form[^>]*method="post"[^>]*action="${action}"|<form[^>]*action="${action}"[^>]*method="post"`),
    );
    expect(component).not.toContain(`href="${action}"`);
  });
});
