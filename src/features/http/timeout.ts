/**
 * Reject unless `promise` settles within `ms`.
 *
 * Used by the cron pass, where one provider fetch that never answers would
 * otherwise hold the invocation open and starve every later sweep. Nothing is
 * cancelled: the abandoned request keeps running in the background, bounded by
 * the platform's own request timeout, while the caller moves on. The timer is
 * cleared on both settle paths, so it can never outlive the race.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  // Observe the abandoned promise. Without this a late rejection (the fetch
  // fails after the sweep moved on) becomes an unhandled rejection in cron.
  const observed = promise.catch((error) => {
    if (timedOut) {
      console.error(`${label} rejected after its deadline:`, error);
      return undefined as never;
    }
    throw error;
  });
  try {
    return await Promise.race([
      observed,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`${label} timed out after ${ms}ms`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * `fetch` with a bounded wait. The per-sweep deadline bounds the cron pass, but
 * it does not cancel an individual provider call; a hung request would keep
 * running in the background. Cron-facing adapters use this instead of bare
 * fetch so the request itself is aborted.
 */
export function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  ms = 10_000,
): Promise<Response> {
  if (init.signal) return fetch(input, init);
  return fetch(input, { ...init, signal: AbortSignal.timeout(ms) });
}
