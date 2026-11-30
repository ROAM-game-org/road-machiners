import { FIELD_SPARE_WEAR, OLD_PLACES, OLD_PLACE_TYPES, OLD_TABLES, SALVAGE, STORY_WRECKS, type LootRange, type LootTable, type OldPlaceType, type StoryWreck } from '../data/salvage';
import { DRAFT, REGION } from '../data/region';
import OLD_SPOTS_FILE from '../data/old-spots.json';
import { CRATE_MASS, ECONOMY, GOODS } from '../data/goods';
import { BREAKABLE, RULES } from '../data/rules';
import { WRECK_LOOKS } from '../data/territory';
import { TIME } from '../data/time';
import { CHASSIS, chassisDef } from '../data/chassis';
import { partDef, type PartDef } from '../data/parts';
import { makePart, newId, partWithId } from './factory';
import { atlasOf, icarusAtlas, type AtlasKey } from './atlas';
import { clearOfSites, findRoadWreckSpot, isBreakable, mapObstacles, propReach } from './mapgen';
import { startComponent } from './nav/astar';
import { CELL, CLEARANCE, climbNeed, componentOf, navLayer, type NavLayer } from './nav/layer';
import { ROAD_INDEX } from './road-index';
import { playerVehicle, vehicleById } from './damage';
import { isKnockedOut } from './defeat';
import { grayRadius } from './vision';
import { findSpot, goodsCount, gridOf, isMounted, mountedParts, mountCellsOf, type Spot } from './grid';
import { addGoods, cargoMassRoom, getLayoutError, refitTurns, queueRefit, requireIdleRefit, stowPart } from './inventory';
import { chance, hashRandom, randInt } from './rng';
import { sampleWeighted } from './npc-loadout';
import { itemMass } from './mass';
import { getResources } from './resources';
import { fuelCap, suppliesCap, vehicleStats } from './stats';
import { inCombat } from './combat';
import { cancelJob } from './jobs';
import { heldCrates } from './goods-store';
import type { GoalReason, GridItem, HiddenLoot, Refusal, NpcActivity, Obstacle, PartInstance, Pile, RefitPickup, SalvageStock, Vehicle, World } from './types';
import { estimateCrashGeometry } from './crash-contact';
import { walkLane } from './armor';
import { atGarage } from './garage';
import { isLootSpot, spotLookOf, spotTable, territoryAt, territoryOfStock } from './territory';
import type { BakedMap, PropKind } from './terrain';
import { inTowReach } from './tow';
import { breakLootWarning, warnedOffTarget } from './loot-warning';
import { goodValue, type Contract } from './market';
import { playerCommand, Refused } from './world';
import { clamp, dist, type Vec } from './vec';
import { OPENING_WRECK_ID } from './opening';
import { isRelic, maxHp, partValue } from './wear';
import { modeRules } from './settings';

export function initializeSalvage(world: World): void {
  const spots = world.obstacles.filter(isLootSpot).map((o) => rollStock(world, spotTable(o), o.id, o.pos, propReach(o)));
  const wrecks = world.obstacles.filter(isRoadWreck).map((o) => rollStock(world, SALVAGE.roadWreck, o.id, o.pos, o.r * RULES.wreckRadiusScale));
  world.salvage = [...spots, ...wrecks, ...STORY_WRECKS.map(storyWreckStock)];
}

function storyWreckStock(w: StoryWreck): SalvageStock {
  const part = partWithId(w.part.id, w.part.defId, w.part.wear);
  return { id: w.id, pos: { ...w.pos }, radius: w.r * RULES.wreckRadiusScale, goods: { ...w.goods }, parts: [part], fuel: w.fuel, supplies: w.supplies, hidden: emptyHidden() };
}

export function storyStock(world: World, id: string): SalvageStock {
  const stock = world.salvage.find((s) => s.id === id);
  if (!stock || !isStoryWreck(stock)) throw new Error(`No story wreck stock ${id}`);
  return stock;
}

export function isStoryWreck(o: { id: string }): boolean {
  return o.id.startsWith('story-');
}

export function isRoadWreck(o: { id: string }): boolean {
  return /^wreck\d+$/.test(o.id);
}

export type SalvagePlace = 'pile' | 'wreck' | 'spot';

function isWreckStock(stock: SalvageStock): boolean {
  return isRoadWreck(stock) || isTruckWreck(stock) || isStoryWreck(stock) || stock.id === OPENING_WRECK_ID;
}

export function salvagePlace(stock: SalvageStock): SalvagePlace {
  if (stock.pile) return 'pile';
  return isWreckStock(stock) ? 'wreck' : spotPlace(stock);
}

function spotPlace(stock: SalvageStock): 'wreck' | 'spot' {
  const old = oldSpotOf(stock);
  const look = old ? spotLookOf({ id: old.propId }) : territoryOfStock(stock) ? spotLookOf(stock) : null;
  if (!look) throw new Error(`Stock ${stock.id} is no pile, wreck or loot spot`);
  return WRECK_LOOKS.includes(look) ? 'wreck' : 'spot';
}

function fieldSpare(world: World, table: LootTable): PartInstance {
  const rare = table.rare && chance(world, table.rare.share) ? table.rare : null;
  const pool = rare ? rare.parts : table.spareParts;
  const defId = pool[randInt(world, 0, pool.length - 1)];
  return makePart(world, defId, sampleWeighted(world.marketRng, rare ? rare.wear : FIELD_SPARE_WEAR));
}

export function rollStock(world: World, table: LootTable, id: string, pos: Vec, radius: number): SalvageStock {
  const goods: Record<string, number> = {};
  for (const [good, [lo, hi]] of Object.entries(table.goods)) goods[good] = randInt(world, lo, hi);
  goods.parts = randInt(world, table.parts[0], table.parts[1]);
  const parts: PartInstance[] = [];
  if (chance(world, table.sparePartChance)) parts.push(fieldSpare(world, table));
  if (table.relicChance > 0 && chance(world, table.relicChance)) goods.relics = 1;
  const hidden = { goods, parts, fuel: randInt(world, ...table.fuel), supplies: randInt(world, ...table.supplies) };
  return { id, pos: { ...pos }, radius, goods: {}, parts: [], fuel: 0, supplies: 0, hidden };
}

export function stockOldSpots(world: World, map: BakedMap): void {
  if (!modeRules(world).looting) return;
  const picks = oldSpotPicks(map);
  const ids = new Set(picks.map(oldStockId));
  const stray = world.salvage.find((stock) => oldSpotOf(stock) && !ids.has(stock.id));
  if (stray) throw new Error(`Old spot stock ${stray.id} is no old spot of map ${map.hash}`);
  const held = new Set(world.salvage.filter((stock) => ids.has(stock.id)).map((stock) => stock.id));
  for (const p of picks.filter((pick) => !held.has(oldStockId(pick)))) world.salvage.push(rollStock(world, OLD_TABLES[p.type], oldStockId(p), p.pos, p.reach));
}

