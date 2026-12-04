import { NPCS } from '../data/npcs';
import { REGION } from '../data/region';
import { addGoods } from '../sim/inventory';
import { addVehicle, npcBrain } from '../sim/testkit';
import type { Vehicle, World } from '../sim/types';
import { isFree } from '../sim/spawn';
import { vehicleStats } from '../sim/stats';
import { dist, type Vec } from '../sim/vec';
import { cloneWorld, endTurn, setMoveOrder } from '../sim/world';
import { standardWorld } from '../test/world-cache';
import { buildDrive, freeDrive, type Drive } from './drive';
import { physicsMove } from './turn';

export type Meeting = { impacts: number[]; arrivedIn: number | null };

type Bump = { a: string; b: string; impact: number };

const MEETING_TURNS = 14;
const OVERTAKE_GAP = 6;
const START_SEARCH = 40;
const MIN_BACK = 6;
const CLEAR_OF_TOWN = 45;

function turn(w: World, d: Drive, bumps: Bump[]): { w: World; d: Drive } {
  let next: Drive | null = null;
  const after = endTurn(w, physicsMove(d, (r) => {
    next = r.next;
    bumps.push(...r.crashes);
  }));
  freeDrive(d);
  after.player.call = null;
  return { w: after, d: next! };
}

function tradingWorld(): { w: World; traderId: string } {
  const w = standardWorld(8);
  w.vehicles = w.vehicles.filter((v) => v.faction === 'player');
  for (const id of Object.keys(NPCS)) w.spawnTimer[id] = Number.MAX_SAFE_INTEGER;
  const [bowl, nose] = REGION.towns;
  const trader = addVehicle(w, 'independent', 'hauler', ['mg', 'stockEngine'], { x: bowl.pos.x + bowl.radius + 2, y: bowl.pos.y });
  trader.brain = npcBrain('trader', trader.pos, ['trader']);
  addGoods(w, trader, 'scrap', 1);
  trader.brain.goals = [{ kind: 'sell', targetId: nose.id, destination: { ...nose.pos }, phase: 'travel', reason: 'deliverCargo' }];
  return { w, traderId: trader.id };
}

let warmed: { w: World; traderId: string } | null = null;

function underwayWorld(): { w: World; traderId: string } {
  if (!warmed) {
    const bumps: Bump[] = [];
    let { w, traderId } = tradingWorld();
    let d = buildDrive(w);
    for (let i = 0; i < 30 && !underway(w.vehicles.find((v) => v.id === traderId)!); i++) ({ w, d } = turn(w, d, bumps));
    freeDrive(d);
    warmed = { w, traderId };
  }
  return { w: cloneWorld(warmed.w), traderId: warmed.traderId };
}

function underway(trader: Vehicle): boolean {
  const [bowl] = REGION.towns;
  return trader.speed >= 3 && dist(trader.pos, bowl.pos) > bowl.radius + CLEAR_OF_TOWN;
}

function clearAlong(w: World, me: Vehicle, from: Vec, heading: number, length: number, radius: number): boolean {
  for (let d = radius; d <= length; d += radius) {
    if (!isFree(w, { x: from.x + Math.cos(heading) * d, y: from.y + Math.sin(heading) * d }, radius, me.id)) return false;
  }
  return true;
}

function freeStart(w: World, me: Vehicle, ahead: Vec, dir: number, back: number, speed: number): Vec {
  const radius = vehicleStats(w, me).radius;
  for (let step = 0; step <= START_SEARCH * 2; step++) {
    const extra = (step % 2 === 0 ? step / 2 : -(step + 1) / 2) * 0.5;
    if (back + extra < MIN_BACK) continue;
    const pos = { x: ahead.x + Math.cos(dir) * (back + extra), y: ahead.y + Math.sin(dir) * (back + extra) };
    if (isFree(w, pos, radius, me.id) && clearAlong(w, me, pos, dir + Math.PI, speed, radius)) return pos;
  }
  throw new Error(`No clear run-up for the player on the line ${back} tiles from ${ahead.x.toFixed(1)}, ${ahead.y.toFixed(1)}`);
}

