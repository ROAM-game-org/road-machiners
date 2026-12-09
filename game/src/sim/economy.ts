
import { chassisDef, isTruckPaint, PAINT, samePaint, TOWN_CHASSIS, type TruckPaint } from "../data/chassis";
import { npcRepairReserve } from "./repair";
import { ECONOMY, GOODS } from "../data/goods";
import { SHOPS, shopDef } from "../data/market";
import { SERVICE_GOOD } from "../data/market";
import { UNITS } from "../data/units";
import { partDef } from "../data/parts";
import { RULES } from "../data/rules";
import { NPC_UPKEEP } from "../data/npcs";
import { REGION } from "../data/region";
import { CONDITION } from "../data/wear";
import { fitStores, getResources } from "./resources";
import { isJunk, isRelic, maxHp, partValue, rebuildJunk, restorePart, scrapPatchPart, scrapValue, wearFactor } from "./wear";
import { playerTrucks, playerVehicle, vehicleById } from "./damage";
import { inFeud } from "./combat";
import { meetGoal } from "./npc-activities";
import { addState, endState, stateOf } from "./states";
import { inTowReach } from "./tow";
import { addCoreParts } from "./factory";
import { practice, skillEffect, vehicleHasPerk } from "./progress";
import { addStockPart, goodPrice, goodRate, goodStock, lotPrice, moveStock, onOrder, recordTrade, requireShop, requireSpareGoods, requireTraded, shopAt, shopNear, shopState, shopTrades, siteOf, stockForSale, takeStockPart } from "./market";
import { affordableUnits, chargeM, fairM, payoutM, requireWholeM } from "./money";
import { canUseSite, requireTown, townAt } from "./sites";
import { reachedOutpostAt } from "./chaos-highway";
import { corePart, coreParts, freeCells, goodsCount, mountedParts } from "./grid";
import { addGoods, cargoRoom, keepInStorage, mountPart, removeGoods, spareParts, stowParcel, tradedSpares, stowPart, type ParcelItem } from "./inventory";
import type { NpcState, PartInstance, Refusal, ShopMoneyKind, Vehicle, World } from "./types";
import { cloneWorld, playerCommand, Refused } from "./world";
import { tankLeaks } from "./supplies";
import { fuelCap, isStranded, isWorking, suppliesCap } from "./stats";
import { modeRules } from './settings';
import { isOutlaw } from "./relations";
import { straighten, stillTrail } from './rig';
import { heldCrates, storeSwapOverflow } from './goods-store';

export type Supply = "fuel" | "supplies";

export function requireVehicleTown(
  world: World,
  vehicle: Vehicle,
  townId: string,
): void {
  const town = REGION.towns.find((t) => t.id === townId);
  if (!town || !canUseSite(vehicle.pos, town))
    throw new Error("Not at a gate of the requested town");
  if (
    vehicle.id !== world.player.vehicleId &&
    vehicle.speed > RULES.parkedSpeed
  )
    throw new Error("Stop before using town services");
}

export function requireVehicleShop(world: World, vehicle: Vehicle, shopId: string): void {
  if (!canUseSite(vehicle.pos, siteOf(shopId)))
    throw new Error(`Not at a gate of ${shopId}`);
  if (vehicle.id !== world.player.vehicleId && vehicle.speed > RULES.parkedSpeed)
    throw new Error("Stop before trading");
}

export function getTradePrice(
  world: World,
  vehicle: Vehicle,
  shopId: string,
  good: string,
  direction: "buy" | "sell",
): number {
  const margin =
    vehicle.id === world.player.vehicleId ? spread(world) : ECONOMY.spread;
  return goodPrice(shopId, shopState(world, shopId), good, direction, margin);
}

export function getTradeRate(
  world: World,
  vehicle: Vehicle,
  shopId: string,
  good: string,
  direction: "buy" | "sell",
): number {
  const margin =
    vehicle.id === world.player.vehicleId ? spread(world) : ECONOMY.spread;
  return goodRate(shopId, shopState(world, shopId), good, direction, margin);
}

export function getLotTradePrice(
  world: World,
  vehicle: Vehicle,
  shopId: string,
  good: string,
  count: number,
  direction: "buy" | "sell",
): number {
  const margin =
    vehicle.id === world.player.vehicleId ? spread(world) : ECONOMY.spread;
  return lotPrice(shopId, shopState(world, shopId), good, direction, margin, count);
}

export function tradeGoods(
  world: World,
  vehicle: Vehicle,
  shopId: string,
  good: string,
  count: number,
  direction: "buy" | "sell",
): void {
  requireVehicleShop(world, vehicle, shopId);
  if (!GOODS[good] || !Number.isInteger(count) || count <= 0)
    throw new Error(`Bad trade ${count} ${good}`);
  if (!shopTrades(shopId, good)) throw new Error(`${shopId} does not trade ${good}`);
  if (direction === "buy") requireStock(world, shopId, good, count);
  const total = getLotTradePrice(world, vehicle, shopId, good, count, direction);
  if (direction === "buy") buyGoods(world, vehicle, shopId, good, count, total);
  else sellGoods(world, vehicle, shopId, good, count, total);
}

function requireStock(world: World, shopId: string, good: string, count: number): void {
  if (onOrder(world, shopId, good)) throw new Refused({ id: "onOrder" });
  if (count > goodStock(shopState(world, shopId), good)) throw new Refused({ id: "noStock" });
}

