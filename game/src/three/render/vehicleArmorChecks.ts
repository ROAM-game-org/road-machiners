import * as THREE from 'three';
import { expect } from 'vitest';
import { isShield, PARTS } from '../../data/parts';
import { TRUCK_LOOK } from '../../render/partLooks';
import { baseModel, itemLookId, partModel } from '../../render/partLooks';
import { cellRect, cellSteps, CLIP_TOLERANCE, restOn, unitBody } from '../../sim/body';
import { baseGrid, isMounted, itemCells, placementError, plateSide } from '../../sim/grid';
import type { GridItem } from '../../sim/types';
import { GLASS, loadModels, model, type ModelName } from './models';
import { armorMatrix, armorPlacement, drawnArmorPlacement, poseArmor, type Placement } from './armorCut';
import { armorSkinX } from './armorLook';
import { placedBounds, skinBox } from './armorFit';
import { FACE_COLUMN, lowestFace } from './gunStand';
import { footprint, wouldFloat } from './vehicle';

const FILES = import.meta.glob<string>('/public/models/*.glb', { query: '?inline', import: 'default', eager: true });
await loadModels(async (name) => {
  const url = FILES[`/public/models/${name}.glb`];
  if (!url) throw new Error(`Missing model file for ${name}`);
  return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0)).buffer;
});

const ARMOR = Object.values(PARTS).filter(isShield);
const EPS = 1e-6;
const LOOSE_PARTS = ['panniers', 'rack', 'haulingRack'];
const PROBE = 0.1;
const ARMOR_AIR = FACE_COLUMN;
const RAM_FOOT_REACH = 0.25;
const FAR = 20;

type PartItem = Extract<GridItem, { kind: 'part' }>;
type Half = { x: number; z: number };

function memo<K, V>(cache: Map<K, V>, key: K, make: () => V): V {
  const known = cache.get(key);
  if (known !== undefined) return known;
  const made = make();
  cache.set(key, made);
  return made;
}

const sharedModels = new Map<string, THREE.Object3D>();
const rawBoxes = new Map<string, THREE.Box3>();
const mountedCache = new Map<string, PartItem[]>();
const placedBoxes = new Map<string, THREE.Box3>();
const placements = new Map<string, Placement>();
const probeReach = new Map<string, number | null>();
const probeGlass = new Map<string, boolean>();

function shared(name: ModelName): THREE.Object3D {
  return memo(sharedModels, name, () => {
    const made = model(name);
    made.updateMatrixWorld(true);
    return made;
  });
}

function rawBox(name: ModelName): THREE.Box3 {
  return memo(rawBoxes, name, () => new THREE.Box3().setFromObject(shared(name)));
}

function range(count: number): number[] {
  return Array.from({ length: count }, (_, at) => at);
}

function armorAt(defId: string, rot: 0 | 1, x: number, y: number): PartItem {
  return { id: 'g', kind: 'part', x, y, rot, part: { id: 'p', defId, hp: 1, wear: 0 } } as unknown as PartItem;
}

function mountedArmor(chassisId: string): PartItem[] {
  return memo(mountedCache, chassisId, () => {
    const { w, h } = baseGrid(chassisId);
    const cells = range(h).flatMap((y) => range(w).map((x) => ({ x, y })));
    const all = ARMOR.flatMap((def) => ([0, 1] as const).flatMap((rot) => cells.map(({ x, y }) => armorAt(def.id, rot, x, y))));
    return all.filter((item) => isMounted(chassisId, item));
  });
}

function placementOf(chassisId: string, item: PartItem): Placement {
  const key = `${chassisId}|${item.part.defId}|${item.x}|${item.y}|${item.rot}`;
  return memo(placements, key, () => {
    const base = shared(baseModel(chassisId, cellRect(chassisId, itemCells(item)).unit));
    return armorPlacement({ chassisId, items: [] }, item, rawBox(partModel(item.part.defId)), base);
  });
}

