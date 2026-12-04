
import { chassisDef, HOLD_BASE_CELLS } from '../data/chassis';
import { bedCells, cargoCellFactor } from './chassis-features';
import { isShield, partDef, type CoreDef, type PartKind } from '../data/parts';
import { barrelField, type BarrelField } from './barrels';
import { loadoutFact, loadoutSlot, type Loadout } from './loadout-memo';
import type { GridItem, PartInstance, PlacementRefusal, Rot, Vehicle } from './types';

export type SideLetter = 'F' | 'B' | 'L' | 'R';
export type Cell = 'D' | 'E' | SideLetter | 'X' | '.';
export type Grid = { chassisId: string; w: number; h: number; chassisH: number; hold: string; cells: (Cell | null)[][] };
export type Spot = { x: number; y: number; rot: Rot };

export const MOUNT_CELLS: Record<PartKind, Cell[]> = {
  weapon: ['D'],
  engine: ['E'],
  armor: ['F', 'B', 'L', 'R'],
  accessory: ['F', 'B', 'L', 'R'],
  cargo: ['D'],
  core: ['X'],
  scanner: ['D'],
  store: ['D'],
  utility: ['D'],
  spare: [],
  relic: [],
};
const SIDES: readonly Cell[] = ['F', 'B', 'L', 'R'];

export type Layer = 'base' | 'accessory' | 'below';

export function mountCellsOf(defId: string): Cell[] {
  const def = partDef(defId);
  return def.kind === 'accessory' ? def.mounts : MOUNT_CELLS[def.kind];
}

function isAccessoryItem(item: GridItem): item is Extract<GridItem, { kind: 'part' }> {
  return item.kind === 'part' && partDef(item.part.defId).kind === 'accessory';
}

export function layerOf(g: Grid, item: GridItem): Layer {
  if (isAccessoryItem(item) && onOwnMounts(g, item)) return 'accessory';
  return belowDeck(g.chassisId, item) ? 'below' : 'base';
}

export function belowDeck(chassisId: string, item: GridItem): boolean {
  if (item.kind !== 'part') return false;
  const def = partDef(item.part.defId);
  if (def.kind === 'engine') return inHiddenBay(chassisId, itemCells(item));
  return def.kind === 'core' && hidesBelow(chassisId, def) && onCoreSpot(chassisId, item);
}

function hidesBelow(chassisId: string, def: CoreDef): boolean {
  if (def.role === 'cab') return false;
  return def.role === 'wheel' || !chassisDef(chassisId).showsCores;
}

function onCoreSpot(chassisId: string, item: GridItem & { kind: 'part' }): boolean {
  return chassisDef(chassisId).core.some((c) => c.defId === item.part.defId && c.x === item.x && c.y === item.y && (c.rot ?? 0) === item.rot);
}

function inHiddenBay(chassisId: string, cells: readonly { x: number; y: number }[]): boolean {
  const bay = chassisDef(chassisId).hiddenBay;
  return bay !== undefined && cells.every((c) => c.x >= bay.x && c.x < bay.x + bay.w && c.y >= bay.y && c.y < bay.y + bay.h);
}

export function inEngineBay(chassisId: string, x: number, y: number): boolean {
  return inHiddenBay(chassisId, [{ x, y }]);
}

export function deepestFirst<T extends GridItem>(chassisId: string, items: readonly T[]): T[] {
  return [...items].sort((a, b) => Number(belowDeck(chassisId, b)) - Number(belowDeck(chassisId, a)));
}

function mountLayer(g: Grid, item: GridItem): Layer {
  const kind = item.kind === 'part' ? partDef(item.part.defId).kind : null;
  if (kind === 'accessory') return 'accessory';
  return kind === 'engine' && chassisDef(g.chassisId).hiddenBay ? 'below' : 'base';
}