function buyGoods(world: World, vehicle: Vehicle, shopId: string, good: string, count: number, total: number): void {
  const resources = getResources(world, vehicle);
  if (resources.money < total) throw new Refused({ id: "noMoney" });
  if (cargoRoom(vehicle) < count) throw new Refused({ id: "noCargoRoom" });
  if (vehicle.id === world.player.vehicleId) noteCostBasis(world, good, total / count, count);
  const added = addGoods(world, vehicle, good, count);
  if (added !== count) throw new Error("Cargo capacity invariant failed");
  shopMoney(world, vehicle, -total, "cargoBuy");
  recordTrade(shopId, shopState(world, shopId), good, count, "buy");
}

export function noteCostBasis(world: World, good: string, price: number, count: number): void {
  const held = heldCrates(world, good);
  world.player.costBasis[good] = ((world.player.costBasis[good] ?? 0) * held + price * count) / (held + count);
}

function sellGoods(world: World, vehicle: Vehicle, shopId: string, good: string, count: number, total: number): void {
  const held = goodsCount(vehicle)[good] ?? 0;
  if (count > held) throw new Error(`Cannot sell ${count} ${good}, holding ${held}`);
  requireSpareGoods(world, vehicle, good, count);
  removeGoods(vehicle, good, count);
  settleCargoSale(world, vehicle, shopId, good, count, total);
}

export function settleCargoSale(world: World, vehicle: Vehicle, shopId: string, good: string, count: number, total: number): void {
  shopMoney(world, vehicle, total, "cargoSale");
  if (vehicle.id === world.player.vehicleId) practiceSale(world, shopId, good, total / count, count);
  recordTrade(shopId, shopState(world, shopId), good, count, "sell");
}

export function affordableBuyCount(
  world: World,
  vehicle: Vehicle,
  shopId: string,
  good: string,
  cap: number,
  budget: number,
): number {
  const stock = stockForSale(world, shopId, good);
  if (stock === 0) return 0;
  const unitPrice = getTradeRate(world, vehicle, shopId, good, "buy");
  let count = Math.max(0, Math.min(cap, stock, affordableUnits(budget, unitPrice)));
  while (count > 0 && getLotTradePrice(world, vehicle, shopId, good, count, "buy") > budget) count--;
  return count;
}

function practiceSale(world: World, buyer: string, good: string, price: number, count: number): void {
  const profit = (price - (world.player.costBasis[good] ?? 0)) * count;
  if (profit > 0) practice(world, "profit", profit, null, `${buyer}:${good}`);
}

function isCamp(buyerId: string): boolean {
  return REGION.locations.find((l) => l.id === buyerId)?.kind === "camp";
}

function goodsSoldAt(vehicle: Vehicle, buyerId: string, retainedParts: number): [string, number][] {
  const traded = isCamp(buyerId) ? null : shopDef(buyerId).goods;
  return Object.entries(goodsCount(vehicle))
    .map(([good, count]): [string, number] => [good, good === "parts" ? Math.max(0, count - retainedParts) : count])
    .filter(([good, count]) => count > 0 && (traded === null || traded.includes(good)));
}

export function sellsAnythingAt(vehicle: Vehicle, buyerId: string, retainedParts: number): boolean {
  return goodsSoldAt(vehicle, buyerId, retainedParts).length > 0 || tradedSpares(vehicle).length > 0;
}

export function sellVehicleCargo(
  world: World,
  vehicle: Vehicle,
  shopId: string,
  retainedParts: number,
): void {
  requireVehicleShop(world, vehicle, shopId);
  for (const [good, count] of goodsSoldAt(vehicle, shopId, retainedParts)) tradeGoods(world, vehicle, shopId, good, count, "sell");
  const spares = tradedSpares(vehicle);
  for (const part of spares) {
    shopMoney(world, vehicle, partTradePrice(world, vehicle, part, "sell"), "partSale");
    addStockPart(shopState(world, shopId), part);
  }
  vehicle.items = vehicle.items.filter((item) => item.kind !== "part" || !spares.includes(item.part));
}

export function serviceVehicle(
  world: World,
  vehicle: Vehicle,
  townId: string,
  retainedParts: number,
): void {
  requireVehicleTown(world, vehicle, townId);
  sellVehicleCargo(world, vehicle, townId, retainedParts);
  refuelAndRepair(world, vehicle, townId);
  restockRepairParts(world, vehicle, townId, retainedParts);
}

export function restockRepairParts(world: World, vehicle: Vehicle, shopId: string, reserve: number): void {
  if (!shopTrades(shopId, "parts")) return;
  const missing = reserve - (goodsCount(vehicle).parts ?? 0);
  if (missing <= 0) return;
  const budget = getResources(world, vehicle).money - getUpkeepReserve(vehicle);
  const count = affordableBuyCount(world, vehicle, shopId, "parts", Math.min(missing, cargoRoom(vehicle)), budget);
  if (count > 0) tradeGoods(world, vehicle, shopId, "parts", count, "buy");
}

const BASE_ROAD_MARGIN = ECONOMY.spread + ECONOMY.roadSpread;

export function campGoodPrice(good: string, count = 1): number {
  return roadGoodLot(good, BASE_ROAD_MARGIN, "sell", count);
}

export function campPartPrice(part: PartInstance): number {
  return partPriceAt(part, BASE_ROAD_MARGIN, "sell");
}

export function roadGoodAsk(good: string, count = 1): number {
  return roadGoodLot(good, BASE_ROAD_MARGIN, "buy", count);
}

export function roadPartAsk(part: PartInstance): number {
  return partPriceAt(part, BASE_ROAD_MARGIN, "buy");
}

