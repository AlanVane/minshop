import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The deploy and provision paths refuse a held migration set. The documented
// manual command must use the same gate, or the hold marker is only advisory.

const pkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
);
const wrapper = readFileSync(
  new URL('../../scripts/migrate-remote.mjs', import.meta.url),
  'utf8',
);

describe('remote migration wrapper', () => {
  it('routes the npm script through the guarded wrapper', () => {
    expect(pkg.scripts['db:migrate:remote']).toBe(
      'node scripts/migrate-remote.mjs',
    );
  });

  it('uses the same hold validator as deploy', () => {
    expect(wrapper).toContain('validateMigrationHold');
    expect(wrapper).toContain('migrations/DO-NOT-APPLY');
    expect(wrapper.indexOf('validateMigrationHold({')).toBeLessThan(
      wrapper.indexOf('const result = spawnSync'),
    );
  });
});
