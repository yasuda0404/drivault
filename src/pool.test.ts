import { describe, expect, it } from 'vitest';
import { runPool } from './pool';

const tick = () => new Promise((r) => setTimeout(r, 1));

describe('runPool', () => {
  it('never runs more than the given concurrency', async () => {
    let running = 0;
    let peak = 0;
    await runPool([...Array(20).keys()], 4, async () => {
      running++;
      peak = Math.max(peak, running);
      await tick();
      running--;
    });
    expect(peak).toBe(4);
  });

  it('keeps input order and collects failures without stopping', async () => {
    const results = await runPool([1, 2, 3], 2, async (n) => {
      await tick();
      if (n === 2) throw new Error('boom');
      return n * 10;
    });
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(results[0]).toEqual({ status: 'fulfilled', value: 10 });
  });

  it('handles empty input', async () => {
    expect(await runPool([], 8, async () => 1)).toEqual([]);
  });
});
