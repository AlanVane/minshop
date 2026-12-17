import { withTimeout } from "../http/timeout";

export interface ScheduledStep {
  label: string;
  run: () => Promise<unknown> | unknown;
}

export interface ScheduledPassOptions {
  /** Per-step deadline; one hung provider must not strand later sweeps. */
  timeoutMs?: number;
  /** Error sink (defaults to console.error with the existing log prefix). */
  onError?: (label: string, error: unknown) => void;
}

/**
 * Run the cron sweeps in order, isolating each step's failure and racing it
 * against a wall-clock deadline. A step that throws or times out is logged and
 * the remaining steps still run; the pass itself never rejects.
 */
export async function runScheduledPass(
  steps: readonly ScheduledStep[],
  { timeoutMs = 15_000, onError }: ScheduledPassOptions = {},
): Promise<void> {
  const log =
    onError ??
    ((label: string, error: unknown) => {
      console.error(`Scheduled ${label} sweep failed:`, error);
    });
  for (const step of steps) {
    try {
      await withTimeout(
        Promise.resolve().then(() => step.run()),
        timeoutMs,
        step.label,
      );
    } catch (error) {
      log(step.label, error);
    }
  }
}
