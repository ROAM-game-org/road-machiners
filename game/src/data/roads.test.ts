import { describe, expect, it } from 'vitest';
import { laneOffsets, roadClassHalf, roadClassWidth } from './roads';

describe('road classes', () => {
  it('makes the highway 4 lanes and 10 tiles wide', () => {
    expect(roadClassWidth('highway')).toBe(10);
    expect(roadClassHalf('highway')).toBe(5);
    expect(laneOffsets('highway')).toEqual([-3, -1, 1, 3]);
  });

  it('makes a road 2 lanes and 6 tiles wide', () => {
    expect(roadClassWidth('road')).toBe(6);
    expect(roadClassHalf('road')).toBe(3);
    expect(laneOffsets('road')).toEqual([-1, 1]);
  });
});