export function emptyHidden(): HiddenLoot {
  return { goods: {}, parts: [], fuel: 0, supplies: 0 };
}

export function hasSalvage(stock: SalvageStock): boolean {
  return hasRevealed(stock) || hiddenUnits(stock) > 0;
}

export function hasRevealed(stock: SalvageStock): boolean {
  return stock.parts.length > 0 || Object.values(stock.goods).some((count) => count > 0) || hasStores(stock);
}

export function hasOpenSalvage(stock: SalvageStock): boolean {
  return stock.parts.some((p) => !isRelic(p)) || Object.values(stock.goods).some((count) => count > 0) || hasStores(stock) || openHiddenUnits(stock) > 0;
}

function openHiddenUnits(stock: SalvageStock): number {
  return hiddenUnits(stock) - stock.hidden.parts.filter(isRelic).length;
}

export function openUnits(stock: SalvageStock): number {
  return stock.parts.filter((p) => !isRelic(p)).length + Object.values(stock.goods).reduce((sum, count) => sum + count, 0);
}

export function hiddenUnits(stock: SalvageStock): number {
  const { goods, parts, fuel, supplies } = stock.hidden;
  return parts.length + Object.values(goods).reduce((sum, count) => sum + count, 0) + Number(fuel > 0) + Number(supplies > 0);
}

export function stockProp(stock: SalvageStock): string {
  if (stock.pile) throw new Error(`Pile ${stock.id} has no prop`);
  return oldSpotOf(stock)?.propId ?? stock.id;
}

export function lootableProps(salvage: readonly SalvageStock[]): Set<string> {
  const props = new Set<string>();
  for (const stock of salvage) if (!stock.pile && hasOpenSalvage(stock)) props.add(stockProp(stock));
  return props;
}

export type Found = { goods: Record<string, number>; parts: string[]; fuel: number; supplies: number };

export function revealTurn(world: World, stock: SalvageStock, p: number, locked: ReadonlySet<string>): Found {
  const found: Found = { goods: revealGoods(world, stock, p), parts: [], fuel: 0, supplies: 0 };
  stock.hidden.parts = stock.hidden.parts.filter((part) => {
    if (!chance(world.searchRng, p) || locked.has(part.id)) return true;
    stock.parts.push(part);
    found.parts.push(part.defId);
    return false;
  });
  for (const kind of ['fuel', 'supplies'] as const) {
    if (stock.hidden[kind] <= 0 || !chance(world.searchRng, p)) continue;
    found[kind] = stock.hidden[kind];
    stock[kind] = (stock[kind] ?? 0) + stock.hidden[kind];
    stock.hidden[kind] = 0;
  }
  return found;
}

function revealGoods(world: World, stock: SalvageStock, p: number): Record<string, number> {
  const found: Record<string, number> = {};
  for (const [good, count] of Object.entries(stock.hidden.goods)) {
    let hits = 0;
    for (let unit = 0; unit < count; unit++) if (chance(world.searchRng, p)) hits++;
    if (hits === 0) continue;
    stock.hidden.goods[good] = count - hits;
    stock.goods[good] = (stock.goods[good] ?? 0) + hits;
    found[good] = hits;
  }
  return found;
}

export type ClaimContract = Extract<Contract, { kind: 'claim' }>;

export function liveClaims(world: World): ClaimContract[] {
  const contracts = [...Object.values(world.shops).flatMap((shop) => shop.contracts), ...world.player.contracts];
  return contracts.filter((c): c is ClaimContract => c.kind === 'claim');
}

export function claimOn(world: World, stock: SalvageStock): ClaimContract | null {
  const named = liveClaims(world).filter((c) => c.stockId === stock.id);
  if (named.length > 1) throw new Error(`Stock ${stock.id} is named by ${named.length} claims`);
  return named[0] ?? null;
}

export function claimedPartIn(world: World, stock: SalvageStock): string | null {
  const partId = claimOn(world, stock)?.partId;
  if (partId === undefined) return null;
  return [...stock.parts, ...stock.hidden.parts].some((part) => part.id === partId) ? partId : null;
}

export function revealClaimed(world: World, vehicle: Vehicle, stock: SalvageStock): void {
  const partId = claimedPartIn(world, stock);
  const hidden = stock.hidden.parts.find((p) => p.id === partId);
  if (!hidden || lockedFrom(world, vehicle, stock).has(hidden.id)) return;
  stock.hidden.parts = stock.hidden.parts.filter((p) => p !== hidden);
  stock.parts.push(hidden);
}

export function mayTakeClaimed(world: World, vehicle: Vehicle, claim: ClaimContract): boolean {
  if (vehicle.id === claim.rival) return true;
  return vehicle.id === world.player.vehicleId && world.player.contracts.some((c) => c.id === claim.id);
}

export function lockedFrom(world: World, vehicle: Vehicle, stock: SalvageStock): Set<string> {
  const relics = [...stock.parts, ...stock.hidden.parts].filter(isRelic);
  if (relics.length === 0) return new Set();
  return new Set(relics.filter((part) => !mayTakeRelic(world, vehicle, part)).map((part) => part.id));
}

function mayTakeRelic(world: World, vehicle: Vehicle, relic: PartInstance): boolean {
  const claim = liveClaims(world).find((c) => c.partId === relic.id);
  return claim !== undefined && mayTakeClaimed(world, vehicle, claim);
}

export function visibleParts(world: World, vehicle: Vehicle, stock: SalvageStock): PartInstance[] {
  const locked = lockedFrom(world, vehicle, stock);
  return stock.parts.filter((p) => !locked.has(p.id));
}

export function hiddenUnitsFor(world: World, vehicle: Vehicle, stock: SalvageStock): number {
  const locked = lockedFrom(world, vehicle, stock);
  return hiddenUnits(stock) - stock.hidden.parts.filter((p) => locked.has(p.id)).length;
}

export function hasSalvageFor(world: World, vehicle: Vehicle, stock: SalvageStock): boolean {
  const revealed = visibleParts(world, vehicle, stock).length > 0 || Object.values(stock.goods).some((count) => count > 0) || hasStores(stock);
  return revealed || hiddenUnitsFor(world, vehicle, stock) > 0;
}

export function claimOnly(world: World, vehicle: Vehicle, stock: SalvageStock): boolean {
  return hasSalvage(stock) && !hasSalvageFor(world, vehicle, stock);
}

export function canTakeAny(world: World, vehicle: Vehicle, stock: SalvageStock): boolean {
  return hiddenUnitsFor(world, vehicle, stock) > 0 || canTakeRevealed(world, vehicle, stock, visibleParts(world, vehicle, stock));
}