export function engineCells(chassisId: string): { x: number; y: number }[] {
  const chassis = chassisDef(chassisId);
  const bay = chassis.hiddenBay;
  if (!bay) return chassis.layout.flatMap((row, y) => [...row].flatMap((ch, x) => (ch === 'E' ? [{ x, y }] : [])));
  return Array.from({ length: bay.w * bay.h }, (_, at) => ({ x: bay.x + (at % bay.w), y: bay.y + Math.floor(at / bay.w) }));
}

function onOwnMounts(g: Grid, item: Extract<GridItem, { kind: 'part' }>): boolean {
  const cells = itemCells(item);
  const first = letterAt(g, cells[0].x, cells[0].y);
  return first !== null && mountCellsOf(item.part.defId).includes(first) && cells.every((c) => letterAt(g, c.x, c.y) === first);
}
const CELL_CHARS: readonly string[] = ['D', 'E', 'F', 'B', 'L', 'R', 'X', '.'];

const baseGridCache = new Map<string, Grid>();

export function baseGrid(chassisId: string): Grid {
  const cached = baseGridCache.get(chassisId);
  if (cached) return cached;
  const rows = chassisDef(chassisId).layout;
  const w = Math.max(...rows.map((r) => r.length));
  const cells = rows.map((r) => Array.from({ length: w }, (_, x) => toCell(r[x] ?? ' ')));
  const grid = { chassisId, w, h: rows.length, chassisH: rows.length, hold: '', cells };
  baseGridCache.set(chassisId, grid);
  return grid;
}

function toCell(ch: string): Cell | null {
  if (ch === ' ') return null;
  if (CELL_CHARS.includes(ch)) return ch as Cell;
  throw new Error(`Bad layout character "${ch}"`);
}

type Sized = Pick<GridItem, 'rot'> & ({ kind: 'part'; part: PartInstance } | { kind: 'good' } | { kind: 'parcel' });

function checkedPose(item: Sized & { kind: 'part' }): void {
  const top = partDef(item.part.defId).kind === 'weapon' ? 7 : 3;
  if (!Number.isInteger(item.rot) || item.rot < 0 || item.rot > top) throw new Error(`Pose ${item.rot} is not allowed for ${item.part.defId}`);
}

export function cellsTurned(item: Pick<GridItem, 'rot'>): boolean {
  return (item.rot % 2 === 1) !== item.rot >= 4;
}

export function itemSize(item: Sized): { w: number; h: number } {
  if (item.kind !== 'part') return { w: 1, h: 1 };
  checkedPose(item);
  const d = partDef(item.part.defId);
  return cellsTurned(item) ? { w: d.h, h: d.w } : { w: d.w, h: d.h };
}

export function itemBulk(item: Sized): { w: number; h: number } {
  if (item.kind !== 'part') return { w: 1, h: 1 };
  checkedPose(item);
  const d = partDef(item.part.defId).bulk;
  return cellsTurned(item) ? { w: d.h, h: d.w } : { w: d.w, h: d.h };
}

export function facingOf(item: GridItem): number {
  return (item.rot % 4) * 90;
}

const WEAPON_TURNS: Rot[] = [0, 1, 2, 3, 4, 5, 6, 7];
const PART_TURNS: Rot[] = [0, 1];
const WEAPON_CYCLE: Rot[] = [0, 4, 1, 5, 2, 6, 3, 7];

export function turnsOf(item: GridItem): Rot[] {
  return isWeapon(item) ? WEAPON_TURNS : PART_TURNS;
}

export function poseTurnedLike(item: GridItem, rot: Rot): Rot {
  const poses = turnsOf(item);
  if (poses.includes(rot)) return rot;
  const lying = cellsTurned({ rot });
  const pose = poses.find((own) => cellsTurned({ rot: own }) === lying);
  if (pose === undefined) throw new Error(`No pose of ${item.id} lies like pose ${rot}`);
  return pose;
}

export function nextTurn(item: GridItem): Rot {
  if (!isWeapon(item)) return item.rot === 0 ? 1 : 0;
  return WEAPON_CYCLE[(WEAPON_CYCLE.indexOf(item.rot) + 1) % WEAPON_CYCLE.length];
}