function placedBox(chassisId: string, item: PartItem): THREE.Box3 {
  const key = `${chassisId}|${item.part.defId}|${item.x}|${item.y}|${item.rot}`;
  return memo(placedBoxes, key, () => placedBounds(placementOf(chassisId, item), skinBox(rawBox(partModel(item.part.defId)), armorSkinX(item.part.defId))));
}

function innerFace(box: THREE.Box3, side: string): number {
  return { F: box.min.x, B: -box.max.x, R: box.min.z, L: -box.max.z }[side] as number;
}

function isAcross(side: string): boolean {
  return side === 'F' || side === 'B';
}

function bodyHalf(half: Half, side: string): number {
  return isAcross(side) ? half.x : half.z;
}

function thicknessOf(id: string, item: PartItem): number {
  const raw = rawBox(partModel(item.part.defId));
  return (raw.max.x - raw.min.x) * placementOf(id, item).scale.x;
}

type Probe = { baseName: ModelName; base: THREE.Object3D; side: string; across: boolean; outward: number; raycaster: THREE.Raycaster };

function probeOf(baseName: ModelName, side: string): Probe {
  const across = isAcross(side);
  const outward = side === 'F' || side === 'R' ? 1 : -1;
  const raycaster = new THREE.Raycaster();
  raycaster.ray.direction.set(across ? -outward : 0, 0, across ? 0 : -outward);
  return { baseName, base: shared(baseName), side, across, outward, raycaster };
}

function castAt(probe: Probe, u: number, y: number): { reach: number | null; glass: boolean } {
  const { across, outward, raycaster } = probe;
  raycaster.ray.origin.set(across ? outward * FAR : u, y, across ? u : outward * FAR);
  const hit = raycaster.intersectObject(probe.base, true)[0];
  if (!hit) return { reach: null, glass: false };
  const material = (hit.object as THREE.Mesh).material as THREE.Material;
  return { reach: outward * (across ? hit.point.x : hit.point.z), glass: material.name === GLASS };
}

function reachAt(probe: Probe, u: number, y: number): number | null {
  const key = `${probe.baseName}|${probe.side}|${u}|${y}`;
  return memo(probeReach, key, () => {
    const cast = castAt(probe, u, y);
    probeGlass.set(key, cast.glass);
    return cast.reach;
  });
}

function glassAt(probe: Probe, u: number, y: number): boolean {
  reachAt(probe, u, y);
  return probeGlass.get(`${probe.baseName}|${probe.side}|${u}|${y}`) as boolean;
}

function steps(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let u = lo + PROBE / 2; u < hi; u += PROBE) out.push(u);
  return out;
}

function outermostFace(chassisId: string, item: PartItem, box: THREE.Box3, side: string, height: [number, number] = [-Infinity, Infinity]): number {
  const probe = probeOf(baseModel(chassisId, cellRect(chassisId, itemCells(item)).unit), side);
  const [lo, hi] = probe.across ? [box.min.z, box.max.z] : [box.min.x, box.max.x];
  const whole = rawBox(probe.baseName);
  const floor = -unitBody(chassisId, cellRect(chassisId, itemCells(item)).unit).half.y + TRUCK_LOOK.armorRise;
  const heights = steps(whole.min.y, whole.max.y).filter((y) => y >= floor && y >= height[0] && y <= height[1]);
  let best = -Infinity;
  for (const u of steps(lo, hi)) {
    for (const y of heights) best = Math.max(best, reachAt(probe, u, y) ?? -Infinity);
  }
  return best;
}

