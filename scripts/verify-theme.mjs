#!/usr/bin/env node
/**
 * Per-theme verification: sync, contract suite, type check, build — for the theme
 * this process resolves (usually `THEME=<id> npm run verify:theme`).
 *
 * A script rather than an npm `&&` chain for one reason: `astro check` must be
 * told which theme to type-check. Its default tsconfig follows
 * theme.config.json — deliberately, so an env-selected process never
 * rewrites the shared file (see scripts/theme-css.mjs) — which means the
 * env-selected check has to pass its per-theme tsconfig explicitly, and npm
 * scripts cannot interpolate the resolved id portably.
 *
 * Deliberately narrower than `npm run verify`: what it omits (integration,
 * MCP, scaffold, Stripe country data) is theme-independent, and re-running it
 * per theme would triple the bill to re-prove the same thing.
 */
import { spawnSync } from 'node:child_process';
import { relative } from 'node:path';
import { resolveTheme } from './themes.mjs';
import { themeTsconfigPath, writeThemeArtifacts } from './theme-css.mjs';

writeThemeArtifacts();
const { id, source } = resolveTheme();
const tsconfig = relative(process.cwd(), themeTsconfigPath(id));
console.log(`verify:theme — ${id} (from ${source})`);

// Windows resolves npx through npx.cmd; spawnSync needs the shell there.
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const useShell = process.platform === 'win32';
const steps = [
  { cmd: npx, args: ['vitest', 'run', 'test/storefront'], shell: useShell },
  { cmd: npx, args: ['astro', 'check', '--tsconfig', tsconfig], shell: useShell },
  { cmd: npx, args: ['astro', 'build'], shell: useShell },
  // process.execPath can contain spaces on Windows; run it without a shell so
  // the path is not split by cmd.exe.
  { cmd: process.execPath, args: ['scripts/check-built-css.mjs'], shell: false },
];

for (const { cmd, args, shell } of steps) {
  const { status } = spawnSync(cmd, args, { stdio: 'inherit', shell });
  if (status !== 0) process.exit(status ?? 1);
}
