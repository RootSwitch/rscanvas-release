// How long a failed send waits before it is tried again: the parent's curve,
// 60 s doubling per failure and capped at 15 minutes. One function, for an
// alert's notifications (alerts/notify.ts) and the daily summary
// (alerts/daily-summary.ts), so the two cannot come to retry on different clocks.
// Pure, and importable without the store.

/** Seconds to wait after `attempts` failures in a row (none for zero). */
export const backoffS = (attempts: number): number =>
    Math.min(60 * 2 ** Math.max(0, attempts - 1), 900);
