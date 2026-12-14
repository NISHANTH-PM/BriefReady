import { describe, expect, it } from 'vitest';
import { createInFlightGuard } from './singleFlight';

describe('createInFlightGuard', () => {
  it('allows exactly one submission until the slot is released', () => {
    const guard = createInFlightGuard();

    expect(guard.active).toBe(false);
    expect(guard.tryAcquire()).toBe(true);
    expect(guard.active).toBe(true);
    // A second activation while the request is in flight is rejected synchronously.
    expect(guard.tryAcquire()).toBe(false);

    guard.release();

    expect(guard.active).toBe(false);
    expect(guard.tryAcquire()).toBe(true);
  });
});
