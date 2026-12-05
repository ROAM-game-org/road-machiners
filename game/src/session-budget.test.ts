import { describe, expect, it } from 'vitest';
import { SESSION_SHAPES } from './data/perf';
import { liveAt, longestSong, shareBytes, unitsOf, type SessionUnits } from './session-budget';

const UNITS: SessionUnits = { tiles: 100, corners: 121, groundSide: 50, screenPixels: 1000, songSeconds: 200 };

describe('unitsOf', () => {
  it('counts tiles and corners from the map side and the drawn pixels from the reference screen', () => {
    const units = unitsOf(SESSION_SHAPES.handheld, 10, 50, 200);

    expect(units).toEqual({ tiles: 100, corners: 121, groundSide: 50, screenPixels: 844 * 390 * 4, songSeconds: 200 });
  });
});

describe('shareBytes', () => {
  it('multiplies each owner share by its unit count', () => {
    expect(shareBytes('ground.looks', UNITS)).toBe(200);
    expect(shareBytes('ground.roadField.copy', UNITS)).toBe(121 * 16);
    expect(shareBytes('ground.bake.unsaved', UNITS)).toBe(50 * 50 * 4);
    expect(shareBytes('gpu.canvas', UNITS)).toBe(36_000);
  });

  it('throws for an owner with no share', () => {
    expect(() => shareBytes('ground.unknown', UNITS)).toThrow('ground.unknown');
  });
});

describe('liveAt', () => {
  it('counts a share at its first and last mark and not outside them', () => {
    expect(liveAt('painting the road mask', UNITS).get('arrays')?.owners).toContain('ground.roadMask.copy');
    expect(liveAt('reading the ground looks', UNITS).get('arrays')?.owners).not.toContain('ground.roadMask.copy');
    expect(liveAt('blocks filled', UNITS).get('arrays')?.owners).not.toContain('ground.roadMask.copy');
  });

  it('keeps a share that plays after the boot out of every boot step', () => {
    expect(liveAt('drawing the first frame', UNITS).get('worker')?.owners).not.toContain('worker.nav');
    expect(liveAt('running', UNITS).get('worker')?.owners).toContain('worker.nav');
  });

  it('keeps a share that lasts to the end live once the blocks are filled', () => {
    expect(liveAt('blocks filled', UNITS).get('gpu')?.owners).toContain('gpu.canvas');
  });

  it('sums the bytes of the live owners in each category', () => {
    const sound = liveAt('running', UNITS).get('sound');

    expect(sound?.bytes).toBe(shareBytes('sound.bank', UNITS) + shareBytes('sound.music', UNITS) + shareBytes('music.kit', UNITS));
  });
});

describe('longestSong', () => {
  it('reads the longest combat song in seconds', () => {
    expect(longestSong()).toBeGreaterThan(0);
  });
});
