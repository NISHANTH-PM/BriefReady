import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from './clipboard';

describe('client message copy', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('copies the exact generated message to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const message = 'Hi team,\nPlease confirm the launch date.';
    await copyTextToClipboard(message);

    expect(writeText).toHaveBeenCalledWith(message);
  });
});