export function meet(angle: number, speed: number, seconds: number): Meeting {
  const bumps: Bump[] = [];
  let { w, traderId } = underwayWorld();
  let d: Drive;
  const traderOf = () => w.vehicles.find((v) => v.id === traderId)!;
  const playerOf = () => w.vehicles.find((v) => v.faction === 'player')!;
  const t = traderOf();
  const ahead = { x: t.pos.x + Math.cos(t.heading) * seconds * t.speed, y: t.pos.y + Math.sin(t.heading) * seconds * t.speed };
  const dir = t.heading + Math.PI + angle;
  const me = playerOf();
  t.brain!.noticed[`preySeen:${me.id}`] = w.turn;
  me.pos = freeStart(w, me, ahead, dir, speed * seconds + (angle === 0 ? t.speed * seconds + OVERTAKE_GAP : 0), speed);
  me.heading = dir + Math.PI;
  me.speed = speed;
  d = buildDrive(w);
  const dest = { x: ahead.x - Math.cos(dir) * 10, y: ahead.y - Math.sin(dir) * 10 };
  w = setMoveOrder(w, { kind: 'through', dest });
  bumps.length = 0;
  let arrivedIn: number | null = null;
  for (let i = 1; i <= MEETING_TURNS && arrivedIn === null; i++) {
    ({ w, d } = turn(w, d, bumps));
    if (!playerOf().order) arrivedIn = i;
  }
  freeDrive(d);
  const pair = [playerOf().id, traderId];
  return { impacts: bumps.filter((c) => pair.includes(c.a) && pair.includes(c.b)).map((c) => c.impact), arrivedIn };
}

export type HeadOn = Meeting & { stalls: number };

const HEAD_ON_GAP = 30;
const STALL_FAR = 8;
const STALL_STEP = 0.5;

export function meetHeadOn(lane: number, speed: number): HeadOn {
  const bumps: Bump[] = [];
  let { w, traderId } = underwayWorld();
  let d: Drive;
  const traderOf = () => w.vehicles.find((v) => v.id === traderId)!;
  const playerOf = () => w.vehicles.find((v) => v.faction === 'player')!;
  const t = traderOf();
  const side = { x: t.pos.x - Math.sin(t.heading) * lane, y: t.pos.y + Math.cos(t.heading) * lane };
  const me = playerOf();
  me.pos = freeStart(w, me, side, t.heading, HEAD_ON_GAP, speed);
  me.heading = t.heading + Math.PI;
  me.speed = speed;
  d = buildDrive(w);
  const dest = { x: t.pos.x - Math.cos(t.heading) * 10, y: t.pos.y - Math.sin(t.heading) * 10 };
  w = setMoveOrder(w, { kind: 'through', dest });
  bumps.length = 0;
  let arrivedIn: number | null = null;
  let stalls = 0;
  for (let i = 1; i <= MEETING_TURNS && arrivedIn === null; i++) {
    const from = { ...playerOf().pos };
    const apart = Math.hypot(traderOf().pos.x - from.x, traderOf().pos.y - from.y);
    ({ w, d } = turn(w, d, bumps));
    const moved = Math.hypot(playerOf().pos.x - from.x, playerOf().pos.y - from.y);
    if (apart > STALL_FAR && moved < STALL_STEP && playerOf().order) stalls++;
    if (!playerOf().order) arrivedIn = i;
  }
  freeDrive(d);
  const pair = [playerOf().id, traderId];
  return { impacts: bumps.filter((c) => pair.includes(c.a) && pair.includes(c.b)).map((c) => c.impact), arrivedIn, stalls };
}

export type Overtake = { passedIn: number | null; impacts: number[]; slowTurns: number };

