import { describe, expect, it } from 'vitest';
import { fitWithin } from './shrink';

describe('fitWithin', () => {
  it('scales the long side down to the limit, keeping the aspect ratio', () => {
    expect(fitWithin(4032, 3024, 2560)).toEqual({ width: 2560, height: 1920 });
    expect(fitWithin(3024, 4032, 1280)).toEqual({ width: 960, height: 1280 });
  });

  it('leaves images that already fit', () => {
    expect(fitWithin(2560, 1000, 2560)).toBeNull();
    expect(fitWithin(800, 600, 1920)).toBeNull();
  });
});