export function itemCells(item: GridItem): { x: number; y: number }[] {
  const { w, h } = itemSize(item);
  const out = [];
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) out.push({ x: item.x + dx, y: item.y + dy });
  return out;
}

export function isMounted(chassisId: string, item: GridItem): boolean {
  return mountLetter(chassisId, item) !== null;
}

export function plateSide(chassisId: string, item: GridItem): SideLetter {
  const letter = mountLetter(chassisId, item);
  if (letter !== null && SIDES.includes(letter)) return letter as SideLetter;
  const size = itemSize(item);
  return size.w >= size.h ? 'F' : 'L';
}

const mountLetters = new Map<string, Map<string, (Cell | null)[]>>();

function mountLetter(chassisId: string, item: GridItem): Cell | null {
  if (item.kind !== 'part') return null;
  const base = baseGrid(chassisId);
  if (!onBaseGrid(base, item)) return null;
  const table = mountLetterTable(chassisId, item.part.defId);
  const at = (item.rot * base.h + item.y) * base.w + item.x;
  return table[at] !== undefined ? table[at] : (table[at] = computeMountLetter(base, item));
}

function onBaseGrid(base: Grid, item: GridItem): boolean {
  return item.x >= 0 && item.y >= 0 && item.x < base.w && item.y < base.h;
}

function mountLetterTable(chassisId: string, defId: string): (Cell | null)[] {
  const byDef = mountLetters.get(chassisId) ?? new Map<string, (Cell | null)[]>();
  mountLetters.set(chassisId, byDef);
  const table = byDef.get(defId) ?? [];
  byDef.set(defId, table);
  return table;
}

function computeMountLetter(base: Grid, item: GridItem & { kind: 'part' }): Cell | null {
  if (belowDeck(base.chassisId, item)) return partDef(item.part.defId).kind === 'engine' ? 'E' : 'X';
  const first = letterAt(base, item.x, item.y);
  if (first === null || !mountCellsOf(item.part.defId).includes(first)) return null;
  return coversOnly(base, item, first) ? first : null;
}

function letterAt(g: Grid, x: number, y: number): Cell | null {
  return g.cells[y]?.[x] ?? null;
}

function coversOnly(g: Grid, item: GridItem & { kind: 'part' }, letter: Cell): boolean {
  const d = partDef(item.part.defId);
  const turned = cellsTurned(item);
  const w = turned ? d.h : d.w;
  const h = turned ? d.w : d.h;
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (letterAt(g, item.x + dx, item.y + dy) !== letter) return false;
  return true;
}

export function sideOf(v: Vehicle, part: PartInstance): SideLetter | null {
  const item = v.items.find((it) => it.kind === 'part' && it.part.id === part.id);
  if (!item) throw new Error(`Part ${part.id} is not on ${v.id}`);
  const letter = mountLetter(v.chassisId, item);
  return letter !== null && SIDES.includes(letter) ? (letter as SideLetter) : null;
}

export function holdWidth(chassisId: string): number {
  return baseGrid(chassisId).w - 2;
}

export function fixedHoldCells(chassisId: string): number {
  return HOLD_BASE_CELLS + bedCells(chassisId);
}

const LIVE = '.';
const DEAD = 'x';
const GONE = ' ';
const holdGridCache = new Map<string, Grid>();

function holdGrid(chassisId: string, hold: string): Grid {
  const key = `${chassisId}|${hold}`;
  const cached = holdGridCache.get(key);
  if (cached) return cached;
  const base = baseGrid(chassisId);
  const width = holdWidth(chassisId);
  const rows = Math.ceil(hold.trimEnd().length / width);
  const cellAt = (at: number): Cell | null => (hold[at] === LIVE ? '.' : null);
  const holdRows = Array.from({ length: rows }, (_, row) => Object.freeze(Array.from({ length: base.w }, (_, x) => (x >= 1 && x <= width ? cellAt(row * width + x - 1) : null))));
  const grid = Object.freeze({
    chassisId,
    w: base.w,
    h: base.h + rows,
    chassisH: base.h,
    hold,
    cells: Object.freeze([...base.cells, ...holdRows]) as (Cell | null)[][],
  });
  holdGridCache.set(key, grid);
  return grid;
}

