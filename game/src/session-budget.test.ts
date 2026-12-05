import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LONGEST_MUSIC_TRACK_S, MEMORY_SHARES, NAV_CACHE_BYTES, NAV_GROUND_BYTES_PER_TILE, NAV_REQUEST_BYTES, SESSION_MARKS, SESSION_SHAPES, SHAPE_LADDER, SPOT_SHADOW_MAPS, type MemoryTierId } from './data/perf';
import { MEMORY_CATEGORIES, MemoryLedger, type MemoryCategory } from './memory-ledger';
import { declaredPeakMb, fitOf, FrameGaps, liveAt, longestSong, SessionBudget, shareBytes, unitsOf, type FitRow, type SessionUnits } from './session-budget';
import { expectNoOverruns } from './session-budget-testing';
import { groundSide } from './three/render/terrain';

const UNITS: SessionUnits = { tiles: 100, tileLayers: 300, corners: 121, groundSide: 50, screenPixels: 1000, samplePixels: 4000, shadowTexels: 4096, spotShadowMaps: 6, songSeconds: 200, musicTracks: 2 };

describe('unitsOf', () => {
  it('counts tiles and corners from the map side and the drawn pixels from the reference screen', () => {
    const units = unitsOf(SESSION_SHAPES.handheld, 10, 50, 200);

    expect(units).toMatchObject({ tiles: 100, corners: 121, groundSide: 50, screenPixels: 844 * 390 * 4, samplePixels: 844 * 390 * 16, songSeconds: 200, musicTracks: 2 });
  });

  it('counts the sun shadow texels at the shape cap and the spot shadow maps only where the shape allows them', () => {
    expect(unitsOf(SESSION_SHAPES.desktop, 10, 50, 200)).toMatchObject({ shadowTexels: 4096 * 4096, spotShadowMaps: SPOT_SHADOW_MAPS });
    expect(unitsOf(SESSION_SHAPES.handheld, 10, 50, 200)).toMatchObject({ shadowTexels: 2048 * 2048, spotShadowMaps: SPOT_SHADOW_MAPS });
    expect(unitsOf(SESSION_SHAPES.lean, 10, 50, 200)).toMatchObject({ shadowTexels: 1024 * 1024, spotShadowMaps: 0 });
  });

  it('counts three tile layers with the ground block cache and one without it', () => {
    expect(unitsOf(SESSION_SHAPES.lean, 10, 50, 200).tileLayers).toBe(300);
    expect(unitsOf(SESSION_SHAPES.floor, 10, 50, 200).tileLayers).toBe(100);
  });

  it('draws the reference screen at the shape pixel ratio cap', () => {
    expect(unitsOf(SESSION_SHAPES.lean, 10, 50, 200).screenPixels).toBe(844 * 390);
  });

  it('counts no song seconds in a shape with no combat kit and no music tracks in one with no shelf', () => {
    expect(unitsOf(SESSION_SHAPES.lean, 10, 50, 200)).toMatchObject({ songSeconds: 0, musicTracks: 2 });
    expect(unitsOf(SESSION_SHAPES.floor, 10, 50, 200)).toMatchObject({ songSeconds: 0, musicTracks: 0 });
  });

  it('counts one sample per drawn pixel with no multisampling', () => {
    expect(unitsOf(SESSION_SHAPES.floor, 10, 50, 200)).toMatchObject({ samplePixels: 844 * 390 });
  });

  it('takes a larger drawn screen when it is given', () => {
    expect(unitsOf(SESSION_SHAPES.handheld, 10, 50, 200, 5_000_000)).toMatchObject({ screenPixels: 5_000_000, samplePixels: 20_000_000 });
  });
});

