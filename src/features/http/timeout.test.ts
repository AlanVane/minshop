import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout } from './timeout';

const never = <T>() => new Promise<T>(() => {});

describe('withTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves with the promise value before the deadline', async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve('ok'), 1_000, 'demo')).resolves.toBe('ok');
  });

  it('rejects with an error naming the label after the deadline', async () => {
    vi.useFakeTimers();
    const result = withTimeout(never<string>(), 1_000, 'Lightning sweep');
    const assertion = expect(result).rejects.toThrow('Lightning sweep timed out after 1000ms');
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
  });

  it('absorbs a rejection that arrives after the deadline', async () => {
    vi.useFakeTimers();
    let rejectLate: (error: Error) => void = () => {};
    const late = new Promise<string>((_resolve, reject) => {
      rejectLate = reject;
    });
    const result = withTimeout(late, 1_000, 'late sweep');
    const assertion = expect(result).rejects.toThrow('late sweep timed out');
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
    rejectLate(new Error('provider failed after the sweep moved on'));
    await vi.runAllTimersAsync();
  });

  it('clears its timer on both settle paths', async () => {
    vi.useFakeTimers();

    await withTimeout(Promise.resolve(1), 1_000, 'demo');
    expect(vi.getTimerCount()).toBe(0);

    const rejected = withTimeout(Promise.reject(new Error('boom')), 1_000, 'demo');
    await expect(rejected).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });
});