export function bareGrid(chassisId: string): Grid {
  return holdGrid(chassisId, LIVE.repeat(fixedHoldCells(chassisId)));
}

export function gridOf(v: Loadout): Grid {
  const givers = loadoutFact(v, HOLD_GIVERS);
  return holdGrid(v.chassisId, LIVE.repeat(fixedHoldCells(v.chassisId)) + givers.map((giver) => (giver.working ? LIVE : DEAD).repeat(giver.cells)).join(''));
}

export function hitGridOf(v: Vehicle): Grid {
  const g = gridOf(v);
  return holdGrid(v.chassisId, GONE.repeat(HOLD_BASE_CELLS) + g.hold.slice(HOLD_BASE_CELLS));
}

type HoldGiver = { id: string; cells: number; working: boolean };

const HOLD_GIVERS = loadoutSlot((loadout): HoldGiver[] =>
  (loadoutFact(loadout, KIND_LISTS)[ALL] ?? []).flatMap((it) => {
    const cells = holdCellsOf(loadout.chassisId, it.part.defId);
    return cells > 0 ? [{ id: it.part.id, cells, working: it.part.hp > 0 }] : [];
  }),
);

export function holdOwners(v: Loadout): readonly (string | null)[] {
  return loadoutFact(v, HOLD_OWNERS);
}

const HOLD_OWNERS = loadoutSlot((loadout): (string | null)[] => {
  const owned = loadoutFact(loadout, HOLD_GIVERS).flatMap((giver) => Array.from({ length: giver.cells }, () => giver.id));
  return [...Array.from({ length: fixedHoldCells(loadout.chassisId) }, () => null), ...owned];
});

export function holdsItemFor(v: Loadout, partId: string): boolean {
  const g = gridOf(v);
  const spots = new Set(holdOwners(v).flatMap((owner, at) => (owner === partId ? [cellKey(holdCell(g, at).x, holdCell(g, at).y)] : [])));
  return spots.size > 0 && v.items.some((it) => itemCells(it).some((c) => spots.has(cellKey(c.x, c.y))));
}

export function holdIndex(g: Grid, x: number, y: number): number | null {
  if (y < g.chassisH || x < 1 || x > g.w - 2) return null;
  const at = (y - g.chassisH) * (g.w - 2) + x - 1;
  return at < g.hold.length ? at : null;
}

export function holdCell(g: Grid, at: number): { x: number; y: number } {
  const width = g.w - 2;
  return { x: 1 + (at % width), y: g.chassisH + Math.floor(at / width) };
}

export function cargoCellsOn(chassisId: string, defId: string): number {
  const def = partDef(defId);
  if (def.kind !== 'cargo') throw new Error(`${defId} is not a cargo part`);
  return Math.floor(def.cells * cargoCellFactor(chassisId));
}

export function holdCellsOf(chassisId: string, defId: string): number {
  const def = partDef(defId);
  if (def.kind === 'cargo') return cargoCellsOn(chassisId, defId);
  return def.kind === 'accessory' ? (def.cells ?? 0) : 0;
}

export function onDeadCell(g: Grid, item: GridItem): boolean {
  return itemCells(item).some((c) => isDeadCell(g, c.x, c.y));
}

export function isDeadCell(g: Grid, x: number, y: number): boolean {
  const at = holdIndex(g, x, y);
  return at !== null && g.hold[at] === DEAD;
}

type PartItem = Extract<GridItem, { kind: 'part' }>;

const ALL = '*';
type ByKey<T> = Readonly<Record<string, readonly T[]>>;