describe('shareBytes', () => {
  it('multiplies each owner share by its unit count', () => {
    expect(shareBytes('ground.looks', UNITS)).toBe(200);
    expect(shareBytes('ground.roadField.copy', UNITS)).toBe(121 * 16);
    expect(shareBytes('ground.bake.unsaved', UNITS)).toBe(50 * 50 * 4);
    expect(shareBytes('gpu.canvas', UNITS)).toBe(36_000);
  });

  it('sums every term of a share that grows with more than one unit', () => {
    const share = MEMORY_SHARES['gpu.textures'];
    const terms = [share, ...(share.also ?? [])];
    const perUnit: Record<string, number> = { fixed: 1, screenPixel: 1000, shadowTexel: 4096, spotShadowMap: 6 };

    expect(terms.map((term) => term.per).sort()).toEqual(['fixed', 'screenPixel', 'shadowTexel', 'spotShadowMap']);
    expect(shareBytes('gpu.textures', UNITS)).toBe(Math.ceil(terms.reduce((sum, term) => sum + term.bytes * perUnit[term.per], 0)));
  });

  it('gives the route cache its ground per tile plus its budget and one request', () => {
    expect(shareBytes('worker.nav', UNITS)).toBe(100 * NAV_GROUND_BYTES_PER_TILE + NAV_CACHE_BYTES + NAV_REQUEST_BYTES);
  });

  it('counts the tile texture by its layers', () => {
    expect(shareBytes('ground.tiles', UNITS)).toBe(300 * 4);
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

const OPUS_RATE = 48000;
const MUSIC_DIR = 'public/sfx';

function oggSeconds(bytes: Buffer): number {
  const lastPage = bytes.lastIndexOf('OggS');
  return Number(bytes.readBigInt64LE(lastPage + 6)) / OPUS_RATE;
}

describe('the menu music share', () => {
  it('covers the longest menu music track', () => {
    const tracks = readdirSync(MUSIC_DIR).filter((file) => file.startsWith('music-') && file.endsWith('.ogg'));
    const longest = Math.max(...tracks.map((file) => oggSeconds(readFileSync(`${MUSIC_DIR}/${file}`))));

    expect(tracks.length).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(LONGEST_MUSIC_TRACK_S);
    expect(longest).toBeGreaterThan(LONGEST_MUSIC_TRACK_S - 5);
  });
});

const MAP_SIDES = [1872, 800];

const HANDHELD_CEILING = { budgetsMb: { gpu: 600, arrays: 250, sound: 300, worker: 250 }, untrackedMb: 64, longTaskMs: 4500, heapMb: 1188 };

const CEILINGS: Record<MemoryTierId, { budgetsMb: Record<MemoryCategory, number>; untrackedMb: number; longTaskMs: number; heapMb: number }> = {
  desktop: { budgetsMb: { gpu: 600, arrays: 300, sound: 300, worker: 250 }, untrackedMb: 64, longTaskMs: 4500, heapMb: 1188 },
  handheld: HANDHELD_CEILING,
  lean: HANDHELD_CEILING,
  floor: HANDHELD_CEILING,
};

const REGION_SIDE = 1872;
const LADDER_STEP = 0.85;

function peakOf(tier: MemoryTierId): number {
  const shape = SESSION_SHAPES[tier];
  return declaredPeakMb(fitOf(shape, unitsOf(shape, REGION_SIDE, groundSide(REGION_SIDE, tier), longestSong())));
}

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

  it('gives each shape on the ladder no more than the shape above in every category', () => {
    for (let step = 1; step < SHAPE_LADDER.length; step++)
      for (const category of MEMORY_CATEGORIES) expect(SESSION_SHAPES[SHAPE_LADDER[step]].budgetsMb[category], `${SHAPE_LADDER[step]} ${category}`).toBeLessThanOrEqual(SESSION_SHAPES[SHAPE_LADDER[step - 1]].budgetsMb[category]);
  });

  it('puts every shape on the ladder, from desktop down to floor', () => {
    expect([...SHAPE_LADDER].sort()).toEqual(Object.keys(SESSION_SHAPES).sort());
    expect(SHAPE_LADDER[0]).toBe('desktop');
    expect(SHAPE_LADDER.at(-1)).toBe('floor');
  });

  it('declares handheld no more than desktop on the region map', () => {
    expect(peakOf('handheld')).toBeLessThanOrEqual(peakOf('desktop'));
  });

  it('declares each shape below handheld at least 15% under the shape above on the region map', () => {
    const steps = SHAPE_LADDER.slice(2).map((tier, index) => ({ tier, above: SHAPE_LADDER[index + 1] }));

    const short = steps.filter(({ tier, above }) => peakOf(tier) > LADDER_STEP * peakOf(above)).map(({ tier, above }) => `${tier} ${peakOf(tier).toFixed(1)} MB against ${above} ${peakOf(above).toFixed(1)} MB`);

    expect(short).toEqual([]);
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

const MIB = 1024 * 1024;

function openedBudget(ledger: MemoryLedger, units: SessionUnits = UNITS): SessionBudget {
  const budget = new SessionBudget();
  budget.mark('loading physics and models');
  budget.open(SESSION_SHAPES.handheld, units, ledger);
  return budget;
}

describe('SessionBudget', () => {
  it('admits a hold within its share and span', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);

    ledger.hold('gpu.canvas', 'gpu', {}, 36_000);

    expectNoOverruns(budget);
  });

  it('names a hold with no declared share', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);

    ledger.hold('ground.mystery', 'arrays', {}, 2 * MIB);

    expect(budget.overruns()).toEqual([{ kind: 'undeclared', owner: 'ground.mystery', mb: 2, mark: 'loading physics and models' }]);
  });

  it('names a hold over its share with the share it broke', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger, { ...UNITS, samplePixels: 4 * MIB });

    ledger.hold('gpu.canvas', 'gpu', {}, 40 * MIB);

    expect(budget.overruns()).toEqual([{ kind: 'over', owner: 'gpu.canvas', mb: 40, shareMb: 36, mark: 'loading physics and models' }]);
  });

  it('names a hold made before its span starts', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);

    ledger.hold('worker.nav', 'worker', {}, 100);

    expect(budget.overruns()).toEqual([{ kind: 'outside', owner: 'worker.nav', mb: 100 / MIB, mark: 'loading physics and models' }]);
  });

  it('names a copy still held after its span ends', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);
    budget.mark('painting the road mask');
    ledger.hold('ground.roadMask.copy', 'arrays', {}, 100);

    budget.mark('compiling the shaders');

    expect(budget.overruns()).toEqual([{ kind: 'outside', owner: 'ground.roadMask.copy', mb: 100 / MIB, mark: 'compiling the shaders' }]);
  });

  it('checks the holds made before it opened', () => {
    const ledger = new MemoryLedger();
    ledger.hold('ground.mystery', 'arrays', {}, MIB);

    const budget = openedBudget(ledger);

    expect(budget.overruns().map((overrun) => overrun.kind)).toEqual(['undeclared']);
  });

  it('names a boot step that comes out of order', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);
    budget.mark('building the crest');

    budget.mark('building the renderer');

    expect(budget.overruns()).toEqual([{ kind: 'order', owner: 'building the renderer', mb: 0, mark: 'building the crest' }]);
  });

  it('names an unknown boot step before the game runs and lets steps after it pass', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);

    budget.mark('polishing the chrome');
    budget.mark('running');
    budget.mark('starting the turn worker');

    expect(budget.overruns()).toEqual([{ kind: 'order', owner: 'polishing the chrome', mb: 0, mark: 'loading physics and models' }]);
  });

  it('reads every upload step as the one uploading mark', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);
    budget.mark('painting the minimap');

    budget.mark('uploading roadMask');
    budget.mark('uploading groundTiles');

    expect(budget.overruns()).toEqual([]);
  });

  it('keeps one overrun per owner and kind, at its largest', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);
    const block = {};

    ledger.hold('ground.mystery', 'arrays', block, MIB);
    ledger.resize(block, 3 * MIB);

    expect(budget.overruns()).toEqual([{ kind: 'undeclared', owner: 'ground.mystery', mb: 3, mark: 'loading physics and models' }]);
  });

  it('admits the worker owners the sim worker reports', () => {
    const ledger = new MemoryLedger();
    const budget = openedBudget(ledger);
    budget.mark('running');

    ledger.setWorker({ bytes: 2 * MIB + 4000, owners: [{ owner: 'worker.nav', bytes: 4000 }, { owner: 'worker.stray', bytes: 2 * MIB }] });

    expect(budget.overruns()).toEqual([{ kind: 'undeclared', owner: 'worker.stray', mb: 2, mark: 'running' }]);
  });

  it('never throws on what it cannot place', () => {
    const ledger = new MemoryLedger();
    const budget = new SessionBudget();

    expect(() => {
      budget.mark('');
      ledger.hold('toString', 'arrays', {}, 1);
      budget.open(SESSION_SHAPES.desktop, UNITS, ledger);
      budget.mark('constructor');
    }).not.toThrow();
  });
});