function requireCampService(vehicle: Vehicle, campId: string): void {
  const camp = REGION.locations.find((l) => l.id === campId);
  if (camp?.kind !== "camp" || !canUseSite(vehicle.pos, camp))
    throw new Error("Not at a gate of the requested camp");
  if (!isOutlaw(vehicle.faction))
    throw new Error("Only raiders use camp services");
  if (vehicle.speed > RULES.parkedSpeed)
    throw new Error("Stop before using camp services");
}

export function sellAtCamp(world: World, vehicle: Vehicle, campId: string, retainedParts: number): void {
  requireCampService(vehicle, campId);
  for (const [good, count] of goodsSoldAt(vehicle, campId, retainedParts)) {
    removeGoods(vehicle, good, count);
    shopMoney(world, vehicle, campGoodPrice(good, count), "campSale");
  }
  const spares = tradedSpares(vehicle);
  for (const part of spares) shopMoney(world, vehicle, campPartPrice(part), "campSale");
  vehicle.items = vehicle.items.filter((item) => item.kind !== "part" || !spares.includes(item.part));
}

export function serviceAtCamp(
  world: World,
  vehicle: Vehicle,
  campId: string,
  retainedParts: number,
): void {
  sellAtCamp(world, vehicle, campId, retainedParts);
  refuelAndRepair(world, vehicle, null);
}

export function cargoSaleValue(world: World, vehicle: Vehicle, buyerId: string): number {
  const camp = isCamp(buyerId);
  return Object.entries(goodsCount(vehicle)).reduce((sum, [good, count]) => {
    if (camp) return sum + campGoodPrice(good, count);
    return sum + (shopDef(buyerId).goods.includes(good) ? getLotTradePrice(world, vehicle, buyerId, good, count, "sell") : 0);
  }, 0);
}

export function serviceAtStall(
  world: World,
  vehicle: Vehicle,
  shopId: string,
  retainedParts: number,
): void {
  if (shopDef(shopId).kind !== "stall") throw new Error(`${shopId} is no stall`);
  if (isOutlaw(vehicle.faction)) throw new Error("Only non-raiders use stall services");
  sellVehicleCargo(world, vehicle, shopId, retainedParts);
  refuelAndRepair(world, vehicle, shopId);
  restockRepairParts(world, vehicle, shopId, retainedParts);
}

function refuelAndRepair(world: World, vehicle: Vehicle, shopId: string | null): void {
  topUp(world, vehicle, ['supplies', 'fuel'], shopId);
  if (getResources(world, vehicle).money < 0) return;
  const parts = repairableParts(vehicle);
  repairWithin(world, vehicle, parts.filter(isWorkPart), 0);
  repairWithin(world, vehicle, parts.filter((part) => !isWorkPart(part)), getUpkeepReserve(vehicle));
}

const WORK_PART_KINDS: readonly string[] = ['core', 'engine', 'weapon'];

function isWorkPart(part: PartInstance): boolean {
  return WORK_PART_KINDS.includes(partDef(part.defId).kind);
}

function repairWithin(world: World, vehicle: Vehicle, parts: readonly PartInstance[], kept: number): void {
  const resources = getResources(world, vehicle);
  for (const part of parts) {
    const unitCost = (ECONOMY.repairShare * partValue(part)) / maxHp(part);
    const budget = Math.max(0, resources.money - kept);
    const hp = Math.min(maxHp(part) - part.hp, affordableUnits(budget, unitCost));
    restorePart(part, part.hp + hp);
    shopMoney(world, vehicle, -chargeM(hp * unitCost), "repair");
  }
}

export function getUpkeepReserve(vehicle: Vehicle): number {
  return (fuelCap(vehicle) * ECONOMY.supplyPrice.fuel + suppliesCap(vehicle) * ECONOMY.supplyPrice.supplies) * NPC_UPKEEP.reserveLoads;
}

export function buyFuel(world: World, vehicle: Vehicle, siteId: string): void {
  topUp(world, vehicle, ['fuel'], siteId in SHOPS ? siteId : null);
}

export function fuelRoomAt(world: World, vehicle: Vehicle, siteId: string): number {
  return siteId in SHOPS ? serviceRoom(world, siteId, 'fuel', vehicle) : supplyRoom(world, 'fuel', vehicle);
}

function topUp(world: World, vehicle: Vehicle, kinds: readonly Supply[], shopId: string | null): void {
  const resources = getResources(world, vehicle);
  if (resources.money < 0) return;
  for (const kind of kinds) {
    const room = shopId === null ? supplyRoom(world, kind, vehicle) : serviceRoom(world, shopId, kind, vehicle);
    const count = fillableUnits(resources.money, room, ECONOMY.supplyPrice[kind]);
    if (count <= 0) continue;
    if (shopId !== null) drawService(world, shopId, kind, count);
    pourSupply(resources, vehicle, kind, count, supplyRoom(world, kind, vehicle));
    shopMoney(world, vehicle, -supplyCharge(kind, count), kind);
  }
}

export function serviceUnitsPerCrate(kind: Supply): number {
  return Math.floor(GOODS[SERVICE_GOOD[kind]].value / ECONOMY.supplyPrice[kind]);
}

function serviceStock(world: World, shopId: string, kind: Supply): number {
  const state = shopState(world, shopId);
  return (state.opened[kind] ?? 0) + goodStock(state, SERVICE_GOOD[kind]) * serviceUnitsPerCrate(kind);
}

export function rationing(world: World, shopId: string, kind: Supply): boolean {
  return serviceStock(world, shopId, kind) < ECONOMY.unitPrecision;
}