function grouped<T>(entries: readonly T[], keyOf: (entry: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const entry of entries) (out[keyOf(entry)] ??= []).push(entry);
  return out;
}

const KIND_LISTS = loadoutSlot((loadout): ByKey<PartItem> => {
  const mounted = loadout.items
    .filter((it): it is PartItem => it.kind === 'part' && isMounted(loadout.chassisId, it))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return { ...grouped(mounted, (it) => partDef(it.part.defId).kind), [ALL]: mounted };
});

const PART_LISTS = loadoutSlot((loadout): ByKey<PartInstance> => {
  const lists: Record<string, PartInstance[]> = {};
  for (const [key, items] of Object.entries(loadoutFact(loadout, KIND_LISTS))) lists[key] = items.map((it) => it.part);
  return lists;
});

const CORE_LISTS = loadoutSlot((loadout): ByKey<PartInstance> => grouped(loadoutFact(loadout, PART_LISTS).core ?? [], (part) => (partDef(part.defId) as CoreDef).role));


const NONE: readonly never[] = Object.freeze([]);

export function mountedItems(v: Loadout, kind?: PartKind): readonly PartItem[] {
  return loadoutFact(v, KIND_LISTS)[kind ?? ALL] ?? NONE;
}

export function mountedParts(v: Loadout, kind?: PartKind): readonly PartInstance[] {
  return loadoutFact(v, PART_LISTS)[kind ?? ALL] ?? NONE;
}

export function shieldParts(v: Vehicle): PartInstance[] {
  return mountedParts(v).filter((part) => isShield(partDef(part.defId)));
}

export function coreParts(v: Loadout, role: CoreDef['role']): readonly PartInstance[] {
  return loadoutFact(v, CORE_LISTS)[role] ?? NONE;
}

export function corePart(v: Vehicle, role: CoreDef['role']): PartInstance {
  const parts = coreParts(v, role);
  if (parts.length !== 1) throw new Error(`${v.id} has ${parts.length} mounted ${role} parts, expected 1`);
  return parts[0];
}

export function isLoot(chassisId: string, item: GridItem): boolean {
  if (item.kind === 'parcel') return false;
  return item.kind === 'good' || partDef(item.part.defId).kind !== 'core' || !isMounted(chassisId, item);
}

export function hasLoot(v: Vehicle): boolean {
  return v.items.some((item) => isLoot(v.chassisId, item));
}

export function goodsCount(v: Vehicle): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of v.items) if (it.kind === 'good') out[it.good] = (out[it.good] ?? 0) + 1;
  return out;
}

function isSkin(cell: Cell | null): boolean {
  return cell === 'F' || cell === 'B' || cell === 'L' || cell === 'R';
}

const cellCounts = new WeakMap<Grid, number>();

export function cellCount(g: Grid): number {
  let count = cellCounts.get(g);
  if (count === undefined) {
    count = g.cells.flat().filter((c) => c !== null && !isSkin(c)).length;
    cellCounts.set(g, count);
  }
  return count;
}

export function freeCells(v: Vehicle): number {
  const g = gridOf(v);
  let used = 0;
  for (const it of v.items) if (layerOf(g, it) === 'base') used += unskinnedCellsOf(g, it);
  return cellCount(g) - used;
}

function unskinnedCellsOf(g: Grid, item: GridItem): number {
  const { w, h } = itemSize(item);
  let count = 0;
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (!isSkin(g.cells[item.y + dy]?.[item.x + dx] ?? null)) count++;
  return count;
}

export function placementError(g: Grid, items: GridItem[], item: GridItem, ignoreId: string | null): PlacementRefusal | null {
  return placementErrorIn(g, occupiedCells(g, items, ignoreId), item, barrelField(g.chassisId, items, ignoreId));
}