function glassLine(chassisId: string, item: PartItem, box: THREE.Box3, side: string): number {
  const probe = probeOf(baseModel(chassisId, cellRect(chassisId, itemCells(item)).unit), side);
  const [lo, hi] = probe.across ? [box.min.z, box.max.z] : [box.min.x, box.max.x];
  const face = outermostFace(chassisId, item, box, side);
  const row = cellSteps(chassisId).row;
  for (const y of steps(rawBox(probe.baseName).min.y, rawBox(probe.baseName).max.y)) {
    if (steps(lo, hi).some((u) => glassAt(probe, u, y) && face - (reachAt(probe, u, y) as number) > row)) return y - PROBE / 2;
  }
  return Infinity;
}

function overhangOf(box: THREE.Box3, half: Half): number {
  return Math.max(0, box.max.x - half.x, -half.x - box.min.x, box.max.z - half.z, -half.z - box.min.z);
}

function armorProblems(id: string, item: PartItem): string[] {
  const side = plateSide(id, item);
  const box = placedBox(id, item);
  const label = `${item.part.defId} rot ${item.rot} at ${item.x},${item.y} side ${side}`;
  const inner = innerFace(box, side);
  const snug = bodyHalf(unitBody(id, cellRect(id, itemCells(item)).unit).half, side) - TRUCK_LOOK.armorInset;
  const depth = thicknessOf(id, item);
  const edge = innerEdgeOf(placementOf(id, item), item, side);
  const foot = Math.max(...edge.map((p) => p.out));
  const rows = rowGaps(id, item, box, side, edge);
  const gaps = rows.map((row) => row.gap);
  const measures: { over: number; limit: number; text: string }[] = [
    { over: inner - snug, limit: EPS, text: `inner face ${inner.toFixed(3)} past ${snug.toFixed(3)}` },
    { over: Math.min(...gaps), limit: CLIP_TOLERANCE, text: 'of air between armor and body at its closest row' },
    { over: -Math.min(0, ...rows.filter((row) => row.inside).map((row) => row.gap)), limit: CLIP_TOLERANCE, text: 'into the body' },
    { over: isRamItem(item) ? 0 : meanOf(gaps.filter((gap) => gap < cellSteps(id).row)), limit: ARMOR_AIR, text: 'of air between armor and body on average' },
    { over: outermostFace(id, item, box, side, [box.min.y, box.max.y]) - foot, limit: cellSteps(id).row + EPS, text: 'behind the outermost body face at its height' },
    { over: glassGapOf(id, item, box, side), limit: EPS, text: 'above the glass line' },
    { over: TRUCK_LOOK.armorDepth - depth, limit: EPS, text: `short of the ${TRUCK_LOOK.armorDepth} depth` },
  ];
  return measures.filter((m) => m.over > m.limit).map((m) => `${label}: ${m.text.startsWith('inner') ? m.text : `${m.over.toFixed(3)} m ${m.text}`}`);
}

function meanOf(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}

type EdgePoint = { y: number; out: number };

function innerEdgeOf(at: Placement, item: PartItem, side: string): EdgePoint[] {
  const raw = rawBox(partModel(item.part.defId));
  const matrix = armorMatrix(at);
  const outward = side === 'F' || side === 'R' ? 1 : -1;
  const middle = (raw.min.z + raw.max.z) / 2;
  return [raw.min.y, raw.max.y].map((y) => {
    const p = new THREE.Vector3(armorSkinX(item.part.defId), y, middle).applyMatrix4(matrix);
    return { y: p.y, out: outward * (isAcross(side) ? p.x : p.z) };
  }).sort((a, b) => a.y - b.y);
}

function rowGaps(id: string, item: PartItem, box: THREE.Box3, side: string, [foot, head]: EdgePoint[]): { gap: number; inside: boolean }[] {
  const probe = probeOf(baseModel(id, cellRect(id, itemCells(item)).unit), side);
  const [lo, hi] = probe.across ? [box.min.z, box.max.z] : [box.min.x, box.max.x];
  const innerAt = (y: number): number => foot.out + ((y - foot.y) / (head.y - foot.y)) * (head.out - foot.out);
  const heights = steps(rawBox(probe.baseName).min.y, rawBox(probe.baseName).max.y).filter((y) => y >= foot.y && y <= head.y);
  return heights.flatMap((y) => {
    const reaches = steps(lo, hi).map((u) => reachAt(probe, u, y)).filter((r): r is number => r !== null);
    const inside = y >= foot.y + CLIP_TOLERANCE && y <= head.y - CLIP_TOLERANCE;
    return reaches.length ? [{ gap: innerAt(y) - Math.max(...reaches), inside }] : [];
  });
}