function canTakeRevealed(world: World, vehicle: Vehicle, stock: SalvageStock, parts: PartInstance[]): boolean {
  const room = storesRoom(world, vehicle);
  if ((['fuel', 'supplies'] as const).some((kind) => (stock[kind] ?? 0) > 0 && room[kind] >= 1)) return true;
  const grid = gridOf(vehicle);
  const good: GridItem = { id: 'fit-check', x: 0, y: 0, rot: 0, kind: 'good', good: 'scrap' };
  if (Object.values(stock.goods).some((count) => count > 0 && CRATE_MASS <= cargoMassRoom(vehicle)) && findSpot(grid, vehicle.items, good, null, null)) return true;
  return parts.some((part) => canStowPart(vehicle, part));
}

export function canStowPart(vehicle: Vehicle, part: PartInstance): boolean {
  const item: GridItem = { id: 'fit-check', x: 0, y: 0, rot: 0, kind: 'part', part };
  return itemMass(item) <= cargoMassRoom(vehicle) && findSpot(gridOf(vehicle), vehicle.items, item, null, mountCellsOf(part.defId)) !== null;
}

export function hasStores(stock: SalvageStock): boolean {
  return (stock.fuel ?? 0) > 0 || (stock.supplies ?? 0) > 0;
}

export function salvageUnits(stock: SalvageStock): number {
  return stock.parts.length + Object.values(stock.goods).reduce((sum, count) => sum + count, 0);
}

export function canReachSalvage(vehicle: Vehicle, stock: SalvageStock): boolean {
  return vehicle.speed <= RULES.parkedSpeed && salvageInRange(vehicle, stock);
}

export function searchTarget(world: World, vehicle: Vehicle, stockId: string | null): { stock: SalvageStock } | { ended: GoalReason } {
  const stock = world.salvage.find((entry) => entry.id === stockId);
  if (!stock) return { ended: 'salvageGone' };
  const arrived = world.events.some((e) => e.t === 'arrived' && e.vehicle === vehicle.id);
  return arrived && !salvageInRange(vehicle, stock) ? { ended: 'salvageOutOfReach' } : { stock };
}

export function salvageReach(radius: number): number {
  return (radius + ECONOMY.useRange) * ECONOMY.interactionScale;
}

export function salvageInRange(vehicle: Vehicle, stock: SalvageStock): boolean {
  return dist(vehicle.pos, stock.pos) <= salvageReach(stock.radius);
}

export function collectSalvage(world: World, vehicle: Vehicle, stockId: string, units: number): number {
  const stock = world.salvage.find((entry) => entry.id === stockId);
  if (!stock) throw new Error(`Unknown salvage ${stockId}`);
  if (!canReachSalvage(vehicle, stock)) throw new Error('Stop within salvage reach');
  pourStores(world, vehicle, stock);
  const locked = lockedFrom(world, vehicle, stock);
  const claim = claimOn(world, stock);
  const mine = claim && mayTakeClaimed(world, vehicle, claim) ? claimedPartIn(world, stock) : null;
  let moved = 0;
  stock.parts = [...stock.parts.filter((p) => p.id === mine), ...stock.parts.filter((p) => p.id !== mine)].filter((part) => {
    if (locked.has(part.id) || moved >= units || !stowPart(world, vehicle, part)) return true;
    moved++;
    return false;
  });
  return collectGoods(world, vehicle, stock, units - moved) + moved;
}

function collectGoods(world: World, vehicle: Vehicle, stock: SalvageStock, units: number): number {
  let moved = 0;
  for (const [good, count] of Object.entries(stock.goods)) {
    if (moved >= units || count <= 0) continue;
    const want = Math.min(count, units - moved);
    const held = heldCrates(world, good);
    const took = addGoods(world, vehicle, good, want);
    stock.goods[good] -= took;
    moved += took;
    if (vehicle.id === world.player.vehicleId) takeBasis(world, stock, good, held, took);
  }
  return moved;
}

export function takeBasis(world: World, stock: SalvageStock, good: string, held: number, took: number): void {
  addBasis(world, good, held, took, stockBasis(stock, good));
}

export function addBasis(world: World, good: string, held: number, took: number, unit: number): void {
  if (took === 0) return;
  const paid = world.player.costBasis[good] ?? 0;
  world.player.costBasis[good] = (paid * held + unit * took) / (held + took);
}

function stockBasis(stock: SalvageStock, good: string): number {
  if (!stock.pile?.fromPlayer) return GOODS[good].value;
  const basis = stock.pile.basis[good];
  if (basis === undefined) throw new Error(`Player pile ${stock.id} has no cost basis for ${good}`);
  return basis;
}

export function pourStores(world: World, vehicle: Vehicle, stock: SalvageStock): void {
  const resources = getResources(world, vehicle);
  const room = storesRoom(world, vehicle);
  for (const kind of ['fuel', 'supplies'] as const) {
    const took = Math.min(stock[kind] ?? 0, Math.floor(room[kind]));
    if (took <= 0) continue;
    resources[kind] += took;
    stock[kind] = (stock[kind] ?? 0) - took;
  }
}

function storesRoom(world: World, vehicle: Vehicle): { fuel: number; supplies: number } {
  const resources = getResources(world, vehicle);
  return {
    fuel: Math.max(0, fuelCap(vehicle) - resources.fuel),
    supplies: Math.max(0, suppliesCap(vehicle) - resources.supplies),
  };
}

const TRUCK_WRECK = 'wreck-';

export function wreckStockId(vehicleId: string): string {
  return `${TRUCK_WRECK}${vehicleId}`;
}

function isTruckWreck(stock: SalvageStock): boolean {
  return stock.id.startsWith(TRUCK_WRECK);
}

export function carriedPart(world: World, vehicleId: string, partId: string): PartInstance | undefined {
  const v = world.vehicles.find((x) => x.id === vehicleId) ?? world.removed.find((x) => x.id === vehicleId);
  const wreck = world.salvage.find((s) => s.id === wreckStockId(vehicleId));
  return (v && mountedParts(v).find((x) => x.id === partId)) ?? wreck?.parts.find((x) => x.id === partId);
}

export function carriedPartDef(world: World, vehicleId: string, partId: string): PartDef {
  const p = carriedPart(world, vehicleId, partId);
  if (!p) throw new Error(`Round hit part ${partId}, which ${vehicleId} does not carry`);
  return partDef(p.defId);
}

