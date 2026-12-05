import { describe, expect, it } from 'vitest';
import { memoryTier } from './memory-tier';

const coarse = (query: string) => query === '(pointer: coarse)';
const fine = () => false;
const none = new URLSearchParams();

describe('the memory tier', () => {
  it('is handheld for a coarse pointer with touch', () => {
    expect(memoryTier(coarse, 5, none)).toBe('handheld');
  });

  it('is desktop for a coarse pointer with no touch points', () => {
    expect(memoryTier(coarse, 0, none)).toBe('desktop');
  });

  it('is desktop for a fine pointer on a touch screen laptop', () => {
    expect(memoryTier(fine, 10, none)).toBe('desktop');
  });

  it('is handheld when the address asks for it', () => {
    expect(memoryTier(fine, 0, new URLSearchParams('probe&tier=handheld'))).toBe('handheld');
  });
});
