import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolveTheme } from './scripts/themes.mjs';
import { themeCssPath, writeThemeArtifacts } from './scripts/theme-css.mjs';
import { IMAGE_FADE_SCRIPT } from './src/features/http/imageFadeScript.ts';

const imageFadeHash = `sha256-${createHash('sha256').update(IMAGE_FADE_SCRIPT).digest('base64')}`;

// SSR on Cloudflare Workers. platformProxy lets `astro dev` read bindings
// (D1, R2, vars) from wrangler.jsonc locally.
// Tailwind v4 is wired via its Vite plugin (the old @astrojs/tailwind
// integration is deprecated).

// Which theme this build compiles. Resolved once, here, and shared
// with Tailwind through the #theme-css alias below — the template alias
// and the CSS scope must never disagree, or the build succeeds while shipping
// an unstyled or wrongly styled site. The generated files are written for ALL
// themes and are byte-identical no matter which theme this process selected, so a
// concurrent build for another theme cannot fight a running dev server over
// them (see the design rule in scripts/theme-css.mjs).
const theme = resolveTheme();
writeThemeArtifacts();

// Stamp every build with the theme it was compiled for. The deploy scripts
// refuse to ship an artifact whose stamp disagrees with the current
// selection — without this, `deploy --skip-build` happily deploys whatever
// design happened to be in dist/, and nothing ever knows.
const themeStamp = {
  name: 'minshop:theme-stamp',
  hooks: {
    'astro:build:done': async () => {
      const { writeFileSync, mkdirSync } = await import('node:fs');
      // fileURLToPath, not URL.pathname: on Windows the pathname is
      // '/C:/…', which resolves to the wrong location entirely.
      const distDir = fileURLToPath(new URL('./dist', import.meta.url));
      mkdirSync(distDir, { recursive: true });
      writeFileSync(
        fileURLToPath(new URL('./dist/theme.json', import.meta.url)),
        `${JSON.stringify({ theme: theme.id }, null, 2)}\n`,
      );
    },
  },
};

export default defineConfig({
  output: 'server',
  integrations: [themeStamp],
  // Replaced by the equivalent middleware guard so the bearer-capability
  // /pay/otk_… form can support clients that omit Origin without weakening
  // cookie-authenticated Admin/account forms.
  //
  // CSP hashes are rendered into the page as a <meta> policy because the
  // storefront HTML is edge-cached; a nonce generated per origin request would
  // not match the cached body on a later hit. Inline styles are used for
  // animation delays, layout presets, and a few colour states, so style-src
  // stays permissive while script-src keeps its generated hashes. Turnstile's
  // external script is explicitly allowed.
  security: {
    checkOrigin: false,
    csp: {
      scriptDirective: {
        resources: ["'self'", 'https://challenges.cloudflare.com'],
        // The early Layout script is manual `is:inline` (not bundled by Astro),
        // so its hash is supplied at build time. Astro's own bundled scripts
        // are hashed automatically.
        hashes: [imageFadeHash],
      },
      styleDirective: {
        resources: ["'self'", "'unsafe-inline'"],
      },
    },
  },
  adapter: cloudflare({
    // Keep Cloudflare Images opt-in. The adapter otherwise auto-provisions an
    // IMAGES binding even though minshop stores and serves originals from R2.
    imageService: 'passthrough',
    platformProxy: { enabled: true },
  }),
  vite: {
    plugins: [
      // Test-only build override: lets the integration gate build a store with
      // another build-time config (e.g. currency MYR for the CHIP webhook rail)
      // without editing the checked-in store.config.ts.
      ...(process.env.MINSHOP_STORE_CONFIG_OVERRIDE
        ? [
            {
              name: 'minshop:store-config-override',
              enforce: 'pre',
              resolveId(source, importer) {
                if (
                  source === './store.config' &&
                  importer?.endsWith('/src/config.ts')
                ) {
                  return process.env.MINSHOP_STORE_CONFIG_OVERRIDE;
                }
              },
            },
          ]
        : []),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        '#theme': theme.dir,
        // The per-theme stylesheet this process compiles. Selection by alias is
        // the point: the files on disk never change per process, only which
        // one global.css's @import resolves to. Tailwind v4's plugin follows
        // Vite aliases in CSS @import (probed before relying on it).
        '#theme-css': themeCssPath(theme.id),
      },
    },
  },
});