export function createWreckSalvage(world: World, vehicle: Vehicle): void {
  const goods = goodsCount(vehicle);
  const parts: PartInstance[] = [];
  const core: PartInstance[] = [];
  requireNoParcel(vehicle);
  for (const item of vehicle.items) {
    if (item.kind !== 'part') continue;
    if (partDef(item.part.defId).kind === 'core') core.push(item.part);
    else parts.push(item.part);
  }
  const coreScrap = coreWreckScrap(vehicle, core);
  if (coreScrap > 0) goods.parts = (goods.parts ?? 0) + coreScrap;
  addVehicleStock(world, vehicle, wreckStockId(vehicle.id), goods, parts);
  vehicle.items = vehicle.items.filter((item) => item.kind === 'part' && partDef(item.part.defId).kind === 'core');
}

function requireNoParcel(vehicle: Vehicle): void {
  const parcel = vehicle.items.find((item) => item.kind === 'parcel');
  if (parcel) throw new Error(`${vehicle.id} was wrecked holding parcel ${parcel.id}`);
}

function coreWreckScrap(vehicle: Vehicle, core: PartInstance[]): number {
  if (core.length === 0) return 0;
  const hpShare = core.reduce((sum, part) => sum + part.hp / maxHp(part), 0) / core.length;
  const value = chassisDef(vehicle.chassisId).value * SALVAGE.coreValueShare * hpShare;
  return Math.round(value / GOODS.parts.value);
}

export function dropHaul(world: World, vehicle: Vehicle, items: GridItem[]): SalvageStock {
  const id = freeStockId(world, `cargo-${vehicle.id}-${world.turn}`);
  for (const item of items) if (!vehicle.items.includes(item)) throw new Error(`${vehicle.id} does not hold haul item ${item.id}`);
  const pile = addVehicleStock(world, vehicle, id, {}, []);
  fillPile(world, vehicle, pile, items);
  return pile;
}

function freeStockId(world: World, base: string): string {
  let id = base;
  for (let n = 2; world.salvage.some((stock) => stock.id === id); n++) id = `${base}-${n}`;
  return id;
}

export function dumpOnPile(world: World, vehicle: Vehicle, item: GridItem): SalvageStock {
  return dropOnPile(world, vehicle, [item], `dump-${vehicle.id}-${world.turn}`);
}

export function spillOnPile(world: World, vehicle: Vehicle, items: GridItem[]): SalvageStock {
  return dropOnPile(world, vehicle, items, `spill-${vehicle.id}-${world.turn}`);
}

export function looseCargo(vehicle: Vehicle): GridItem[] {
  return vehicle.items.filter((item) => isLooseCargo(vehicle, item));
}

export function hasCargo(vehicle: Vehicle): boolean {
  return vehicle.items.some((item) => isLooseCargo(vehicle, item));
}

function isLooseCargo(vehicle: Vehicle, item: GridItem): boolean {
  if (item.kind === 'parcel') return false;
  return item.kind === 'good' || !isMounted(vehicle.chassisId, item);
}

function addVehicleStock(world: World, vehicle: Vehicle, id: string, goods: Record<string, number>, parts: PartInstance[]): SalvageStock {
  if (world.salvage.some((stock) => stock.id === id)) throw new Error(`Duplicate wreck salvage ${id}`);
  const stock: SalvageStock = { id, pos: { ...vehicle.pos }, radius: vehicleStats(world, vehicle).radius * RULES.wreckRadiusScale, goods, parts, hidden: emptyHidden() };
  world.salvage.push(stock);
  return stock;
}

function dropOnPile(world: World, vehicle: Vehicle, items: GridItem[], id: string): SalvageStock {
  const byPlayer = vehicle.id === world.player.vehicleId;
  const pile = world.salvage.find((stock) => stock.pile?.fromPlayer === byPlayer && salvageInRange(vehicle, stock))
    ?? addVehicleStock(world, vehicle, id, {}, []);
  fillPile(world, vehicle, pile, items);
  return pile;
}

function fillPile(world: World, vehicle: Vehicle, pile: SalvageStock, items: GridItem[]): void {
  const held = stampPile(world, vehicle.id === world.player.vehicleId, pile);
  for (const item of items) {
    if (item.kind === 'parcel') throw new Error(`Parcel ${item.id} never goes on a pile`);
    if (item.kind === 'good') dropGood(world, held, item.good);
    else pile.parts.push(item.part);
  }
  vehicle.items = vehicle.items.filter((item) => !items.includes(item));
}

function stampPile(world: World, byPlayer: boolean, stock: SalvageStock): { stock: SalvageStock; pile: Pile } {
  const pile: Pile = { until: world.turn + SALVAGE.pileTurns, fromPlayer: byPlayer, basis: stock.pile?.basis ?? {}, claim: stock.pile?.claim };
  stock.pile = pile;
  if (byPlayer && !world.player.scavenged.includes(stock.id)) world.player.scavenged.push(stock.id);
  return { stock, pile };
}

function dropGood(world: World, { stock, pile }: { stock: SalvageStock; pile: Pile }, good: string): void {
  const count = stock.goods[good] ?? 0;
  stock.goods[good] = count + 1;
  if (!pile.fromPlayer) return;
  const paid = world.player.costBasis[good] ?? 0;
  pile.basis[good] = ((pile.basis[good] ?? 0) * count + paid) / (count + 1);
}

export function claimPile(world: World, stock: SalvageStock, claimant: Vehicle, warned: string[] = []): void {
  if (!stock.pile) throw new Error(`Cannot claim ${stock.id}, it is no pile`);
  stock.pile.claim = { by: claimant.id, until: world.turn + SALVAGE.claimTurns, warned };
}

function claimHolds(world: World, stock: SalvageStock, claimant: Vehicle | undefined): claimant is Vehicle {
  const claim = stock.pile?.claim;
  if (!claim || !claimant || world.turn >= claim.until) return false;
  return !isKnockedOut(claimant) && goesFor(world, claimant, stock);
}

function goesFor(world: World, claimant: Vehicle, stock: SalvageStock): boolean {
  return setToLoot(claimant, stock.id) || inCombat(world, claimant);
}

export function setToLoot(vehicle: Vehicle, targetId: string): boolean {
  return !!vehicle.brain && vehicle.brain.goals.some((goal) => goal.kind === 'loot' && goal.targetId === targetId);
}

export function claimantOf(world: World, stock: SalvageStock): Vehicle | null {
  const claimant = world.vehicles.find((v) => v.id === stock.pile?.claim?.by);
  return claimHolds(world, stock, claimant) ? claimant : null;
}

export function holdsClaim(world: World, vehicleId: string): boolean {
  return world.salvage.some((stock) => stock.pile?.claim?.by === vehicleId && claimantOf(world, stock));
}

export function backedOff(stock: SalvageStock, vehicleId: string): boolean {
  return !!stock.pile?.claim?.warned.includes(vehicleId);
}