describe('FrameGaps', () => {
  it('keeps the longest gap between two frames with the step it began in', () => {
    const gaps = new FrameGaps();
    gaps.frame(0, true, 'loading the map');
    gaps.frame(16, true, 'loading the map');
    gaps.frame(6_016, true, 'building the road field');
    gaps.frame(6_032, true, 'building the road field');

    expect(gaps.longest()).toEqual({ ms: 6_000, step: 'loading the map' });
  });

  it('gives nothing before two frames have run', () => {
    const gaps = new FrameGaps();
    gaps.frame(0, true, 'loading the map');

    expect(gaps.longest()).toBeNull();
  });

  it('skips the time the page was hidden', () => {
    const gaps = new FrameGaps();
    gaps.frame(0, true, 'loading the map');
    gaps.hide();
    gaps.frame(30_000, true, 'baking the ground');
    gaps.frame(30_016, false, 'baking the ground');
    gaps.frame(50_000, true, 'baking the ground');
    gaps.frame(50_100, true, 'baking the ground');

    expect(gaps.longest()).toEqual({ ms: 100, step: 'baking the ground' });
  });

  it('names the slowest piece that ran inside the gap', () => {
    const gaps = new FrameGaps();
    gaps.frame(0, true, 'building the road field');
    gaps.piece('building the road field', 900);
    gaps.piece('building the ground tiles', 4_800);
    gaps.frame(5_800, true, 'building the ground tiles');

    expect(gaps.longest()).toEqual({ ms: 5_800, step: 'building the road field', piece: 'building the ground tiles' });
  });

  it('keeps the longest gap of each step, longest first', () => {
    const gaps = new FrameGaps();
    gaps.frame(0, true, 'a');
    gaps.frame(100, true, 'b');
    gaps.frame(400, true, 'b');
    gaps.frame(600, true, 'c');

    expect(gaps.steps()).toEqual([{ ms: 300, step: 'b' }, { ms: 100, step: 'a' }]);
  });
});
