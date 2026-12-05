import { describe, expect, it } from 'vitest';
import { REGION } from '../../data/region';
import { addVehicle, emptyWorld } from '../testkit';
import { buildCellsAround, navLayer, WARM_RING } from './layer';
import { cellWindow, ensureCell, regionAt, stepCell } from './cells';
import { warmRadii } from '../../phys/turn';
import { START_KITS } from '../../data/start';
import { defaultSetup } from '../settings';
import { newWorld } from '../world';
import { TEST_MAP } from '../../test/map';
import { CHASSIS } from '../../data/chassis';

const SPAN = REGION.navigation.cellTiles;

function builtCells(layer: ReturnType<typeof navLayer>): number[] {
  const cells: number[] = [];
  layer.grid.built.forEach((flag, cell) => flag === 1 && cells.push(cell));
  return cells;
}

describe('bounded cell warm', () => {
  it('builds only cells inside the ring, and only for the asked radii', () => {
    const w = newWorld(1337, START_KITS.standard, TEST_MAP, defaultSetup('roaming'));
    const at = w.vehicles.find((v) => v.id === w.player.vehicleId)!.pos;
    const radii = [...new Set(Object.values(CHASSIS).map((c) => c.radius))];
    const [asked, other] = radii;
    const wanted = navLayer(w.terrain, w.obstacles, asked);
    const skipped = navLayer(w.terrain, w.obstacles, other);
    const cx = Math.floor(at.x / SPAN);
    const cy = Math.floor(at.y / SPAN);
    while (buildCellsAround(w.terrain, at, { until: Infinity, budget: Infinity }, 1, [asked]));
    const m = wanted.grid.m;
    const cells = builtCells(wanted);
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((c) => Math.abs((c % m) - cx) <= 1 && Math.abs(Math.floor(c / m) - cy) <= 1)).toBe(true);
    expect(builtCells(skipped)).toHaveLength(0);
  });

  it('warms the player radius and the radii of trucks within the far window only', () => {
    const w = emptyWorld({ x: 100, y: 100 });
    const ids = Object.keys(CHASSIS);
    const player = w.vehicles.find((v) => v.id === w.player.vehicleId)!;
    const widest = ids.map((id) => CHASSIS[id as keyof typeof CHASSIS].radius);
    expect(warmRadii(w)).toEqual([CHASSIS[player.chassisId].radius]);
    const otherId = ids.find((id) => CHASSIS[id as keyof typeof CHASSIS].radius !== CHASSIS[player.chassisId].radius)!;
    const far = addVehicle(w, 'scrapjaw', otherId, [], { x: 100 + REGION.navigation.farWindow + 50, y: 100 });
    expect(warmRadii(w)).toEqual([CHASSIS[player.chassisId].radius]);
    far.pos = { x: 140, y: 100 };
    expect(warmRadii(w)).toHaveLength(2);
    expect(widest.length).toBeGreaterThan(1);
    expect(WARM_RING).toBe(Math.ceil(REGION.navigation.farWindow / SPAN));
  });
});

describe('stepped cell build', () => {
  function layerFor(w: ReturnType<typeof newWorld>, radius: number) {
    return navLayer({ ...w.terrain }, w.obstacles, radius);
  }

  function shape(layer: ReturnType<typeof navLayer>, cells: number[]) {
    const g = layer.grid;
    const keyOf = (r: number) => `${g.regions.block[r]}:${r - g.first[g.regions.block[r]]}`;
    const pieces: number[] = [];
    const links = new Set<string>();
    for (const cell of cells) {
      const w = cellWindow(g, cell);
      for (let y = w.y0; y <= w.y1; y++)
        for (let x = w.x0; x <= w.x1; x++) {
          const r = regionAt(g, y * g.n + x);
          pieces.push(r === 0 ? -1 : g.regions.piece[r]);
          if (r !== 0) for (const o of g.regions.links[r]) links.add(`${keyOf(r)}>${keyOf(o)}`);
        }
    }
    return { pieces, links: [...links].sort() };
  }

  it('builds the same regions, pieces and links when a cell is built in small steps with its neighbor built in between', () => {
    const w = newWorld(1337, START_KITS.standard, TEST_MAP, defaultSetup('roaming'));
    const radius = CHASSIS[w.vehicles[0].chassisId].radius;
    const whole = layerFor(w, radius);
    const stepped = layerFor(w, radius);
    const at = w.vehicles[0].pos;
    const m = whole.grid.m;
    const cell = Math.floor(at.y / SPAN) * m + Math.floor(at.x / SPAN);
    const neighbor = cell + 1;
    ensureCell(whole.cells, cell);
    ensureCell(whole.cells, neighbor);
    expect(stepCell(stepped.cells, cell, -Infinity)).toBe(false);
    expect(stepCell(stepped.cells, cell, -Infinity)).toBe(false);
    expect(regionAt(stepped.grid, Math.floor(at.y) * stepped.grid.n + Math.floor(at.x))).toBe(0);
    ensureCell(stepped.cells, neighbor);
    let steps = 0;
    while (!stepCell(stepped.cells, cell, -Infinity)) steps++;
    expect(steps).toBeGreaterThan(0);
    expect(shape(stepped, [cell, neighbor])).toEqual(shape(whole, [cell, neighbor]));
  });
});