export function rationRoom(world: World, kind: Supply, truck: Vehicle): number {
  const cap = kind === 'fuel' ? fuelCap(truck) : suppliesCap(truck);
  return tankRoom(cap * RULES.scrapPatch, getResources(world, truck)[kind], kind);
}

export function serviceRoom(world: World, shopId: string, kind: Supply, truck: Vehicle = playerVehicle(world)): number {
  return Math.min(supplyRoom(world, kind, truck), Math.max(serviceStock(world, shopId, kind), rationRoom(world, kind, truck)));
}

function drawService(world: World, shopId: string, kind: Supply, units: number): void {
  const state = shopState(world, shopId);
  const fromStock = Math.min(units, serviceStock(world, shopId, kind));
  const opened = state.opened[kind] ?? 0;
  const fromCrates = Math.max(0, fromStock - opened);
  const crates = Math.ceil(fromCrates / serviceUnitsPerCrate(kind));
  if (crates > 0) moveStock(state, shopId, SERVICE_GOOD[kind], -crates, 'service');
  const left = opened + crates * serviceUnitsPerCrate(kind) - fromStock;
  state.opened[kind] = Math.round(left / ECONOMY.unitPrecision) * ECONOMY.unitPrecision;
}

export function scrapPatch(world: World): void {
  if (!modeRules(world).rescue) return;
  const shopId = patchShopNeeded(world);
  if (!shopId) return;
  const me = playerVehicle(world);
  const noEngine = mountedParts(me, 'engine').length === 0;
  const engine = noEngine ? shelfEngine(world, shopId) : null;
  if (noEngine && (!engine || holdsLooseEngine(world, me))) return;
  if (canPayFix(world, me, shopId, engine)) return;
  if (engine) fitEngineOnCredit(world, me, shopId, engine);
  const stranded = isStranded(world, me);
  if (stranded) for (const part of driveParts(me)) scrapPatchPart(part, RULES.scrapPatch);
  const fuel = scrapFuel(world, me);
  if (stranded || fuel > 0) world.events.push({ t: 'scrapPatch', fuel });
}

function shelfEngine(world: World, shopId: string): PartInstance | null {
  const engines = shopState(world, shopId).stock.filter((p) => partDef(p.defId).kind === 'engine');
  const me = playerVehicle(world);
  const price = (p: PartInstance) => partTradePrice(world, me, p, 'buy');
  return engines.reduce<PartInstance | null>((best, p) => (best && price(best) <= price(p) ? best : p), null);
}

export function needsTownEngine(world: World, v: Vehicle): boolean {
  return mountedParts(v, 'engine').length === 0 && !holdsLooseEngine(world, v);
}

function holdsLooseEngine(world: World, v: Vehicle): boolean {
  return [...spareParts(v), ...world.player.storage].some((p) => partDef(p.defId).kind === 'engine');
}

function fitEngineOnCredit(world: World, me: Vehicle, shopId: string, engine: PartInstance): void {
  if (partDef(engine.defId).kind !== 'engine') throw new Error(`${engine.defId} is not an engine`);
  const price = partTradePrice(world, me, engine, 'buy');
  const part = takeStockPart(shopState(world, shopId), engine.id);
  if (!mountPart(world, me, part)) receiveBoughtPart(world, part);
  shopMoney(world, me, -price, 'partCredit');
  world.events.push({ t: 'engineCredit', part: part.defId });
}

export function scrapFuelNeed(world: World, v: Vehicle): number {
  const cap = fuelCap(v);
  const fuel = getResources(world, v).fuel;
  return fuel <= cap * RULES.lowFuelThreshold ? Math.max(0, cap * RULES.scrapPatch - fuel) : 0;
}

export function scrapFuel(world: World, v: Vehicle): number {
  const fuel = scrapFuelNeed(world, v);
  if (fuel > 0 && tankLeaks(v)) scrapPatchPart(corePart(v, 'tank'), RULES.scrapPatch);
  getResources(world, v).fuel += fuel;
  return fuel;
}

export function enterTown(world: World): World {
  return playerCommand(world, (w) => {
    if (!shopAt(w)) throw new Error('Not at a shop gate');
    if (w.player.townPatched || !modeRules(w).rescue) return;
    w.player.townPatched = true;
    const worn = criticalParts(playerVehicle(w)).filter((part) => !isJunk(part) && part.hp < Math.ceil(maxHp(part) * RULES.townPatch));
    for (const part of worn) scrapPatchPart(part, RULES.townPatch);
    if (worn.length > 0) w.events.push({ t: 'townPatch' });
  });
}

function criticalParts(v: Vehicle): PartInstance[] {
  return [...driveParts(v), corePart(v, 'cab')];
}

function patchShopNeeded(world: World): string | null {
  const me = playerVehicle(world);
  if (world.player.state !== 'active') return null;
  if (!isStranded(world, me) && scrapFuelNeed(world, me) === 0) return null;
  return shopNear(world);
}

function canPayFix(world: World, v: Vehicle, shopId: string, engine: PartInstance | null): boolean {
  const broken = driveParts(v).filter((p) => !isWorking(p));
  if (broken.some((p) => isJunk(p) && !canRebuild(world, p))) return false;
  const repairs = broken.reduce((sum, p) => sum + partRepairCost(world, p), 0);
  const engineCost = engine ? partTradePrice(world, v, engine, 'buy') : 0;
  const cost = repairs + engineCost + supplyCharge('fuel', Math.ceil(scrapFuelNeed(world, v)));
  return world.player.money + saleValue(world, v, shopId) >= cost;
}