export function placementErrorIn(g: Grid, occupied: Occupied, item: GridItem, barrels: BarrelField): PlacementRefusal | null {
  const cells = itemCells(item);
  if (outOfPlace(g, item, cells)) return { id: 'noFit' };
  return clashIn(g, occupied[layerOf(g, item)], item, cells) ?? (barrels.clashes(item) ? { id: 'barrel' } : null);
}

export function layoutError(g: Grid, items: GridItem[]): PlacementRefusal | null {
  const held: Record<Layer, Map<number, number>> = { base: new Map(), accessory: new Map(), below: new Map() };
  for (const it of items) {
    const counts = held[layerOf(g, it)];
    for (const c of itemCells(it)) counts.set(cellKey(c.x, c.y), (counts.get(cellKey(c.x, c.y)) ?? 0) + 1);
  }
  for (const item of items) {
    const cells = itemCells(item);
    if (outOfPlace(g, item, cells)) return { id: 'noFit' };
    const counts = held[layerOf(g, item)];
    if (cells.some((c) => (counts.get(cellKey(c.x, c.y)) ?? 0) > 1)) return { id: 'inTheWay' };
    if (armorClash(g, item, cells)) return { id: 'armorOnly' };
    if (isWeapon(item) && barrelField(g.chassisId, items, item.id).clashes(item)) return { id: 'barrel' };
  }
  return null;
}

function outOfPlace(g: Grid, item: GridItem, cells: { x: number; y: number }[]): boolean {
  if (belowDeck(g.chassisId, item)) return false;
  return crossesChassisEnd(g, cells) || !cells.every((c) => onGrid(g, c));
}

function clashIn(g: Grid, taken: Set<number>, item: GridItem, cells: { x: number; y: number }[]): PlacementRefusal | null {
  if (cells.some((c) => taken.has(cellKey(c.x, c.y)))) return { id: 'inTheWay' };
  return armorClash(g, item, cells) ? { id: 'armorOnly' } : null;
}

function armorClash(g: Grid, item: GridItem, cells: { x: number; y: number }[]): boolean {
  return !sitsOnSkin(g, item) && cells.some((c) => isSkin(g.cells[c.y][c.x]));
}

function sitsOnSkin(g: Grid, item: GridItem): boolean {
  if (item.kind !== 'part') return false;
  return partDef(item.part.defId).kind === 'armor' || layerOf(g, item) === 'accessory';
}

function onGrid(g: Grid, c: { x: number; y: number }): boolean {
  return c.x >= 0 && c.y >= 0 && c.x < g.w && c.y < g.h && g.cells[c.y][c.x] !== null;
}

function crossesChassisEnd(g: Grid, cells: { y: number }[]): boolean {
  const onChassis = cells.filter((c) => c.y < g.chassisH).length;
  return onChassis !== 0 && onChassis !== cells.length;
}

export function findSpot(g: Grid, items: GridItem[], item: GridItem, mount: Cell[] | null, avoid: Cell[] | null): Spot | null {
  if (mount) return mountSpots(g, items, item, mount)[0] ?? null;
  const tries = allSpots(g);
  const occupied = occupiedCells(g, items, item.id);
  const barrels = barrelField(g.chassisId, items, item.id);
  const fits = (s: Spot) => placementErrorIn(g, occupied, { ...item, ...s }, barrels) === null;
  const onlyOn = (s: Spot, cell: Cell) => itemCells({ ...item, ...s }).every((c) => g.cells[c.y]?.[c.x] === cell);
  const allowed = (s: Spot) => fits(s) && !(avoid && avoid.some((a) => onlyOn(s, a)));
  return tries.find((s) => allowed(s) && onlyOn(s, '.')) ?? tries.find(allowed) ?? null;
}

function isWeapon(item: GridItem): boolean {
  return item.kind === 'part' && partDef(item.part.defId).kind === 'weapon';
}

type MountField = { readonly occupied: Occupied; readonly barrels: BarrelField; readonly ids: ReadonlySet<string> };

