import { Miniflare } from 'miniflare';

const MODULE_NAME = 'test-worker.mjs';
const SCRIPT = 'export default { fetch() { return new Response("ok") } }';

export interface TestMiniflareOptions {
  d1?: string[];
  compatibilityDate?: string;
}

/**
 * Miniflare 5 replaced the v4 top-level worker options with a worker-config
 * array. Every integration test here needs the same thing: a dummy fetch
 * worker and a D1 binding. Keeping that shape in one place means the tests
 * describe their fixture, not the runtime's configuration schema.
 */
export function createMiniflare({
  d1 = ['DB'],
  compatibilityDate = '2026-07-20',
}: TestMiniflareOptions = {}): Miniflare {
  return new Miniflare({
    workers: [
      {
        config: {
          name: 'test-worker',
          compatibilityDate,
          manifest: {
            mainModule: MODULE_NAME,
            modulesRoot: process.cwd(),
            modules: {
              [MODULE_NAME]: { type: 'esm', contents: SCRIPT },
            },
          },
          env: Object.fromEntries(
            d1.map((name) => [name, { type: "d1", id: name }]),
          ),
          exports: {},
        },
        dev: {
          rootPath: process.cwd(),
          unsafeRegisterWorker: true,
          stripCfConnectingIp: true,
        },
      },
    ],
  });
}