function driveParts(v: Vehicle): PartInstance[] {
  const engine = mountedParts(v, 'engine').slice(0, 1);
  return [...engine, corePart(v, 'transmission'), ...coreParts(v, 'wheel'), corePart(v, 'tank')];
}

function saleValue(world: World, v: Vehicle, shopId: string): number {
  const shop = shopDef(shopId);
  const goods = Object.entries(goodsCount(v))
    .filter(([good, count]) => count > 0 && shop.goods.includes(good))
    .reduce((sum, [good, count]) => sum + getLotTradePrice(world, v, shopId, good, count, 'sell'), 0);
  const engine = mountedParts(v, 'engine')[0];
  const mounted = mountedParts(v).filter((p) => p !== engine && partDef(p.defId).kind !== 'core');
  const parts = [...mounted, ...tradedSpares(v), ...world.player.storage.filter((p) => !isRelic(p))];
  return goods + parts.reduce((sum, p) => sum + partTradePrice(world, v, p, 'sell'), 0);
}

export function spread(world: World): number {
  return Math.max(
    0,
    ECONOMY.spread - skillEffect(world, playerVehicle(world), "social", "priceSpread"),
  );
}

export function buyPrice(world: World, shopId: string, good: string): number {
  return getTradePrice(world, playerVehicle(world), shopId, good, "buy");
}

export function sellPrice(world: World, shopId: string, good: string): number {
  return getTradePrice(world, playerVehicle(world), shopId, good, "sell");
}

function repairMult(world: World): number {
  return Math.max(
    0,
    1 - skillEffect(world, playerVehicle(world), "machining", "repair"),
  );
}

export function pay(world: World, amount: number): void {
  requireWholeM(amount, 'pay');
  if (world.player.money < 0 || amount > world.player.money) throw new Refused({ id: 'noMoney' });
  world.player.money -= amount;
}

export function buyGood(world: World, good: string, n: number): World {
  return playerCommand(world, (w) => {
    const shopId = requireShop(w);
    requireTraded(shopId, good);
    tradeGoods(w, playerVehicle(w), shopId, good, n, "buy");
  });
}

export function sellGood(world: World, good: string, n: number): World {
  return playerCommand(world, (w) => {
    const shopId = requireShop(w);
    requireTraded(shopId, good);
    tradeGoods(w, playerVehicle(w), shopId, good, n, "sell");
  });
}

export function supplyRoom(world: World, kind: Supply, truck: Vehicle = playerVehicle(world)): number {
  const cap = kind === 'fuel' ? fuelCap(truck) : suppliesCap(truck);
  return tankRoom(cap, getResources(world, truck)[kind], kind);
}

export function tankRoom(cap: number, held: number, kind: Supply): number {
  const room = cap - held;
  return room > ECONOMY.fullSlack[kind] ? room : 0;
}

export function requireSupplyCount(n: number, room: number): void {
  if (!(n > 0 && n <= room && (Number.isInteger(n) || n === room))) throw new Error(`Cannot buy ${n}`);
}

export function fillableUnits(money: number, room: number, unitPrice: number): number {
  if (room <= 0) return 0;
  if (chargeM(room * unitPrice) <= money) return room;
  return Math.min(Math.floor(room), affordableUnits(money, unitPrice));
}

export function pourSupply(resources: Record<Supply, number>, truck: Vehicle, kind: Supply, n: number, room: number): void {
  if (n > room) throw new Error(`Cannot pour ${n} into room ${room}`);
  const cap = kind === 'fuel' ? fuelCap(truck) : suppliesCap(truck);
  resources[kind] = n === room ? cap : resources[kind] + n;
}

export function buySupply(world: World, kind: Supply, n: number): World {
  return playerCommand(world, (w) => {
    const shopId = requireShop(w);
    if (!shopDef(shopId).supplies.includes(kind))
      throw new Error(`${shopId} does not sell ${kind}`);
    const room = serviceRoom(w, shopId, kind);
    requireSupplyCount(n, room);
    pay(w, supplyCharge(kind, n));
    drawService(w, shopId, kind, n);
    pourSupply(w.player, playerVehicle(w), kind, n, supplyRoom(w, kind));
  });
}

export function partRepairCost(world: World, part: PartInstance): number {
  if (isJunk(part)) {
    if (!canRebuild(world, part))
      throw new Error(`${part.defId} is junk and cannot be rebuilt`);
    return partRepairCost(world, { ...part, wear: CONDITION.maxWear, hp: 0 });
  }
  const missingShare = 1 - part.hp / maxHp(part);
  return chargeM(
    ECONOMY.repairShare * partValue(part) * missingShare * repairMult(world),
  );
}

export function repairPart(world: World, partId: string): World {
  return playerCommand(world, (w) => {
    requireShop(w);
    const part = allParts(playerVehicle(w)).find((p) => p.id === partId);
    if (!part) throw new Error(`No truck part ${partId}`);
    pay(w, partRepairCost(w, part));
    garageRepair(part);
  });
}

export function canRebuild(world: World, part: PartInstance): boolean {
  return (townAt(world) !== null || reachedOutpostAt(world) !== null) && isJunk(part) && !part.rebuilt && vehicleHasPerk(world, playerVehicle(world), "rebuild");
}

export function garageRepair(part: PartInstance): void {
  if (isJunk(part)) rebuildJunk(part);
  else restorePart(part, maxHp(part));
}

function repairParts(world: World, pick: (w: World, v: Vehicle) => PartInstance[]): World {
  return playerCommand(world, (w) => {
    requireShop(w);
    const parts = pick(w, playerVehicle(w));
    pay(w, costOf(w, parts));
    for (const p of parts) garageRepair(p);
  });
}