const OVERTAKE_CLEAR_OF_TOWN = 60;
const HAULER_GAP = 7;
const SCOUT_BACK = 14;
const OVERTAKE_TURNS = 25;
const HAULER_LOAD = 1000;
const HAULER_ROUTE_REACH = 150;

function onHaulerRoad(hauler: Vehicle): Vec {
  const points = hauler.brain?.farRoute?.points ?? [];
  const far = points.find((p) => dist(p, hauler.pos) >= HAULER_ROUTE_REACH);
  if (!far) throw new Error('The hauler has no far route to share');
  return { ...far };
}

export function overtake(haulers: number): Overtake {
  const bumps: Bump[] = [];
  const w0 = standardWorld(25);
  w0.vehicles = w0.vehicles.filter((v) => v.faction === 'player');
  for (const id of Object.keys(NPCS)) w0.spawnTimer[id] = Number.MAX_SAFE_INTEGER;
  const [bowl, nose] = REGION.towns;
  const ids = Array.from({ length: haulers }, () => {
    const hauler = addVehicle(w0, 'independent', 'van', ['mg', 'stockEngine'], { x: bowl.pos.x + bowl.radius + 2, y: bowl.pos.y });
    hauler.brain = npcBrain('trader', hauler.pos, ['trader']);
    addGoods(w0, hauler, 'scrap', HAULER_LOAD);
    hauler.brain.goals = [{ kind: 'sell', targetId: nose.id, destination: { ...nose.pos }, phase: 'travel', reason: 'deliverCargo' }];
    return hauler.id;
  });
  let w = w0;
  let d = buildDrive(w);
  const haulerOf = (id: string) => w.vehicles.find((v) => v.id === id)!;
  const playerOf = () => w.vehicles.find((v) => v.faction === 'player')!;
  for (let i = 0; i < 40 && !(haulerOf(ids[0]).speed >= 2 && dist(haulerOf(ids[0]).pos, bowl.pos) > bowl.radius + OVERTAKE_CLEAR_OF_TOWN); i++) ({ w, d } = turn(w, d, bumps));
  freeDrive(d);
  const lead = haulerOf(ids[0]);
  const rear = haulerOf(ids.at(-1)!);
  rear.pos = { x: lead.pos.x - Math.cos(lead.heading) * HAULER_GAP, y: lead.pos.y - Math.sin(lead.heading) * HAULER_GAP };
  rear.heading = lead.heading;
  rear.speed = lead.speed;
  const me = playerOf();
  me.pos = { x: rear.pos.x - Math.cos(rear.heading) * SCOUT_BACK, y: rear.pos.y - Math.sin(rear.heading) * SCOUT_BACK };
  me.heading = rear.heading;
  me.speed = 3;
  d = buildDrive(w);
  w = setMoveOrder(w, { kind: 'through', dest: onHaulerRoad(lead) });
  bumps.length = 0;
  const ahead = (id: string) => {
    const h = haulerOf(id);
    const p = playerOf();
    return (p.pos.x - h.pos.x) * Math.cos(h.heading) + (p.pos.y - h.pos.y) * Math.sin(h.heading) > 0;
  };
  let passedIn: number | null = null;
  let swerved = false;
  let slowTurns = 0;
  for (let i = 1; i <= OVERTAKE_TURNS && passedIn === null; i++) {
    ({ w, d } = turn(w, d, bumps));
    const p = playerOf();
    const h = haulerOf(ids[0]);
    swerved ||= !!p.yieldsTo;
    if (swerved && p.speed < Math.min(...ids.map((id) => haulerOf(id).speed))) slowTurns++;
    if (ids.every(ahead)) passedIn = i;
  }
  freeDrive(d);
  const pair = [playerOf().id, ...ids];
  return { passedIn, impacts: bumps.filter((c) => pair.includes(c.a) && pair.includes(c.b)).map((c) => c.impact), slowTurns };
}
