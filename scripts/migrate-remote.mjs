// Guarded wrapper for the production migration command.
//
// `npm run deploy` and provision-cf.sh already refuse when
// migrations/DO-NOT-APPLY is present. The documented manual command used to go
// straight to wrangler, so a merchant following the recipe could apply exactly
// the migrations the marker holds back. Use the same pure gate here, before any
// remote call.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateMigrationHold } from './deploy-plan.mjs';

const root = resolve(import.meta.dirname, '..');
const marker = resolve(root, 'migrations/DO-NOT-APPLY');

try {
  validateMigrationHold({
    raw: existsSync(marker) ? readFileSync(marker, 'utf8') : null,
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const result = spawnSync(
  npx,
  ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--remote'],
  {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  },
);

if (result.error) {
  console.error(`Remote migration failed to start: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