export function repairAll(world: World): World {
  return repairParts(world, garageParts);
}

export function repairBasics(world: World): World {
  return repairParts(world, basicParts);
}

export function repairDrive(world: World): World {
  return repairParts(world, brokenDriveParts);
}

export function partTradePrice(world: World, vehicle: Vehicle, part: PartInstance, direction: 'buy' | 'sell'): number {
  return partPriceAt(part, playerTrucks(world).includes(vehicle) ? spread(world) : ECONOMY.spread, direction);
}

export function truckPartPrice(world: World, part: PartInstance, direction: 'buy' | 'sell'): number {
  return partPriceAt(part, roadSpread(world), direction);
}

function partPriceAt(part: PartInstance, margin: number, direction: 'buy' | 'sell'): number {
  const pressured = partValue(part) * (part.hp / maxHp(part));
  const floor = fairM(scrapValue(part));
  const buy = Math.max(floor + 1, chargeM(pressured * (1 + margin)));
  if (direction === 'buy') return buy;
  return Math.max(floor, Math.min(buy - 1, payoutM(pressured * (1 - margin))));
}

export function partSellPrice(part: PartInstance): number {
  return Math.max(
    fairM(scrapValue(part)),
    fairM(partValue(part) * (part.hp / maxHp(part)) * (1 - ECONOMY.spread)),
  );
}

export function buyStockPart(world: World, partId: string): World {
  return playerCommand(world, (w) => {
    const shopId = requireShop(w);
    const part = takeStockPart(shopState(w, shopId), partId);
    pay(w, partTradePrice(w, playerVehicle(w), part, "buy"));
    receiveBoughtPart(w, part);
  });
}

export function receiveBoughtPart(world: World, part: PartInstance): void {
  keepInStorage(world, part);
}

export function sellPart(world: World, partId: string): World {
  return playerCommand(world, (w) => {
    const shopId = requireShop(w);
    const part = takeSellablePart(w, partId);
    const price = partTradePrice(w, playerVehicle(w), part, "sell");
    requireWholeM(price, 'sellPart');
    w.player.money += price;
    addStockPart(shopState(w, shopId), part);
  });
}

export function takeSellablePart(world: World, partId: string, me: Vehicle = playerVehicle(world)): PartInstance {
  const spare = tradedSpares(me).find((p) => p.id === partId);
  if (spare) {
    me.items = me.items.filter((it) => it.kind !== "part" || it.part.id !== partId);
    return spare;
  }
  const i = world.player.storage.findIndex((p) => p.id === partId && !isRelic(p));
  if (i < 0) throw new Error(`No sellable part ${partId} here`);
  return world.player.storage.splice(i, 1)[0];
}

export function chassisTradeIn(world: World): number {
  const me = playerVehicle(world);
  const core = mountedParts(me, "core");
  const health =
    core.reduce((a, p) => a + p.hp / maxHp(p), 0) / core.length;
  const meanWear = core.reduce((a, p) => a + p.wear, 0) / core.length;
  return payoutM(
    chassisDef(me.chassisId).value *
      (1 - spread(world)) *
      health *
      wearFactor(meanWear),
  );
}

function costOf(world: World, parts: PartInstance[]): number {
  return parts.reduce((a, p) => a + partRepairCost(world, p), 0);
}

export function repairCost(world: World, truck: Vehicle = playerVehicle(world)): number {
  return costOf(world, garageParts(world, truck));
}

export function basicsRepairCost(world: World, truck: Vehicle = playerVehicle(world)): number {
  return costOf(world, basicParts(world, truck));
}

export function allParts(v: Vehicle): PartInstance[] {
  return v.items.flatMap((it) => (it.kind === "part" ? [it.part] : []));
}

function repairableParts(v: Vehicle): PartInstance[] {
  return allParts(v).filter((p) => !isJunk(p));
}

export function garageParts(world: World, v: Vehicle): PartInstance[] {
  return allParts(v).filter((p) => !isJunk(p) || canRebuild(world, p));
}

export function basicParts(world: World, v: Vehicle): PartInstance[] {
  return garageParts(world, v).filter((p) => ["core", "engine"].includes(partDef(p.defId).kind));
}

function brokenDriveParts(world: World, v: Vehicle): PartInstance[] {
  return driveParts(v).filter((p) => !isWorking(p) && (!isJunk(p) || canRebuild(world, p)));
}

export function driveRepairCost(world: World): number {
  return costOf(world, brokenDriveParts(world, playerVehicle(world)));
}

function payChassisCost(world: World, chassisId: string): void {
  const cost = chassisPrice(world, chassisId);
  if (cost >= 0) pay(world, cost);
  else {
    requireWholeM(cost, 'payChassisCost');
    world.player.money -= cost;
  }
}

export function garageChassis(townId: string): readonly string[] {
  const lineup = TOWN_CHASSIS[townId];
  if (!lineup) throw new Error(`No garage lineup for ${townId}`);
  return lineup;
}

export function buyChassis(world: World, chassisId: string): World {
  return playerCommand(world, (w) => {
    const town = requireTown(w);
    if (!garageChassis(town.id).includes(chassisId))
      throw new Error(`${chassisId} is not for sale at ${town.id}`);
    swapChassis(w, chassisId);
  });
}

export function paintPrice(world: World): number {
  return fairM(PAINT.share * chassisDef(playerVehicle(world).chassisId).value);
}