function glassGapOf(id: string, item: PartItem, box: THREE.Box3, side: string): number {
  return isAcross(side) ? box.max.y - cellSteps(id).row - glassLine(id, item, box, side) : 0;
}

export function armorSitsOnBody(id: string): void {
  const items = mountedArmor(id);
  expect(items.length).toBeGreaterThan(0);
  expect(items.flatMap((item) => armorProblems(id, item))).toEqual([]);
}

function isRamItem(item: PartItem): boolean {
  return (PARTS[item.part.defId] as { look?: string }).look === 'ram';
}

function rams(id: string): PartItem[] {
  return mountedArmor(id).filter(isRamItem);
}

export function ramsAreBacked(id: string): void {
  const problems: string[] = [];
  for (const item of rams(id)) {
    const side = plateSide(id, item);
    const box = placedBox(id, item);
    const probe = probeOf(baseModel(id, cellRect(id, itemCells(item)).unit), side);
    const [lo, hi] = probe.across ? [box.min.z, box.max.z] : [box.min.x, box.max.x];
    const inner = innerFace(box, side);
    const backed = steps(box.min.y, box.max.y).map((y) => {
      const reaches = steps(lo, hi).map((u) => reachAt(probe, u, y)).filter((r): r is number => r !== null);
      return reaches.length > 0 && inner - Math.max(...reaches) <= FACE_COLUMN + EPS;
    });
    if (!backed[0] && !backed[1]) {
      problems.push(`${item.part.defId} at ${item.x},${item.y} side ${side}: rows from the foot ${backed.map((b) => (b ? 'body' : 'air')).join(' ')}`);
    }
  }
  expect(problems).toEqual([]);
}

function armorBoxes(id: string) {
  return mountedArmor(id).map((item) => {
    const box = placedBox(id, item);
    const unit = cellRect(id, itemCells(item)).unit;
    const side = plateSide(id, item);
    const sunk = bodyHalf(unitBody(id, unit).half, side) - TRUCK_LOOK.armorInset - innerFace(box, side);
    return { box, unit, sunk, cells: new Set(itemCells(item).map((c) => `${c.x},${c.y}`)) };
  });
}

function looseLooks(id: string): GridItem[] {
  const grid = baseGrid(id);
  const looks: GridItem[] = [];
  for (const y of range(grid.chassisH)) {
    for (const x of range(grid.w)) {
      for (const rot of [0, 1] as const) {
        for (const defId of LOOSE_PARTS) looks.push({ id: 'g', kind: 'part', x, y, rot, part: { id: 'p', defId, hp: 1, wear: 0 } } as unknown as GridItem);
        looks.push({ id: 'g', kind: 'good', x, y, rot, good: 'scrap' } as GridItem);
      }
    }
  }
  return looks;
}

function drawnBox(id: string, item: GridItem): THREE.Box3 {
  const at = footprint({ chassisId: id }, item, restOn(id, cellRect(id, itemCells(item))).y);
  return rawBox(partModel(itemLookId(item))).clone().applyMatrix4(new THREE.Matrix4().compose(at.pos, new THREE.Quaternion().setFromEuler(new THREE.Euler(0, at.yaw, 0)), at.scale));
}

type ArmorBox = ReturnType<typeof armorBoxes>[number];

