/**
 * A tiny synchronous guard for "one submission at a time" UI flows.
 *
 * React state updates are asynchronous, so `disabled={isSubmitting}` alone leaves a window
 * where a fast double activation can fire the same request twice. An in-flight guard is a
 * synchronous check that closes that window without adding retries or timers.
 */
export interface InFlightGuard {
  /** Claim the slot. Returns `false` when a request is already in flight. */
  tryAcquire(): boolean;
  /** Release the slot once the request settles (always run this in `finally`). */
  release(): void;
  /** Whether the slot is currently claimed. */
  readonly active: boolean;
}

export function createInFlightGuard(): InFlightGuard {
  let active = false;
  return {
    tryAcquire() {
      if (active) return false;
      active = true;
      return true;
    },
    release() {
      active = false;
    },
    get active() {
      return active;
    },
  };
}