export function repaint(world: World, paint: TruckPaint): World {
  return playerCommand(world, (w) => {
    requireTown(w);
    applyPaint(w, paint);
  });
}

export function applyPaint(world: World, paint: TruckPaint): void {
  if (!isTruckPaint(paint)) throw new Error(`No paint ${JSON.stringify(paint)}`);
  if (samePaint(world.player.paint, paint)) throw new Error(`The truck is already in ${JSON.stringify(paint)}`);
  pay(world, paintPrice(world));
  world.player.paint = { body: paint.body, cab: paint.cab, gear: paint.gear };
}

export function swapChassis(world: World, chassisId: string): void {
  const me = playerVehicle(world);
  if (me.chassisId === chassisId)
    throw new Error("You already drive this chassis");
  payChassisCost(world, chassisId);
  const mounted = new Set(mountedParts(me).map((p) => p.id));
  const goods = goodsCount(me);
  const parts = movableParts(me);
  const parcels = me.items.filter((it): it is ParcelItem => it.kind === "parcel");
  me.chassisId = chassisId;
  straighten(me);
  me.trail = stillTrail(me);
  me.items = [];
  addCoreParts(world, me);
  for (const part of parts) placeSwappedPart(world, me, part, mounted.has(part.id));
  restowParcels(me, parcels);
  for (const [good, n] of Object.entries(goods)) {
    const placed = addGoods(world, me, good, n);
    if (placed < n) storeSwapOverflow(world, me, good, n - placed);
  }
  me.weaponOrders = {};
  fitStores(world, me);
}

function restowParcels(v: Vehicle, parcels: ParcelItem[]): void {
  for (const parcel of parcels) {
    if (!stowParcel(v, parcel)) throw new Refused({ id: "noCargoRoom" });
  }
}

function movableParts(v: Vehicle): PartInstance[] {
  const parts = v.items.flatMap((it) => (it.kind === "part" && partDef(it.part.defId).kind !== "core" ? [it.part] : []));
  const isRack = (p: PartInstance) => Number(partDef(p.defId).kind === "cargo");
  return parts.sort((a, b) => isRack(b) - isRack(a));
}

const SWAP_KEEPS: ReadonlySet<string> = new Set(['engine', 'cargo', 'store']);

function placeSwappedPart(world: World, v: Vehicle, part: PartInstance, wasMounted: boolean): void {
  if (!SWAP_KEEPS.has(partDef(part.defId).kind)) return keepInStorage(world, part);
  const placed = (wasMounted && mountPart(world, v, part)) || stowPart(world, v, part);
  if (!placed) keepInStorage(world, part);
}

export function chassisPrice(world: World, chassisId: string): number {
  return chargeM(chassisDef(chassisId).value) - chassisTradeIn(world);
}

export function chassisSwapRefusal(world: World, chassisId: string): Refusal | null {
  try {
    swapChassis(cloneWorld(world), chassisId);
    return null;
  } catch (err) {
    if (err instanceof Refused) return err.refusal;
    throw err;
  }
}

function isParked(v: Vehicle): boolean {
  return v.speed <= RULES.parkedSpeed;
}

export function tradeWith(world: World, npc: Vehicle): NpcState | null {
  return stateOf(world, "trade", npc.id, world.player.vehicleId);
}

export function startTrade(world: World, npc: Vehicle): void {
  addState(world, "trade", npc.id, world.player.vehicleId, { kind: "none" });
  meetGoal(world, npc, playerVehicle(world), "pullOver");
}

export function inMeetingReach(world: World, s: NpcState): boolean {
  return inTowReach(vehicleById(world, s.holder), vehicleById(world, s.other));
}

export function isMeeting(world: World, s: NpcState): boolean {
  return isParked(vehicleById(world, s.holder)) && isParked(vehicleById(world, s.other)) && inMeetingReach(world, s);
}

export function checkTrade(world: World, s: NpcState): "broken" | null {
  const npc = world.vehicles.find((v) => v.id === s.holder);
  const me = world.vehicles.find((v) => v.id === s.other);
  return npc && me && inFeud(world, npc, me) ? "broken" : null;
}

export function playerTrades(world: World): NpcState[] {
  return world.states.filter((x) => x.kind === "trade" && x.other === world.player.vehicleId);
}

export function canTradeWith(world: World, npcId: string): boolean {
  const s = playerTrades(world).find((x) => x.holder === npcId);
  return s !== undefined && isMeeting(world, s);
}

export function tradeReady(world: World): Vehicle | null {
  const s = world.states.find((x) => x.kind === "trade" && x.other === world.player.vehicleId && isMeeting(world, x));
  return s ? vehicleById(world, s.holder) : null;
}

function requireMeeting(world: World, npcId: string): { npc: Vehicle; state: NpcState } {
  const npc = vehicleById(world, npcId);
  const state = tradeWith(world, npc);
  if (!state) throw new Error(`No trade agreed with ${npc.id}`);
  if (!isMeeting(world, state)) throw new Error("Both trucks must be parked side by side");
  return { npc, state };
}

export function endTrade(world: World, npcId: string): World {
  return playerCommand(world, (w) => endState(w, requireMeeting(w, npcId).state, "fulfilled"));
}

function roadSpread(world: World): number {
  return spread(world) + ECONOMY.roadSpread;
}

export function truckGoodPrice(world: World, good: string, direction: "buy" | "sell", count = 1): number {
  return roadGoodLot(good, roadSpread(world), direction, count);
}