function worstReach(id: string, item: GridItem, armor: ArmorBox[]): number {
  const drawn = drawnBox(id, item);
  const mine = itemCells(item).map((c) => `${c.x},${c.y}`);
  const unit = cellRect(id, itemCells(item)).unit;
  const half = unitBody(id, unit).half;
  let worst = 0;
  for (const a of armor.filter((o) => o.unit === unit && !mine.some((k) => o.cells.has(k)))) {
    const reach = Math.min(drawn.max.x - a.box.min.x, a.box.max.x - drawn.min.x, drawn.max.z - a.box.min.z, a.box.max.z - drawn.min.z, drawn.max.y - a.box.min.y, a.box.max.y - drawn.min.y);
    worst = Math.max(worst, reach - overhangOf(drawn, half) - a.sunk);
  }
  return worst;
}

export function looseItemsStayOutOfArmor(id: string): void {
  const grid = baseGrid(id);
  const armor = armorBoxes(id);
  const placed = looseLooks(id).filter((item) => !placementError(grid, [], item, null) && !wouldFloat({ chassisId: id }, item));
  const worst = placed.reduce((most, item) => Math.max(most, worstReach(id, item, armor)), 0);
  expect(placed.length).toBeGreaterThan(0);
  expect(worst).toBeLessThanOrEqual(TRUCK_LOOK.armorInset + EPS);
}

export function armorModelsAreThin(): void {
  for (const def of ARMOR) {
    const box = rawBox(partModel(def.id));
    expect(box.max.x - box.min.x, def.id).toBeLessThan(box.max.z - box.min.z);
  }
}

export function lowNosesCarryRamsLow(id: string): void {
  for (const item of rams(id)) {
    const side = plateSide(id, item);
    const box = placedBox(id, item);
    const base = shared(baseModel(id, cellRect(id, itemCells(item)).unit));
    const across = isAcross(side);
    const outward = side === 'F' || side === 'R' ? 1 : -1;
    const lateral: [number, number] = across ? [box.min.z, box.max.z] : [box.min.x, box.max.x];
    const low = lowestFace(base, across ? 'x' : 'z', outward, lateral);
    expect(low, item.part.defId).not.toBeNull();
    expect(box.min.y - (low as number), `${item.part.defId} at ${item.x},${item.y}`).toBeLessThanOrEqual(RAM_FOOT_REACH);
  }
}

function isAccessory(item: PartItem): boolean {
  return PARTS[item.part.defId].kind === 'accessory';
}

function plateSamples(): string[] {
  return memo(sampleCache, 'samples', () => {
    const plates = ARMOR.filter((def) => def.kind === 'armor');
    const depthOf = (id: string): number => rawBox(partModel(id)).max.x - rawBox(partModel(id)).min.x;
    const looks = [...new Set(plates.map((def) => def.look))];
    return looks.map((look) => plates.filter((def) => def.look === look).reduce((a, b) => (depthOf(b.id) > depthOf(a.id) ? b : a)).id);
  });
}

const sampleCache = new Map<string, string[]>();

function sharesFirstCell(a: PartItem, b: PartItem): boolean {
  const [cell] = itemCells(a);
  return itemCells(b).some((c) => c.x === cell.x && c.y === cell.y);
}

function drawnPair(id: string, accessory: PartItem, plate: PartItem, items: PartItem[]): { inner: EdgePoint[]; box: THREE.Box3; plateObject: THREE.Object3D } {
  const unit = cellRect(id, itemCells(accessory)).unit;
  const base = shared(baseModel(id, unit));
  const world = { chassisId: id, items };
  const at = drawnArmorPlacement(world, accessory, rawBox(partModel(accessory.part.defId)), base);
  const plateObject = shared(partModel(plate.part.defId)).clone(true);
  poseArmor(plateObject, armorPlacement(world, plate, rawBox(partModel(plate.part.defId)), base));
  plateObject.updateMatrixWorld(true);
  return { inner: innerEdgeOf(at, accessory, plateSide(id, accessory)), box: placedBoxOf(accessory, at), plateObject };
}

