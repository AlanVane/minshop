import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import {
  adminCredential,
  adminPasswordHash,
  changeAdminPassword,
  createAdminRecoveryCode,
  hasAdminRecoveryCode,
  recoverAdminPassword,
  setAdminPassword,
} from '../../src/features/auth/admin.ts';

const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("ok") } }',
  compatibilityDate: '2026-07-20',
  d1Databases: ['DB'],
});

try {
  const db = await mf.getD1Database('DB');
  await db
    .prepare(
      'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    )
    .run();

  await setAdminPassword(db, 'old-password');
  const hash = await adminPasswordHash(db);
  assert.ok(hash, 'the password hash is stored');

  const code = await createAdminRecoveryCode(db, hash);
  assert.ok(code, 'a recovery code is generated');
  assert.match(code, /^[a-f0-9]{6}(-[a-f0-9]{6}){7}$/, 'the code is 48 hex characters in groups');
  assert.equal(await hasAdminRecoveryCode(db), true);

  assert.equal(await createAdminRecoveryCode(db, 'stale-hash'), null);
  assert.equal(await recoverAdminPassword(db, '0'.repeat(48), 'new-password'), false);
  assert.equal(await recoverAdminPassword(db, code, 'new-password'), true);
  assert.equal(await hasAdminRecoveryCode(db), false, 'the code is consumed');
  assert.equal(await recoverAdminPassword(db, code, 'another-password'), false);

  const cred = await adminCredential(db);
  assert.equal(await cred.verify('new-password'), true);
  assert.equal(await cred.verify('old-password'), false);
  assert.equal(
    await changeAdminPassword(db, hash, 'third-password'),
    false,
    'a stale credential cannot change the password',
  );

  console.log('Admin recovery passed: one-time code rotates the password and cannot be reused');
} finally {
  await mf.dispose();
}