const MOUNT_FIELD = loadoutSlot((loadout): MountField => {
  const g = baseGrid(loadout.chassisId);
  return { occupied: occupiedCells(g, loadout.items, null), barrels: barrelField(loadout.chassisId, loadout.items, null), ids: new Set(loadout.items.map((it) => it.id)) };
});

function mountField(g: Grid, items: GridItem[], item: GridItem): { occupied: Occupied; barrels: BarrelField } {
  const shared = loadoutFact({ chassisId: g.chassisId, items }, MOUNT_FIELD);
  if (!shared.ids.has(item.id)) return shared;
  return { occupied: occupiedCells(g, items, item.id), barrels: barrelField(g.chassisId, items, item.id) };
}

export function mountSpots(g: Grid, items: GridItem[], item: GridItem, mount: Cell[]): Spot[] {
  const field = mountField(g, items, item);
  const taken = field.occupied[mountLayer(g, item)];
  const turns = turnsOf(item).length as 2 | 8;
  const sizes = turnsOf(item).map((rot) => itemSize({ ...item, rot }));
  const free = (s: Spot) => {
    const { w, h } = sizes[s.rot];
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (taken.has(cellKey(s.x + dx, s.y + dy))) return false;
    return true;
  };
  const barrels = isWeapon(item) ? field.barrels : null;
  const clear = (s: Spot) => !barrels || !barrels.clashes({ ...item, ...s });
  return mount.flatMap((letter) => spotsOnLetter(g, letter, turns, sizes).filter((s) => free(s) && clear(s)));
}

const letterSpotCache = new WeakMap<Grid, Map<string, readonly Spot[]>>();

function spotsOnLetter(g: Grid, letter: Cell, turns: 2 | 8, sizes: { w: number; h: number }[]): readonly Spot[] {
  const byKey = letterSpotCache.get(g) ?? new Map<string, readonly Spot[]>();
  letterSpotCache.set(g, byKey);
  const key = `${letter}|${turns}|${sizes[0].w}x${sizes[0].h}`;
  const known = byKey.get(key);
  if (known) return known;
  const covers = (s: Spot) => {
    const { w, h } = sizes[s.rot];
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (mountLetterAt(g, letter, s.x + dx, s.y + dy) !== letter) return false;
    return true;
  };
  const spots = allSpots(g, turns).filter(covers);
  byKey.set(key, spots);
  return spots;
}

function mountLetterAt(g: Grid, letter: Cell, x: number, y: number): Cell | null {
  if (letter === 'E' && chassisDef(g.chassisId).hiddenBay) return inHiddenBay(g.chassisId, [{ x, y }]) ? 'E' : null;
  return g.cells[y]?.[x] ?? null;
}

const KEY_ROW = 1024;

export function cellKey(x: number, y: number): number {
  return y * KEY_ROW + x;
}

export type Occupied = Record<Layer, Set<number>>;

export function occupiedCells(g: Grid, items: GridItem[], ignoreId: string | null): Occupied {
  const occupied: Occupied = { base: new Set(), accessory: new Set(), below: new Set() };
  for (const it of items) {
    if (it.id === ignoreId) continue;
    const taken = occupied[layerOf(g, it)];
    const { w, h } = itemSize(it);
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) taken.add(cellKey(it.x + dx, it.y + dy));
  }
  return occupied;
}

const spotCache = new Map<number, readonly Spot[]>();

function allSpots(g: Grid, turns: 2 | 8 = 2): readonly Spot[] {
  const key = cellKey(g.w, g.h) * 16 + turns;
  const cached = spotCache.get(key);
  if (cached) return cached;
  const rots = WEAPON_TURNS.slice(0, turns);
  const tries = rots.flatMap((rot) => gridSpots(g, rot));
  spotCache.set(key, tries);
  return tries;
}

function gridSpots(g: Grid, rot: Spot['rot']): Spot[] {
  const spots: Spot[] = [];
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) spots.push(Object.freeze({ x, y, rot }));
  return spots;
}
