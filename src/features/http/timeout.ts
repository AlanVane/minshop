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
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