function roadGoodLot(good: string, margin: number, direction: "buy" | "sell", count: number): number {
  const def = GOODS[good];
  if (!def) throw new Error(`Unknown good ${good}`);
  const buy = Math.max(1, chargeM(count * def.value * (1 + margin)));
  return direction === "buy" ? buy : Math.max(0, Math.min(buy - 1, payoutM(count * def.value * (1 - margin))));
}

export function truckSupplyRate(world: World, kind: Supply): number {
  return ECONOMY.supplyPrice[kind] * (1 + roadSpread(world));
}

export function truckSupplyPrice(world: World, kind: Supply, count = 1): number {
  return chargeM(count * truckSupplyRate(world, kind));
}

export function supplyCharge(kind: Supply, count: number): number {
  return chargeM(count * ECONOMY.supplyPrice[kind]);
}

export function truckSupplyForSale(npc: Vehicle, kind: Supply): number {
  const cap = kind === 'fuel' ? fuelCap(npc) : suppliesCap(npc);
  const held = npc.resources![kind];
  return Math.max(0, Math.floor(held - cap * NPC_UPKEEP.tradeReserve));
}

export function truckGoodsForSale(npc: Vehicle, good: string): number {
  const held = goodsCount(npc)[good] ?? 0;
  return good === "parts" ? Math.max(0, held - npcRepairReserve(npc)) : held;
}

function requireCount(n: number): void {
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Bad trade count ${n}`);
}

export function transfer(world: World, payer: Vehicle, payee: Vehicle, amount: number): void {
  requireWholeM(amount, `transfer from ${payer.id}`);
  const from = getResources(world, payer);
  const short = from.money < 0 || from.money < amount;
  if (short && payer.id === world.player.vehicleId) throw new Refused({ id: 'noMoney' });
  if (short) throw new Error(`${payer.id} cannot pay that much`);
  from.money -= amount;
  getResources(world, payee).money += amount;
  world.events.push({ t: 'transfer', from: payer.id, to: payee.id, amount });
}

export function shopMoney(world: World, vehicle: Vehicle, amount: number, kind: ShopMoneyKind): void {
  requireWholeM(amount, `${vehicle.id} ${kind}`);
  if (amount === 0) return;
  getResources(world, vehicle).money += amount;
  world.events.push({ t: 'shopMoney', vehicle: vehicle.id, amount, kind });
}

export function buyTruckGood(world: World, npcId: string, good: string, n: number): World {
  return playerCommand(world, (w) => {
    const { npc } = requireMeeting(w, npcId);
    const me = playerVehicle(w);
    requireCount(n);
    if (truckGoodsForSale(npc, good) < n) throw new Error(`${npc.id} will not sell ${n} ${good}`);
    if (freeCells(me) < n) throw new Refused({ id: "noCargoRoom" });
    const total = truckGoodPrice(w, good, "buy", n);
    transfer(w, me, npc, total);
    noteCostBasis(w, good, total / n, n);
    removeGoods(npc, good, n);
    if (addGoods(w, me, good, n) !== n) throw new Error("Cargo capacity invariant failed");
  });
}

export function sellTruckGood(world: World, npcId: string, good: string, n: number): World {
  return playerCommand(world, (w) => {
    const { npc } = requireMeeting(w, npcId);
    const me = playerVehicle(w);
    requireCount(n);
    if ((goodsCount(me)[good] ?? 0) < n) throw new Error(`Cannot sell ${n} ${good}`);
    requireSpareGoods(w, me, good, n);
    if (cargoRoom(npc) < n) throw new Refused({ id: 'theyHaveNoRoom' });
    const total = truckGoodPrice(w, good, "sell", n);
    transfer(w, npc, me, total);
    removeGoods(me, good, n);
    if (addGoods(w, npc, good, n) !== n) throw new Error("Cargo capacity invariant failed");
    practiceSale(w, npc.id, good, total / n, n);
  });
}

function takeSpare(v: Vehicle, partId: string): PartInstance {
  const part = tradedSpares(v).find((p) => p.id === partId);
  if (!part) throw new Error(`${v.id} has no spare part ${partId}`);
  v.items = v.items.filter((it) => it.kind !== "part" || it.part.id !== partId);
  return part;
}

export function buyTruckPart(world: World, npcId: string, partId: string): World {
  return playerCommand(world, (w) => {
    const { npc } = requireMeeting(w, npcId);
    const me = playerVehicle(w);
    const part = takeSpare(npc, partId);
    transfer(w, me, npc, truckPartPrice(w, part, "buy"));
    if (!stowPart(w, me, part)) throw new Refused({ id: 'noCargoRoom' });
  });
}

export function sellTruckPart(world: World, npcId: string, partId: string): World {
  return playerCommand(world, (w) => {
    const { npc } = requireMeeting(w, npcId);
    const me = playerVehicle(w);
    const part = takeSpare(me, partId);
    transfer(w, npc, me, truckPartPrice(w, part, "sell"));
    if (!stowPart(w, npc, part)) throw new Refused({ id: 'theyHaveNoRoom' });
  });
}

export function buyTruckSupply(world: World, npcId: string, kind: Supply, n: number): World {
  return playerCommand(world, (w) => {
    const { npc } = requireMeeting(w, npcId);
    const room = supplyRoom(w, kind);
    if (n > room) throw new Refused({ id: 'noSupplyRoom' });
    requireSupplyCount(n, room);
    if (n > truckSupplyForSale(npc, kind)) throw new Error(`${npc.id} will not sell that much ${kind}`);
    transfer(w, playerVehicle(w), npc, truckSupplyPrice(w, kind, n));
    npc.resources![kind] -= n;
    pourSupply(w.player, playerVehicle(w), kind, n, room);
  });
}
