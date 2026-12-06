import { describe, expect, it } from 'vitest';
import { percentile, summarize } from './stats';

describe('percentile', () => {
  it('interpolates between neighbours', () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(25);
    expect(percentile([10, 20, 30, 40], 0)).toBe(10);
    expect(percentile([10, 20, 30, 40], 100)).toBe(40);
  });

  it('returns NaN for empty input', () => {
    expect(percentile([], 50)).toBeNaN();
  });
});

describe('summarize', () => {
  it('sorts before computing', () => {
    const s = summarize([300, 100, 200]);
    expect(s).toMatchObject({ count: 3, mean: 200, p50: 200, max: 300 });
    expect(s.p95).toBeCloseTo(290);
  });

  it('handles empty input', () => {
    expect(summarize([]).count).toBe(0);
    expect(summarize([]).p50).toBeNaN();
  });
});