function placedBoxOf(item: PartItem, at: Placement): THREE.Box3 {
  return rawBox(partModel(item.part.defId)).clone().applyMatrix4(armorMatrix(at));
}

function plateReach(plateObject: THREE.Object3D, side: string, u: number, y: number): number | null {
  const across = isAcross(side);
  const outward = side === 'F' || side === 'R' ? 1 : -1;
  const raycaster = new THREE.Raycaster();
  raycaster.ray.direction.set(across ? -outward : 0, 0, across ? 0 : -outward);
  raycaster.ray.origin.set(across ? outward * FAR : u, y, across ? u : outward * FAR);
  const hit = raycaster.intersectObject(plateObject, true)[0];
  return hit ? outward * (across ? hit.point.x : hit.point.z) : null;
}

function clearanceProblems(id: string, accessory: PartItem, plate: PartItem, items: PartItem[] = [accessory, plate]): string[] {
  const side = plateSide(id, accessory);
  const label = `${accessory.part.defId} at ${accessory.x},${accessory.y} over ${plate.part.defId} rot ${plate.rot} side ${side} on ${id}`;
  const { inner: [foot, head], box, plateObject } = drawnPair(id, accessory, plate, items);
  const [lo, hi] = isAcross(side) ? [box.min.z, box.max.z] : [box.min.x, box.max.x];
  const innerAt = (y: number): number => foot.out + ((y - foot.y) / (head.y - foot.y)) * (head.out - foot.out);
  const bodyRows = rowGaps(id, accessory, box, side, [foot, head]);
  const rowsOf = steps(box.min.y, box.max.y).filter((y) => y >= foot.y && y <= head.y);
  const plateRows = rowsOf.flatMap((y) => {
    const reaches = steps(lo, hi).map((u) => plateReach(plateObject, side, u, y)).filter((r): r is number => r !== null);
    return reaches.length ? [innerAt(y) - Math.max(...reaches)] : [];
  });
  const worstInside = -Math.min(0, ...plateRows);
  const closest = Math.min(...plateRows, ...bodyRows.map((row) => row.gap));
  const problems: string[] = [];
  if (worstInside > CLIP_TOLERANCE) problems.push(`${label}: ${worstInside.toFixed(3)} m of the plate inside the accessory`);
  if (closest > CLIP_TOLERANCE) problems.push(`${label}: ${closest.toFixed(3)} m of air between the accessory and what stands behind it`);
  return problems;
}

export const ACCESSORY_HALVES = [0, 1] as const;

export function accessoriesClearPlates(id: string, half: number): void {
  const items = mountedArmor(id);
  const samples = plateSamples();
  const allAccessories = items.filter(isAccessory);
  expect(allAccessories.length).toBeGreaterThan(0);
  const accessories = allAccessories.filter((_, at) => at % ACCESSORY_HALVES.length === half);
  const problems = accessories.flatMap((accessory) =>
    items.filter((plate) => !isAccessory(plate) && samples.includes(plate.part.defId) && plateSide(id, plate) === plateSide(id, accessory) && sharesFirstCell(accessory, plate)).flatMap((plate) => clearanceProblems(id, accessory, plate)),
  );
  expect(problems).toEqual([]);
}

export function reportedLoadoutClearsPlates(): void {
  const ram = armorAt('plowRam', 0, 1, 0);
  const plates = [armorAt('scrapPanels', 1, 2, 0), armorAt('cageSection', 0, 4, 0)];
  expect(mountedArmor('scout')).toEqual(expect.arrayContaining([ram, ...plates]));
  const byPlate = plates.map((plate) => clearanceProblems('scout', ram, plate, [ram, ...plates]));
  const touchesOne = byPlate.some((problems) => !problems.some((p) => p.includes('of air')));
  expect(byPlate.flat().filter((p) => !touchesOne || !p.includes('of air'))).toEqual([]);
}
