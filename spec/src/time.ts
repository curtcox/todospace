// Lengths of time in ms, as Date counts it.
export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Wait, or less if stopped. It takes its listener off the signal, which a long run waits on many times. */
export const pause = (ms: number, stop?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (stop?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      stop?.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    stop?.addEventListener("abort", done);
  });