export function clearPiles(world: World): void {
  for (const stock of world.salvage) if (stock.pile?.claim && !claimantOf(world, stock)) delete stock.pile.claim;
  removeStocks(world, new Set(world.salvage.filter((stock) => stock.pile && (world.turn >= stock.pile.until || !hasOpenSalvage(stock))).map((stock) => stock.id)));
}

export function removeStocks(world: World, gone: Set<string>): void {
  if (gone.size === 0) return;
  requireNoOldSpots(gone);
  for (const v of world.vehicles) if (v.job?.kind === 'search' && gone.has(v.job.stockId)) cancelJob(world, v);
  world.salvage = world.salvage.filter((stock) => !gone.has(stock.id));
  world.player.scavenged = world.player.scavenged.filter((id) => !gone.has(id));
}

function requireNoOldSpots(gone: Set<string>): void {
  const old = [...gone].find((id) => oldSpotOf({ id }));
  if (old) throw new Error(`Old spot stock ${old} never leaves the world`);
}

export function renewSalvage(world: World): void {
  if (!modeRules(world).looting || world.turn % TIME.workDayTurns !== 0) return;
  for (const o of world.obstacles.filter(isLootSpot)) restockSite(world, spotStock(world, o.id), spotTable(o));
  for (const stock of world.salvage) {
    const old = oldSpotOf(stock);
    if (old) restockSite(world, stock, OLD_TABLES[old.type]);
  }
  turnOverRoadWrecks(world);
  regrowBroken(world);
}

function spotStock(world: World, id: string): SalvageStock {
  const stock = world.salvage.find((entry) => entry.id === id);
  if (!stock) throw new Error(`Spot ${id} has no salvage stock`);
  return stock;
}

export type LootKind = 'road' | 'territory' | 'offRoad' | 'old';

export function lootKindOf(stock: SalvageStock): LootKind | null {
  if (stock.pile) return null;
  if (oldSpotOf(stock)) return 'old';
  const territory = territoryOfStock(stock);
  if (territory) return territory.offRoad ? 'offRoad' : 'territory';
  return isRoadWreck(stock) ? 'road' : null;
}

export function isFixedSpot(stock: SalvageStock): boolean {
  const kind = lootKindOf(stock);
  return kind === 'territory' || kind === 'offRoad' || kind === 'old';
}

export function lootValue(stock: SalvageStock): number {
  const parts = [...stock.parts, ...stock.hidden.parts].filter((p) => !isRelic(p)).reduce((sum, p) => sum + partValue(p), 0);
  const goodsValue = (goods: Record<string, number | undefined>) => Object.entries(goods).reduce((sum, [good, n]) => sum + (n ?? 0) * goodValue(good), 0);
  return parts + goodsValue(stock.goods) + goodsValue(stock.hidden.goods);
}

export function restockShareOf(stock: SalvageStock): number {
  if (oldSpotOf(stock) || territoryOfStock(stock)?.offRoad) return SALVAGE.offRoadRestockShare;
  return SALVAGE.restockShare;
}

function restockSite(world: World, stock: SalvageStock, table: LootTable): void {
  const share = restockShareOf(stock);
  for (const [good, range] of Object.entries({ ...table.goods, parts: table.parts })) refillGood(world, stock, good, range, share);
  for (const kind of ['fuel', 'supplies'] as const) stock.hidden[kind] += refill(world, (stock[kind] ?? 0) + stock.hidden[kind], table[kind], share);
  restockSpare(world, stock, table, share);
  restockRelic(world, stock, table, share);
}

function restockSpare(world: World, stock: SalvageStock, table: LootTable, share: number): void {
  if ([...stock.parts, ...stock.hidden.parts].some((part) => !isRelic(part)) || !chance(world, table.sparePartChance * share)) return;
  stock.hidden.parts.push(fieldSpare(world, table));
}

function restockRelic(world: World, stock: SalvageStock, table: LootTable, share: number): void {
  if (table.relicChance === 0 || relicsIn(stock) > 0 || !chance(world, table.relicChance * share)) return;
  stock.hidden.goods.relics = 1;
}

function relicsIn(stock: SalvageStock): number {
  return (stock.goods.relics ?? 0) + (stock.hidden.goods.relics ?? 0);
}

function refillGood(world: World, stock: SalvageStock, good: string, range: LootRange, share: number): void {
  const hidden = stock.hidden.goods[good] ?? 0;
  stock.hidden.goods[good] = hidden + refill(world, (stock.goods[good] ?? 0) + hidden, range, share);
}

function refill(world: World, current: number, [lo, hi]: LootRange, share: number): number {
  let gain = 0;
  for (let unit = randInt(world, lo, hi); unit > 0; unit--) if (chance(world, share)) gain++;
  return Math.max(current, Math.min(hi, current + gain)) - current;
}

function turnOverRoadWrecks(world: World): void {
  for (const stock of world.salvage.filter(isRoadWreck)) {
    if (hasSalvage(stock)) continue;
    stock.emptySince ??= world.turn;
    if (world.turn - stock.emptySince < SALVAGE.wreckClearDays * TIME.workDayTurns || inPlayerView(world, stock.pos)) continue;
    replaceRoadWreck(world, stock);
  }
}

function replaceRoadWreck(world: World, old: SalvageStock): void {
  removeStocks(world, new Set([old.id]));
  world.obstacles = world.obstacles.filter((o) => o.id !== old.id);
  const spot = findRoadWreckSpot(world, world.obstacles, (pos, r) => !inPlayerView(world, pos) && clearOfVehicles(world, pos, r));
  const id = newId(world, 'wreck');
  if (world.obstacles.some((o) => o.id === id)) throw new Error(`Duplicate road wreck ${id}`);
  world.obstacles = [...world.obstacles, { id, ...spot, kind: 'wreck' }];
  world.salvage.push(rollStock(world, SALVAGE.roadWreck, id, spot.pos, spot.r * RULES.wreckRadiusScale));
}

export function breakProp(world: World, id: string, vehicleId: string, impact: number): void {
  if (!Number.isFinite(impact) || impact < 0) throw new Error(`Bad smash impact ${impact}`);
  const prop = world.obstacles.find((o) => o.id === id);
  if (!prop || !isBreakable(prop)) throw new Error(`No standing breakable prop ${id}`);
  const vehicle = vehicleById(world, vehicleId);
  world.obstacles = world.obstacles.filter((o) => o !== prop);
  world.broken.push({ obstacle: prop, turn: world.turn });
  vehicle.speed *= 1 - BREAKABLE.slowdown;
  const contact = estimateCrashGeometry(vehicle, null, prop.pos).a;
  const lane = contact.lanes[Math.floor(contact.lanes.length / 2)];
  const hitsA = walkLane(world, vehicle, contact.side, lane, { damage: BREAKABLE.damage, pen: RULES.crashPen, blast: false, armorShare: 1 });
  world.events.push({ t: 'collision', a: vehicle.id, b: id, impact, hitsA, hitsB: [] });
}

