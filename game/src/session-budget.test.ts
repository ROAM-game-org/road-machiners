import { describe, expect, it } from 'vitest';
import { MEMORY_SHARES, SESSION_MARKS, SESSION_SHAPES, type MemoryTierId } from './data/perf';
import { MEMORY_CATEGORIES, type MemoryCategory } from './memory-ledger';
import { fitOf, liveAt, longestSong, shareBytes, unitsOf, type FitRow, type SessionUnits } from './session-budget';
import { groundSide } from './three/render/terrain';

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

const MAP_SIDES = [1872, 800];

const CEILINGS: Record<MemoryTierId, { budgetsMb: Record<MemoryCategory, number>; untrackedMb: number; longTaskMs: number; heapMb: number }> = {
  desktop: { budgetsMb: { gpu: 600, arrays: 300, sound: 300, worker: 250 }, untrackedMb: 64, longTaskMs: 4500, heapMb: 1188 },
  handheld: { budgetsMb: { gpu: 600, arrays: 250, sound: 300, worker: 250 }, untrackedMb: 64, longTaskMs: 4500, heapMb: 1188 },
};

function overBudget(row: FitRow): string {
  const top = row.top.map((owner) => `${owner.owner} ${owner.mb.toFixed(1)}`).join(', ');
  return `${row.mark}: ${row.category} ${row.mb.toFixed(1)} MB over ${row.budgetMb} MB (${top})`;
}

describe('every declared share fits', () => {
  for (const tier of Object.keys(SESSION_SHAPES) as MemoryTierId[])
    for (const mapSide of MAP_SIDES)
      it(`fits a ${tier} on a ${mapSide} map at every boot step`, () => {
        const shape = SESSION_SHAPES[tier];
        const units = unitsOf(shape, mapSide, groundSide(mapSide, tier), longestSong());

        const over = fitOf(shape, units).filter((row) => row.mb > row.budgetMb).map(overBudget);

        expect(over, `${tier} on a ${mapSide} map`).toEqual([]);
      });
});

describe('the session shape', () => {
  it('never raises a budget over its pinned ceiling', () => {
    for (const tier of Object.keys(CEILINGS) as MemoryTierId[]) {
      const shape = SESSION_SHAPES[tier];
      const ceiling = CEILINGS[tier];
      for (const category of MEMORY_CATEGORIES) expect(shape.budgetsMb[category], `${tier} ${category}`).toBeLessThanOrEqual(ceiling.budgetsMb[category]);
      expect(shape.untrackedMb, `${tier} untracked`).toBeLessThanOrEqual(ceiling.untrackedMb);
      expect(shape.longTaskMs, `${tier} long task`).toBeLessThanOrEqual(ceiling.longTaskMs);
      expect(shape.heapMb, `${tier} heap`).toBeLessThanOrEqual(ceiling.heapMb);
    }
  });

  it('gives a handheld no more than a desktop in every category', () => {
    for (const category of MEMORY_CATEGORIES) expect(SESSION_SHAPES.handheld.budgetsMb[category]).toBeLessThanOrEqual(SESSION_SHAPES.desktop.budgetsMb[category]);
  });

  it('spans every share over marks that exist, in order', () => {
    const marks: readonly string[] = [...SESSION_MARKS, 'end'];
    for (const [owner, share] of Object.entries(MEMORY_SHARES)) {
      expect(marks, `${owner} from`).toContain(share.from);
      expect(marks, `${owner} to`).toContain(share.to);
      expect(marks.indexOf(share.from), owner).toBeLessThanOrEqual(marks.indexOf(share.to));
    }
  });
});