function regrowBroken(world: World): void {
  const due = world.broken.filter((b) => world.turn - b.turn >= BREAKABLE.regrowDays * TIME.workDayTurns);
  const back = due.filter(({ obstacle }) => canRegrow(world, obstacle));
  if (back.length === 0) return;
  world.broken = world.broken.filter((b) => !back.includes(b));
  world.obstacles = [...world.obstacles, ...back.map((b) => b.obstacle)];
}

function canRegrow(world: World, o: Obstacle): boolean {
  return canVanish(world, o.pos, propReach(o));
}

export function canVanish(world: World, pos: Vec, reach: number): boolean {
  return dist(playerVehicle(world).pos, pos) > grayRadius(world) + reach && clearOfVehicles(world, pos, reach);
}

function inPlayerView(world: World, pos: Vec): boolean {
  return dist(playerVehicle(world).pos, pos) <= grayRadius(world);
}

function clearOfVehicles(world: World, pos: Vec, r: number): boolean {
  return world.vehicles.every((v) => dist(v.pos, pos) > chassisDef(v.chassisId).radius + r);
}

type TruckPickup = Extract<RefitPickup, { from: 'truck' }>;

export function canLootTruck(world: World, looter: Vehicle, target: Vehicle): boolean {
  return modeRules(world).looting && looter.id !== target.id && isKnockedOut(target) && looter.speed <= RULES.parkedSpeed && inTowReach(looter, target);
}

export function takeError(target: Vehicle, item: GridItem): Refusal | null {
  if (item.kind === 'parcel') return { id: 'parcelKept' };
  if (item.kind === 'part' && partDef(item.part.defId).kind === 'core' && isMounted(target.chassisId, item)) return { id: 'builtInStays' };
  const left = getLayoutError(target, target.items.filter((it) => it.id !== item.id));
  return left ? { id: 'emptyRackFirst' } : null;
}

export function lootWork(world: World, looter: Vehicle, fromMount: boolean, placed: GridItem): number {
  const planned = RULES.refitTurnsPerPart * (Number(fromMount) + Number(isMounted(looter.chassisId, placed)));
  const garage = looter.id === world.player.vehicleId && atGarage(world);
  return planned > 0 && !garage ? refitTurns(world, looter, planned) : 0;
}

export function pickupWork(world: World, looter: Vehicle, pickup: RefitPickup, placed: GridItem): number {
  if (pickup.from === 'stock') return lootWork(world, looter, false, placed);
  const target = vehicleById(world, pickup.vehicleId);
  const item = partItemOn(target, pickup.partId);
  if (!item) throw new Error(`No part ${pickup.partId} on ${target.id} to price`);
  return lootWork(world, looter, isMounted(target.chassisId, item), placed);
}

export function takeItem(world: World, looter: Vehicle, target: Vehicle, item: GridItem, to: Spot): void {
  const placed: GridItem = { ...item, id: newId(world, 'i'), ...to };
  const work = lootWork(world, looter, isMounted(target.chassisId, item), placed);
  if (work > 0) return queuePickup(world, looter, target, item, placed.id, to);
  requireIdleRefit(looter);
  const error = takeError(target, item) ?? getLayoutError(looter, [...looter.items, placed]);
  if (error) throw new Refused(error);
  moveNow(world, looter, target, item, placed);
}

function queuePickup(world: World, looter: Vehicle, target: Vehicle, item: GridItem, itemId: string, to: Spot): void {
  if (item.kind !== 'part') throw new Error('Only parts take a refit');
  queueRefit(world, looter, { moves: [], pickup: { from: 'truck', vehicleId: target.id, partId: item.part.id, itemId, to } });
}

function moveNow(world: World, looter: Vehicle, target: Vehicle, item: GridItem, placed: GridItem): void {
  target.items = target.items.filter((it) => it.id !== item.id);
  if (placed.kind === 'good' && looter.id === world.player.vehicleId) addBasis(world, placed.good, heldCrates(world, placed.good), 1, GOODS[placed.good].value);
  looter.items.push(placed);
}

export function takeFromTruck(world: World, targetId: string, itemId: string, to: Spot): World {
  return playerCommand(world, (w) => {
    const me = playerVehicle(w);
    const target = vehicleById(w, targetId);
    if (!canLootTruck(w, me, target)) throw new Error('Park beside a knocked-out truck to loot it');
    requireLootFree(w, me, targetId);
    breakLootWarning(w, me, targetId);
    const item = target.items.find((it) => it.id === itemId);
    if (!item) throw new Error(`No item ${itemId} on ${target.id}`);
    takeItem(w, me, target, item, to);
  });
}

export function truckPickupItem(world: World, looter: Vehicle, pickup: TruckPickup, taken: ReadonlySet<string>): GridItem | Refusal {
  const target = world.vehicles.find((v) => v.id === pickup.vehicleId);
  if (!target || !canLootTruck(world, looter, target)) return { id: 'truckOutOfReach' };
  if (taken.has(pickup.partId)) return { id: 'partQueued' };
  const item = partItemOn(target, pickup.partId);
  if (!item) return { id: 'truckPartGone' };
  return takeError(withoutTaken(target, taken), item) ?? { kind: 'part', id: pickup.itemId, part: item.part, ...pickup.to };
}

function partItemOn(v: Vehicle, partId: string): Extract<GridItem, { kind: 'part' }> | null {
  const item = v.items.find((it) => it.kind === 'part' && it.part.id === partId);
  return item?.kind === 'part' ? item : null;
}

function withoutTaken(target: Vehicle, taken: ReadonlySet<string>): Vehicle {
  return { ...target, items: target.items.filter((it) => it.kind !== 'part' || !taken.has(it.part.id)) };
}

export function finishTruckPickup(world: World, looter: Vehicle, pickup: TruckPickup): void {
  const target = vehicleById(world, pickup.vehicleId);
  const item = target.items.find((it) => it.kind === 'part' && it.part.id === pickup.partId);
  if (item?.kind !== 'part') throw new Error('Truck part disappeared after validation');
  target.items = target.items.filter((it) => it.id !== item.id);
}

export function isLootTarget(world: World, targetId: string): boolean {
  const stock = world.salvage.find((s) => s.id === targetId);
  if (stock) return true;
  const truck = world.vehicles.find((v) => v.id === targetId);
  return truck !== undefined && isKnockedOut(truck);
}

export function looterOf(world: World, targetId: string): Vehicle | null {
  if (!isLootTarget(world, targetId)) return null;
  const working = world.vehicles.find((v) => worksOn(v, targetId)) ?? world.vehicles.find((v) => actsOn(world, v, targetId));
  if (working) return working;
  if (world.salvage.some((s) => s.id === targetId && claimantOf(world, s))) return null;
  return playerHolds(world, targetId);
}

function playerHolds(world: World, targetId: string): Vehicle | null {
  const me = playerVehicle(world);
  return inLootReach(world, me, targetId) && !warnedOffTarget(world, me, targetId) ? me : null;
}

export function lootBlocker(world: World, looter: Vehicle, targetId: string): Vehicle | null {
  const holder = looterOf(world, targetId);
  return holder && holder.id !== looter.id ? holder : null;
}

export function requireLootFree(world: World, looter: Vehicle, targetId: string): void {
  const blocker = lootBlocker(world, looter, targetId);
  if (blocker) throw new Refused(lootBlockedError(world, blocker, targetId));
}

export function lootBlockedError(world: World, blocker: Vehicle, targetId: string): Refusal {
  const stock = world.salvage.find((s) => s.id === targetId);
  if (stock) return { id: 'looting', by: blocker.id, place: salvagePlace(stock) === 'spot' ? 'here' : 'wreck' };
  if (world.vehicles.some((v) => v.id === targetId)) return { id: 'looting', by: blocker.id, place: 'truck' };
  throw new Error(`No loot target ${targetId}`);
}

export function lootClaimedBy(world: World, npc: Vehicle): string | null {
  const ids = [jobTarget(npc), npc.brain?.goals.at(-1)?.targetId ?? null];
  return ids.find((id) => id !== null && looterOf(world, id)?.id === npc.id) ?? null;
}

export function jobTarget(v: Vehicle): string | null {
  const job = v.job;
  if (job?.kind === 'search') return job.stockId;
  const pickup = job?.kind === 'refit' ? job.pickup : null;
  return pickup ? pickupSource(pickup) : null;
}

function pickupSource(pickup: RefitPickup): string {
  return pickup.from === 'stock' ? pickup.stockId : pickup.vehicleId;
}

export function worksOn(v: Vehicle, targetId: string): boolean {
  if (jobTarget(v) === targetId) return true;
  return v.job?.kind === 'refit' && v.job.queue.some((step) => step.pickup !== null && pickupSource(step.pickup) === targetId);
}

function actsOn(world: World, v: Vehicle, targetId: string): boolean {
  const goal = v.brain?.goals.at(-1);
  return goal !== undefined && isLootActOn(goal, targetId) && inLootReach(world, v, targetId);
}

function isLootActOn(goal: NpcActivity, targetId: string): boolean {
  return isStockGoal(goal) && goal.targetId === targetId && goal.phase === 'act';
}

export function inLootReach(world: World, v: Vehicle, targetId: string): boolean {
  const stock = world.salvage.find((s) => s.id === targetId);
  return stock ? canReachSalvage(v, stock) : canLootTruck(world, v, vehicleById(world, targetId));
}

const STOCK_GOALS: readonly NpcActivity['kind'][] = ['loot', 'scavenge', 'claim'];

export function isStockGoal(goal: NpcActivity | null | undefined): goal is NpcActivity {
  return !!goal && STOCK_GOALS.includes(goal.kind);
}

export const CANNOT_HOLD: GoalReason = 'cargoFullLoot';

export const STRIPPED: GoalReason = 'salvageExhausted';

export const CLAIMED: GoalReason = 'claimedWreck';

export function lootTruckTurn(world: World, looter: Vehicle, target: Vehicle): GoalReason | null {
  if (looter.job?.kind === 'refit') return null;
  takeLooseItems(world, looter, target);
  if (inCombat(world, looter)) return 'combatStopsLooting';
  const next = nextInstalled(looter, target);
  if (!next) return target.items.some((it) => takeError(target, it) === null) ? 'cargoFullLoot' : 'nothingToLoot';
  takeItem(world, looter, target, next.item, next.spot);
  return null;
}

function takeLooseItems(world: World, looter: Vehicle, target: Vehicle): void {
  for (const item of target.items.filter((it) => it.kind !== 'parcel' && !isMounted(target.chassisId, it))) {
    const spot = spareSpot(looter, item);
    if (spot) takeItem(world, looter, target, item, spot);
  }
}

export function canTakeFromTruck(looter: Vehicle, target: Vehicle): boolean {
  return target.items.some((it) => takeError(target, it) === null && spareSpot(looter, it) !== null);
}

function nextInstalled(looter: Vehicle, target: Vehicle): { item: GridItem; spot: Spot } | null {
  for (const item of target.items) {
    if (!isMounted(target.chassisId, item) || takeError(target, item)) continue;
    const spot = spareSpot(looter, item);
    if (spot) return { item, spot };
  }
  return null;
}

export function spareSpot(looter: Vehicle, item: GridItem): Spot | null {
  if (itemMass(item) > cargoMassRoom(looter)) return null;
  const avoid = item.kind === 'part' ? mountCellsOf(item.part.defId) : null;
  return findSpot(gridOf(looter), looter.items, { ...item, id: 'probe' }, null, avoid);
}

export type OldPlace = { type: OldPlaceType; centroid: Vec; props: Obstacle[] };
export type OldSpotPick = { propId: string; type: OldPlaceType; pos: Vec; reach: number };

const BUILDINGS: readonly PropKind[] = ['house', 'ruin', 'silo', 'waterTower', 'gasStation'];
const TOWERS: readonly PropKind[] = ['silo', 'waterTower'];
const BOAT_LOOKS: readonly PropKind[] = ['fishingBoat', 'riverBarge', 'skiff'];
const RING_DIRECTIONS = 24;
const RING_PAST = 2;

export const MAX_RADIUS = Math.max(...Object.values(CHASSIS).map((c) => c.radius));
const OLD_SPOTS = (DRAFT?.oldSpots ?? OLD_SPOTS_FILE) as { mapHash: string; picks: OldSpotPick[] };

export function oldPlaces(baked: readonly Obstacle[]): OldPlace[] {
  const candidates = baked.filter((o) => o.kind === 'landmark' && territoryAt(o.pos) === null && clearOfSites(icarusAtlas(), o.pos, o.r));
  const buildings = linked(candidates.filter((o) => o.kind === 'landmark' && BUILDINGS.includes(o.look)), OLD_PLACES.buildingGap);
  const tanks = linked(candidates.filter((o) => o.kind === 'landmark' && o.look === 'tank'), OLD_PLACES.tankGap);
  const boats = linked(candidates.filter((o) => o.kind === 'landmark' && BOAT_LOOKS.includes(o.look)), OLD_PLACES.boatGap);
  const pods = linked(candidates.filter((o) => o.kind === 'landmark' && o.look === 'shipCache'), OLD_PLACES.wreckageGap);
  return [...buildings.map((props) => place(buildingType(props), props)), ...tanks.map((props) => place('hulks', props)), ...boats.map((props) => place('boats', props)), ...pods.map((props) => place('wreckage', props))];
}

function buildingType(props: Obstacle[]): OldPlaceType {
  if (props.some((o) => o.kind === 'landmark' && TOWERS.includes(o.look))) return 'homestead';
  return props.length > 1 ? 'hamlet' : 'lookout';
}

function place(type: OldPlaceType, props: Obstacle[]): OldPlace {
  const centroid = { x: props.reduce((s, o) => s + o.pos.x, 0) / props.length, y: props.reduce((s, o) => s + o.pos.y, 0) / props.length };
  return { type, centroid, props };
}

function linked(props: Obstacle[], gap: number): Obstacle[][] {
  const groupOf = props.map((_, i) => i);
  const root = (i: number): number => (groupOf[i] === i ? i : (groupOf[i] = root(groupOf[i])));
  for (let i = 0; i < props.length; i++)
    for (let j = i + 1; j < props.length; j++) if (dist(props[i].pos, props[j].pos) <= gap) groupOf[root(j)] = root(i);
  const groups = new Map<number, Obstacle[]>();
  props.forEach((o, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), o]));
  return [...groups.values()];
}

export function oldSpotPicks(map: { hash: string; terrain: { atlas: AtlasKey } }): OldSpotPick[] {
  if (!atlasOf(map.terrain).oldSpots) return [];
  if (OLD_SPOTS.mapHash !== map.hash) throw new Error(`Old spots were picked for map ${OLD_SPOTS.mapHash}, not ${map.hash}. Run npm run old-spots.`);
  return OLD_SPOTS.picks;
}

export function makeOldSpotPicks(map: BakedMap): OldSpotPick[] {
  const baked = mapObstacles(map);
  const layer = navLayer(map.terrain, baked, MAX_RADIUS);
  return oldPlaces(baked).flatMap((p) => {
    const key = [Math.round(p.centroid.x), Math.round(p.centroid.y)];
    if (hashRandom(map.seed, OLD_PLACES.seedOffset, ...key) >= OLD_PLACES.chance[p.type]) return [];
    const spot = placeSpot(map, layer, p);
    return spot ? [{ propId: spot.id, type: p.type, pos: { ...spot.pos }, reach: propReach(spot) }] : [];
  });
}

export function placeSpot(map: BakedMap, layer: NavLayer, p: OldPlace): Obstacle | null {
  const order = [...p.props].sort((a, b) => propHash(map, a) - propHash(map, b));
  return order.find((o) => offRoad(o) && reachable(layer, o, REGION.navigation.reachClimb)) ?? null;
}

export function propHash(map: BakedMap, o: Obstacle): number {
  return hashRandom(map.seed, OLD_PLACES.seedOffset, Math.round(o.pos.x * 16), Math.round(o.pos.y * 16), 1);
}

export function offRoad(o: Obstacle): boolean {
  return ROAD_INDEX.nearestWithin(o.pos.x, o.pos.y, REGION.roadWidth / 2 + OLD_PLACES.roadGap + propReach(o)) === Infinity;
}

export function reachable(layer: NavLayer, o: Obstacle, climb: number): boolean {
  return standPoint(layer, o, climb) !== null;
}

export function standPoint(layer: NavLayer, o: Obstacle, climb: number): Vec | null {
  const road = startComponent(layer, cellAt(layer, nearestRoadPoint(o.pos)));
  if (road === 0) return null;
  const need = climbNeed(layer);
  const steps = Math.floor(climb / REGION.navigation.climbStep + 1e-9);
  const ring = propReach(o) + layer.radius + CLEARANCE;
  const inReach = (propReach(o) + ECONOMY.useRange) * ECONOMY.interactionScale;
  for (let k = 0; k < RING_DIRECTIONS; k++) {
    const angle = (k / RING_DIRECTIONS) * 2 * Math.PI;
    for (let past = 0; past <= RING_PAST; past++) {
      const at = { x: o.pos.x + Math.cos(angle) * (ring + past), y: o.pos.y + Math.sin(angle) * (ring + past) };
      const cell = cellAt(layer, at);
      if (dist(centreOf(layer, cell), o.pos) <= inReach && componentOf(layer, cell) === road && need[cell] <= steps) return centreOf(layer, cell);
    }
  }
  return null;
}

function cellAt(layer: NavLayer, p: Vec): number {
  const x = clamp(Math.floor(p.x / CELL), 0, layer.n - 1);
  const y = clamp(Math.floor(p.y / CELL), 0, layer.n - 1);
  return y * layer.n + x;
}

function centreOf(layer: NavLayer, cell: number): Vec {
  return { x: ((cell % layer.n) + 0.5) * CELL, y: (Math.floor(cell / layer.n) + 0.5) * CELL };
}

export function nearestRoadPoint(p: Vec): Vec {
  let best = { x: Infinity, y: Infinity };
  for (const road of REGION.roads)
    for (let i = 1; i < road.length; i++) {
      const q = closestOnSegment(p, road[i - 1], road[i]);
      if (dist(p, q) < dist(p, best)) best = q;
    }
  return best;
}

function closestOnSegment(p: Vec, a: Vec, b: Vec): Vec {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1);
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export function oldStockId(pick: Pick<OldSpotPick, 'type' | 'propId'>): string {
  return `old-${pick.type}-${pick.propId}`;
}

export function oldSpotOf(stock: { id: string }): { type: OldPlaceType; propId: string } | null {
  if (!stock.id.startsWith('old-')) return null;
  const rest = stock.id.slice('old-'.length);
  const type = OLD_PLACE_TYPES.find((t) => rest.startsWith(`${t}-`));
  if (!type) throw new Error(`Stock ${stock.id} names no old place type`);
  return { type, propId: rest.slice(type.length + 1) };
}

export function oldSpotsNear(world: World, pos: Vec, range: number): OldSpotPick[] {
  return oldSpotPicks({ hash: world.mapHash, terrain: world.terrain }).filter((p) => dist(p.pos, pos) <= range);
}

const meanOf = ([lo, hi]: LootRange): number => (lo + hi) / 2;

export function meanLootValue(table: LootTable): number {
  const goods = Object.entries(table.goods).reduce((sum, [good, range]) => sum + meanOf(range) * GOODS[good].value, 0);
  const parts = meanOf(table.parts) * GOODS.parts.value;
  return goods + parts + table.relicChance * GOODS.relics.value + meanOf(table.fuel) * ECONOMY.supplyPrice.fuel + meanOf(table.supplies) * ECONOMY.supplyPrice.supplies;
}
