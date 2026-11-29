
import type { NpcFactionId, StateKindId } from '../sim/types';
import { CREW, HIRE, NPC_UPKEEP, ROAD_KIT_PARTS } from './npc-behavior';
import { RULES } from './rules';
import { START_KITS } from './start';
import { SUNWARD } from './sunward';
import { BOUNTY } from './market';
import { CRATE_MASS } from './goods';
import { MAP_SPREAD } from './region';

declare const __TRAFFIC__: string;

function trafficSetting(): string {
  if (typeof __TRAFFIC__ === 'string') return __TRAFFIC__;
  return (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TRAFFIC ?? '';
}

const DEFAULT_TRAFFIC = 0.6;

function trafficDensity(raw: string): number {
  if (raw === '') return DEFAULT_TRAFFIC;
  const density = Number(raw);
  if (!Number.isFinite(density) || density <= 0) throw new Error(`TRAFFIC must be a road traffic density above 0, got ${raw}`);
  return density;
}

export const TRAFFIC_DENSITY = trafficDensity(trafficSetting());

function roadCap(cap: number): number {
  return Math.max(1, Math.round(cap * MAP_SPREAD * TRAFFIC_DENSITY));
}

export const NPC_RESOURCES = {
  money: 333,
  fuel: START_KITS.standard.fuel,
  supplies: START_KITS.standard.supplies,
};

export type TraitId = 'trader' | 'scavenger' | 'raider' | 'scumbag' | 'coward' | 'lawman' | 'courier' | 'roamer' | 'vulture' | 'supplier' | 'guard' | 'merc' | 'brave' | 'cultist' | 'marshal';

export type Weighted<T> = { value: T; weight: number };
export type Load = { kg: number; cells: number };
export type CargoRoll = { good: string; count: number };
export type SpareTable = { pool: Weighted<string | null>[]; count: Weighted<number>[] };
export type GearLevel = 'poor' | 'light' | 'standard' | 'heavy' | 'loaded';
export const GEAR_LEVEL_IDS: readonly GearLevel[] = ['poor', 'light', 'standard', 'heavy', 'loaded'];
export type NpcLoadoutTable = {
  armed: boolean;
  levels: Weighted<GearLevel>[];
  chassis: Weighted<string>[];
  priorities: LoadoutPriorities;
  cargoPart: Weighted<string | null>[];
  goods: Weighted<CargoRoll | null>[];
  spares: SpareTable | null;
  haul: Load;
  minSpeed: number;
  minPickup: number;
  repairParts: number;
};

export type LoadoutPriorities = { speed: number; firepower: number; armor: number; cargo: number };
export const PRIORITY_TOP = 3;
export const SPEED_SHARE = { low: 0.4, high: 0.6 };

export const MIN_NPC_SPEED = RULES.limpSpeed * 2;
export const CHASE_SPEED = 3.9;
export const CHASE_PICKUP = 0.5;
export const NO_PICKUP_FLOOR = 0;

export const GEAR_DRAWS = 3;
export const GEAR_WHIM = 0.1;
export const GUN_SPOT_PICKS = 3;

export const GEAR_SCORE = { armorQualityScale: 28, armorCurvePower: 2, gunSaturation: 2, gunCurvePower: 0.5, speedWeight: 0.75, cargoCurvePower: 2, minOpenArcShare: 0.5 };

const GOOD_WEAR: Weighted<number>[] = [{ value: 2, weight: 1 }, { value: 3, weight: 3 }, { value: 4, weight: 12 }];

export const GEAR_LEVELS: Record<GearLevel, { money: number; wear: Weighted<number>[]; cargo: number }> = {
  poor: { money: 1856, wear: [{ value: 3, weight: 1 }, { value: 4, weight: 15 }], cargo: 0.5 },
  light: { money: 2178, wear: GOOD_WEAR, cargo: 0.75 },
  standard: { money: 2572, wear: GOOD_WEAR, cargo: 1 },
  heavy: { money: 3151, wear: GOOD_WEAR, cargo: 1 },
  loaded: { money: 4210, wear: GOOD_WEAR, cargo: 1.5 },
};

const TRADER_SPARES: SpareTable = {
  pool: [
    { value: null, weight: 3 },
    { value: "mg", weight: 2 },
    { value: "shotgun", weight: 1 },
    { value: "longRifle", weight: 1 },
    { value: "scrapPanels", weight: 2 },
    { value: "flatFour", weight: 1 },
    { value: "rack", weight: 1 },
    { value: "spareTire", weight: 2 },
  ],
  count: [
    { value: 0, weight: 2 },
    { value: 1, weight: 4 },
    { value: 2, weight: 3 },
    { value: 3, weight: 1 },
  ],
};

export type SpawnPlace = { kind: 'camp' } | { kind: 'town' } | { kind: 'sites'; ids: string[] } | { kind: 'escort'; of: string } | { kind: 'hollow' };

export type Allegiance =
  | { kind: 'site'; fallback: NpcFactionId }
  | { kind: 'leader'; fallback: NpcFactionId }
  | { kind: 'fixed'; faction: NpcFactionId }
  | { kind: 'town' };

export type NpcTemplate = {
  id: string;
  allegiance: Allegiance;
  traits: TraitId[];
  extraTraits: { trait: TraitId; chance: number }[];
  loadout: NpcLoadoutTable;
  aggroRange: number;
  fightStyle: 'hold' | 'circle';
  money: number;
  cap: number;
  pairs: boolean;
  interval: number;
  spawn: SpawnPlace;
};

const NO_GOODS: Weighted<CargoRoll | null>[] = [{ value: null, weight: 1 }];
const MOSTLY_NO_CARGO_PART: Weighted<string | null>[] = [
  { value: null, weight: 6 },
  { value: "rack", weight: 1 },
];

const LOADOUTS: Record<string, NpcLoadoutTable> = {
  outrider: {
    armed: true,
    levels: [{ value: "light", weight: 2 }, { value: "standard", weight: 4 }, { value: "heavy", weight: 2 }, { value: "loaded", weight: 1 }],
    chassis: [
      { value: "buggy", weight: 6 },
      { value: "courier", weight: 3 },
      { value: "scout", weight: 3 },
      { value: "van", weight: 1 },
      { value: "jeep", weight: 3 }, { value: "niva", weight: 1 },
    ],
    priorities: { speed: 3, firepower: 3, armor: 3, cargo: 1 },
    cargoPart: [
      { value: null, weight: 6 },
      { value: "panniers", weight: 2 },
      { value: "rack", weight: 1 },
    ],
    goods: [
      { value: null, weight: 4 },
      { value: { good: "scrap", count: 1 }, weight: 4 },
      { value: { good: "textiles", count: 2 }, weight: 2 },
      { value: { good: "electronics", count: 1 }, weight: 1 },
    ],
    haul: { kg: 200, cells: 3 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  gunwagon: {
    armed: true,
    levels: [{ value: "standard", weight: 2 }, { value: "heavy", weight: 3 }, { value: "loaded", weight: 1.5 }],
    chassis: [
      { value: "wagon", weight: 6 },
      { value: "carrier", weight: 2 },
      { value: "hauler", weight: 2 },
      { value: "loader", weight: 1 },
    ],
    priorities: { speed: 0.1, firepower: 3, armor: 3, cargo: 0 },
    cargoPart: [
      { value: null, weight: 6 },
      { value: "rack", weight: 3 },
    ],
    goods: [
      { value: null, weight: 3 },
      { value: { good: "scrap", count: 3 }, weight: 4 },
      { value: { good: "tools", count: 2 }, weight: 2 },
      { value: { good: "batteries", count: 2 }, weight: 2 },
      { value: { good: "electronics", count: 2 }, weight: 1 },
    ],
    haul: { kg: 400, cells: 5 },
    minSpeed: CHASE_SPEED,
    minPickup: CHASE_PICKUP,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  trader: {
    armed: false,
    levels: [{ value: "poor", weight: 1 }, { value: "light", weight: 3 }, { value: "standard", weight: 3 }, { value: "heavy", weight: 1 }],
    chassis: [
      { value: "hauler", weight: 6 },
      { value: "longbed", weight: 3 },
      { value: "van", weight: 4 },
      { value: "tractor", weight: 1 },
      { value: "scout", weight: 2 },
      { value: "courier", weight: 1 },
      { value: "bus", weight: 2 }, { value: "bukhanka", weight: 2 },
      { value: "sorokonoga", weight: 1 },
    ],
    priorities: { speed: 1, firepower: 1, armor: 3, cargo: 3 },
    cargoPart: [
      { value: null, weight: 1 },
      { value: "haulingRack", weight: 11 },
      { value: "rack", weight: 4 },
    ],
    goods: NO_GOODS,
    haul: { kg: CRATE_MASS, cells: 1 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: ROAD_KIT_PARTS,
    spares: TRADER_SPARES,
  },
  scavenger: {
    armed: false,
    levels: [{ value: "poor", weight: 2 }, { value: "light", weight: 4 }, { value: "standard", weight: 2 }, { value: "heavy", weight: 1 }],
    chassis: [
      { value: "scout", weight: 6 },
      { value: "van", weight: 3 },
      { value: "courier", weight: 2 },
      { value: "buggy", weight: 2 },
      { value: "hauler", weight: 1 },
      { value: "jeep", weight: 2 }, { value: "niva", weight: 2 }, { value: "bukhanka", weight: 1 },
    ],
    priorities: { speed: 1, firepower: 1, armor: 3, cargo: 3 },
    cargoPart: [
      { value: null, weight: 1 },
      { value: "rack", weight: 8 },
      { value: "panniers", weight: 4 },
      { value: "haulingRack", weight: 1 },
    ],
    goods: [
      { value: null, weight: 2 },
      { value: { good: "scrap", count: 3 }, weight: 6 },
      { value: { good: "tools", count: 1 }, weight: 2 },
      { value: { good: "batteries", count: 1 }, weight: 2 },
      { value: { good: "electronics", count: 1 }, weight: 1 },
    ],
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: ROAD_KIT_PARTS,
    spares: null,
  },
  bowlPatrol: {
    armed: true,
    levels: [{ value: "standard", weight: 3 }, { value: "heavy", weight: 4 }, { value: "loaded", weight: 1 }],
    chassis: [
      { value: "tractor", weight: 5 },
      { value: "hauler", weight: 4 },
      { value: "loader", weight: 2 },
    ],
    priorities: { speed: 0.1, firepower: 3, armor: 3, cargo: 0 },
    cargoPart: MOSTLY_NO_CARGO_PART,
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: CHASE_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  nosePatrol: {
    armed: true,
    levels: [{ value: "standard", weight: 3 }, { value: "heavy", weight: 4 }, { value: "loaded", weight: 1 }],
    chassis: [
      { value: "wagon", weight: 5 },
      { value: "carrier", weight: 4 },
    ],
    priorities: { speed: 0.1, firepower: 3, armor: 3, cargo: 0 },
    cargoPart: MOSTLY_NO_CARGO_PART,
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: CHASE_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  marshal: {
    armed: true,
    levels: [{ value: "loaded", weight: 1 }],
    chassis: [
      { value: "lincoln", weight: 3 },
      { value: "jeep", weight: 1 },
    ],
    priorities: { speed: 3, firepower: 2, armor: 3, cargo: 0 },
    cargoPart: [{ value: null, weight: 1 }],
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  courier: {
    armed: false,
    levels: [{ value: "poor", weight: 3 }, { value: "light", weight: 4 }, { value: "standard", weight: 2 }],
    chassis: [
      { value: "courier", weight: 5 },
      { value: "buggy", weight: 4 },
      { value: "scout", weight: 3 },
      { value: "convertible", weight: 3 },
    ],
    priorities: { speed: 3, firepower: 1, armor: 3, cargo: 2 },
    cargoPart: [
      { value: null, weight: 2 },
      { value: "panniers", weight: 4 },
      { value: "rack", weight: 2 },
    ],
    goods: [
      { value: null, weight: 3 },
      { value: { good: "electronics", count: 2 }, weight: 2 },
      { value: { good: "meds", count: 2 }, weight: 2 },
    ],
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  roamer: {
    armed: false,
    levels: [{ value: "poor", weight: 2 }, { value: "light", weight: 3 }, { value: "standard", weight: 3 }, { value: "heavy", weight: 1 }, { value: "loaded", weight: 0.5 }],
    chassis: [
      { value: "scout", weight: 5 },
      { value: "van", weight: 3 },
      { value: "buggy", weight: 2 },
      { value: "courier", weight: 1 },
      { value: "convertible", weight: 1 },
      { value: "jeep", weight: 1 }, { value: "niva", weight: 2 },
    ],
    priorities: { speed: 2, firepower: 1, armor: 3, cargo: 2 },
    cargoPart: [
      { value: null, weight: 1 },
      { value: "rack", weight: 6 },
      { value: "panniers", weight: 3 },
    ],
    goods: [
      { value: null, weight: 3 },
      { value: { good: "scrap", count: 2 }, weight: 4 },
      { value: { good: "textiles", count: 2 }, weight: 2 },
      { value: { good: "tools", count: 1 }, weight: 1 },
    ],
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: ROAD_KIT_PARTS,
    spares: null,
  },
  vulture: {
    armed: true,
    levels: [{ value: "poor", weight: 1 }, { value: "light", weight: 3 }, { value: "standard", weight: 3 }, { value: "heavy", weight: 1 }],
    chassis: [
      { value: "scout", weight: 4 },
      { value: "van", weight: 4 },
      { value: "jeep", weight: 2 },
      { value: "hauler", weight: 2 },
      { value: "longbed", weight: 1 }, { value: "bukhanka", weight: 2 },
    ],
    priorities: { speed: 1, firepower: 1, armor: 3, cargo: 3 },
    cargoPart: [
      { value: "panniers", weight: 5 },
      { value: "rack", weight: 5 },
      { value: "haulingRack", weight: 2 },
    ],
    goods: [
      { value: null, weight: 2 },
      { value: { good: "scrap", count: 3 }, weight: 6 },
      { value: { good: "parts", count: 1 }, weight: 2 },
      { value: { good: "tools", count: 1 }, weight: 2 },
      { value: { good: "batteries", count: 1 }, weight: 2 },
    ],
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  convoy: {
    armed: false,
    levels: [{ value: "light", weight: 2 }, { value: "standard", weight: 4 }, { value: "heavy", weight: 2 }],
    chassis: [
      { value: "hauler", weight: 6 },
      { value: "longbed", weight: 3 },
      { value: "bus", weight: 2 },
      { value: "sorokonoga", weight: 1 },
    ],
    priorities: { speed: 1, firepower: 1, armor: 3, cargo: 3 },
    cargoPart: [
      { value: "haulingRack", weight: 8 },
      { value: "rack", weight: 3 },
    ],
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  convoyGuard: {
    armed: true,
    levels: [{ value: "standard", weight: 3 }, { value: "heavy", weight: 3 }, { value: "loaded", weight: 1 }],
    chassis: [
      { value: "scout", weight: 4 },
      { value: "van", weight: 3 },
      { value: "wagon", weight: 2 },
      { value: "buggy", weight: 2 },
    ],
    priorities: { speed: 1, firepower: 3, armor: 2, cargo: 0 },
    cargoPart: MOSTLY_NO_CARGO_PART,
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: CHASE_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  cavalcade: {
    armed: true,
    levels: [{ value: "light", weight: 2 }, { value: "standard", weight: 5 }, { value: "heavy", weight: 1 }],
    chassis: [
      { value: "buggy", weight: 5 },
      { value: "jeep", weight: 3 },
      { value: "scout", weight: 3 },
    ],
    priorities: { speed: 2, firepower: 3, armor: 2, cargo: 0 },
    cargoPart: [{ value: null, weight: 1 }],
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  hunter: {
    armed: true,
    levels: [{ value: "standard", weight: 4 }, { value: "heavy", weight: 1 }],
    chassis: [
      { value: "buggy", weight: 6 },
      { value: "courier", weight: 3 },
    ],
    priorities: { speed: 3, firepower: 2, armor: 1, cargo: 0 },
    cargoPart: [{ value: null, weight: 1 }],
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: MIN_NPC_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
  merc: {
    armed: true,
    levels: [{ value: "standard", weight: 3 }, { value: "heavy", weight: 4 }, { value: "loaded", weight: 2 }],
    chassis: [
      { value: "wagon", weight: 4 },
      { value: "scout", weight: 3 },
      { value: "van", weight: 2 },
      { value: "carrier", weight: 1 }, { value: "lincoln", weight: 2 },
    ],
    priorities: { speed: 1, firepower: 3, armor: 2, cargo: 0 },
    cargoPart: MOSTLY_NO_CARGO_PART,
    goods: NO_GOODS,
    haul: { kg: 0, cells: 0 },
    minSpeed: CHASE_SPEED,
    minPickup: NO_PICKUP_FLOOR,
    repairParts: NPC_UPKEEP.repairParts,
    spares: null,
  },
};

const NEUTRAL_EXTRAS: NpcTemplate['extraTraits'] = [{ trait: 'scumbag', chance: 0.25 }, { trait: 'coward', chance: 0.25 }, { trait: 'brave', chance: 0.15 }];
const VULTURE_EXTRAS: NpcTemplate['extraTraits'] = [{ trait: 'coward', chance: 0.6 }, { trait: 'scumbag', chance: 0.35 }, { trait: 'brave', chance: 0.1 }];
const RAIDER_EXTRAS: NpcTemplate['extraTraits'] = [{ trait: 'brave', chance: 0.15 }];
const GUARD_EXTRAS: NpcTemplate['extraTraits'] = [{ trait: 'scumbag', chance: 0.25 }];
const CULT_EXTRAS: NpcTemplate['extraTraits'] = [{ trait: 'brave', chance: 0.2 }, { trait: 'coward', chance: 0.15 }];

export const OPPOSED_TRAITS: readonly [TraitId, TraitId][] = [['coward', 'brave']];

export const NPCS: Record<string, NpcTemplate> = {
  buggy: {
    id: 'buggy', allegiance: { kind: 'site', fallback: 'scrapjaw' }, traits: ['raider'], extraTraits: RAIDER_EXTRAS,
    loadout: LOADOUTS.outrider,
    aggroRange: 11,
    fightStyle: 'circle',
    money: NPC_RESOURCES.money,
    cap: roadCap(6),
    pairs: false,
    interval: 50,
    spawn: { kind: "camp" },
  },
  gunwagon: {
    id: 'gunwagon', allegiance: { kind: 'site', fallback: 'scrapjaw' }, traits: ['raider'], extraTraits: RAIDER_EXTRAS,
    loadout: LOADOUTS.gunwagon,
    aggroRange: 12,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: roadCap(2),
    pairs: false,
    interval: 150,
    spawn: { kind: "camp" },
  },
  trader: {
    id: 'trader', allegiance: { kind: 'town' }, traits: ['trader'],
    extraTraits: NEUTRAL_EXTRAS,
    loadout: LOADOUTS.trader,
    aggroRange: 0,
    fightStyle: 'hold',
    money: 1333,
    cap: roadCap(8),
    pairs: false,
    interval: 12,
    spawn: { kind: "town" },
  },
  scavenger: {
    id: 'scavenger', allegiance: { kind: 'fixed', faction: 'independent' }, traits: ['scavenger'],
    extraTraits: NEUTRAL_EXTRAS,
    loadout: LOADOUTS.scavenger,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: roadCap(4),
    pairs: false,
    interval: 12,
    spawn: { kind: "town" },
  },
  bowlFarmer: {
    id: 'bowlFarmer', allegiance: { kind: 'site', fallback: 'bowl' }, traits: ['lawman', 'brave'], extraTraits: [],
    loadout: LOADOUTS.bowlPatrol,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: 3,
    pairs: false,
    interval: 70,
    spawn: { kind: "sites", ids: ["bowl"] },
  },
  noseArmy: {
    id: 'noseArmy', allegiance: { kind: 'site', fallback: 'nose' }, traits: ['lawman', 'brave'], extraTraits: [],
    loadout: LOADOUTS.nosePatrol,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: 3,
    pairs: false,
    interval: 70,
    spawn: { kind: "sites", ids: ["nose"] },
  },
  marshal: {
    id: 'marshal', allegiance: { kind: 'fixed', faction: 'marshals' }, traits: ['marshal', 'brave'], extraTraits: [],
    loadout: LOADOUTS.marshal,
    aggroRange: 0,
    fightStyle: 'circle',
    money: NPC_RESOURCES.money,
    cap: 2,
    pairs: true,
    interval: 90,
    spawn: { kind: "sites", ids: ["marshal-post"] },
  },
  courier: {
    id: 'courier', allegiance: { kind: 'fixed', faction: 'guidestar' }, traits: ['courier'],
    extraTraits: NEUTRAL_EXTRAS,
    loadout: LOADOUTS.courier,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: roadCap(4),
    pairs: true,
    interval: 30,
    spawn: { kind: "town" },
  },
  roamer: {
    id: 'roamer', allegiance: { kind: 'fixed', faction: 'independent' }, traits: ['roamer'],
    extraTraits: NEUTRAL_EXTRAS,
    loadout: LOADOUTS.roamer,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: roadCap(3),
    pairs: false,
    interval: 30,
    spawn: { kind: "town" },
  },
  vulture: {
    id: 'vulture', allegiance: { kind: 'fixed', faction: 'independent' }, traits: ['vulture'],
    extraTraits: VULTURE_EXTRAS,
    loadout: LOADOUTS.vulture,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: roadCap(3),
    pairs: false,
    interval: 30,
    spawn: { kind: "town" },
  },
  convoy: {
    id: 'convoy', allegiance: { kind: 'site', fallback: 'bowl' }, traits: ['supplier'], extraTraits: NEUTRAL_EXTRAS,
    loadout: LOADOUTS.convoy,
    aggroRange: 0,
    fightStyle: 'hold',
    money: 1333,
    cap: 2,
    pairs: false,
    interval: 100,
    spawn: { kind: "sites", ids: ["bowl", "nose"] },
  },
  convoyGuard: {
    id: 'convoyGuard', allegiance: { kind: 'leader', fallback: 'bowl' }, traits: ['guard', 'brave'], extraTraits: GUARD_EXTRAS,
    loadout: LOADOUTS.convoyGuard,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: 2,
    pairs: false,
    interval: 100,
    spawn: { kind: "escort", of: "convoy" },
  },
  merc: {
    id: 'merc', allegiance: { kind: 'fixed', faction: 'independent' }, traits: ['merc'], extraTraits: NEUTRAL_EXTRAS,
    loadout: LOADOUTS.merc,
    aggroRange: 0,
    fightStyle: 'hold',
    money: NPC_RESOURCES.money,
    cap: 3,
    pairs: false,
    interval: 70,
    spawn: { kind: "sites", ids: ["bowl", "nose"] },
  },
  cavalcade: {
    id: 'cavalcade', allegiance: { kind: 'fixed', faction: 'sunward' }, traits: ['cultist'], extraTraits: CULT_EXTRAS,
    loadout: LOADOUTS.cavalcade,
    aggroRange: 11,
    fightStyle: 'circle',
    money: NPC_RESOURCES.money,
    cap: SUNWARD.cavalcade,
    pairs: false,
    interval: 20,
    spawn: { kind: 'hollow' },
  },
  hunter: {
    id: 'hunter', allegiance: { kind: 'fixed', faction: 'sunward' }, traits: ['cultist'], extraTraits: CULT_EXTRAS,
    loadout: LOADOUTS.hunter,
    aggroRange: 13,
    fightStyle: 'circle',
    money: NPC_RESOURCES.money,
    cap: SUNWARD.hunters,
    pairs: false,
    interval: 40,
    spawn: { kind: 'hollow' },
  },
};

export const SPAWN = {
  initial: [
    "buggy",
    "buggy",
    "buggy",
    "buggy",
    "gunwagon",
    "trader",
    "trader",
    "trader",
    "scavenger",
    "scavenger",
    "bowlFarmer",
    "noseArmy",
    "courier",
    "roamer",
    "vulture",
    "convoy",
    "merc",
    "merc",
  ],
  startTraffic: { town: "bowl", templates: ["trader", "trader"] },
  startPerTurn: 1,
  minPlayerDist: 16,
  crowd: { reach: 12, most: 4 },
  gateSpread: 12,
  gateAngle: 0.3,
  tries: 40,
  escortGap: 1,
  neighborHelp: 10,
};

export type DecisionOptions = {
  hostileSeen: 'keep' | 'fight' | 'flee';
  contactHeard: 'keep' | 'investigate' | 'flee';
  attacked: 'keep' | 'flee' | 'fightBack';
  preySeen: 'keep' | 'rob';
  sizedUp: 'keep' | 'rob';
  lookedOver: 'keep' | 'keepAway' | 'warn';
  strandedSeen: 'keep' | 'tow';
  salvageSeen: 'keep' | 'loot';
  patchDeal: 'paid' | 'ownParts' | 'free';
  ramChance: 'keep' | 'ram';
  fightWhim: 'keep' | 'rush' | 'halt' | 'veer';
  crashed: 'forgive' | 'retaliate';
  parley: 'keep' | 'truce' | 'beg' | 'flee';
  truceOffered: 'accept' | 'refuse';
  mercyBegged: 'spare' | 'finish';
  strandedFoe: 'offer' | 'spare';
  surrenderOffered: 'accept' | 'refuse';
  threatened: 'comply' | 'fightBack' | 'flee';
  warnedOff: 'comply' | 'refuse' | 'fightBack';
  lootContested: 'warn' | 'leave' | 'fight';
  warnRefused: 'leave' | 'fight';
  mugging: 'demand' | 'attack';
  resume: 'resume' | 'new';
  bountyDemanded: 'pay' | 'fight' | 'flee';
  spotWork: 'work' | 'moveOn';
  idle: 'trade' | 'scavenge' | 'raid' | 'prowl' | 'wait' | 'patrol' | 'travel' | 'explore' | 'haul' | 'escort' | 'muster' | 'linger';
  crewAsked: 'join' | 'decline';
  crewCalled: 'fight' | 'flee' | 'keep';
  escortSeen: 'keep' | 'hire';
  hireOffered: 'take' | 'decline';
  aidAsked: 'give' | 'refuse';
  escortWanted: 'go' | 'post';
  needySeen: 'keep' | 'aid';
  strangerSeen: 'keep' | 'tale' | 'tip' | 'challenge' | 'courier';
  vigilCalled: 'accept' | 'refuse' | 'flee';
  helpCalled: 'help' | 'refuse';
  claimContest: 'buy' | 'takeIt' | 'giveUp';
};
export type DecisionId = keyof DecisionOptions;

export const MIN_CHANCE = 0.01;

export const YIELD_OPTIONS: readonly string[] = ['flee', 'truce', 'beg', 'spare', 'offer', 'accept', 'comply'];
export const RESCUE_OPTIONS: readonly string[] = ['tow'];
export const ICARUS_OPTIONS: readonly string[] = ['raid', 'patrol', 'travel', 'explore'];

export const DECISIONS: { [D in DecisionId]: Record<DecisionOptions[D], number> } = {
  hostileSeen: { keep: 1, fight: 1.8, flee: 1 },
  contactHeard: { keep: 1, investigate: 0, flee: 3 },
  attacked: { keep: 0.5, flee: 1, fightBack: 2 },
  preySeen: { keep: 1, rob: 0 },
  sizedUp: { keep: 1, rob: 2 },
  lookedOver: { keep: 4, keepAway: 0.25, warn: 0 },
  strandedSeen: { keep: 1, tow: 0 },
  salvageSeen: { keep: 1, loot: 0 },
  patchDeal: { paid: 6, ownParts: 3, free: 1 },
  ramChance: { keep: 1, ram: 9 },
  fightWhim: { keep: 20, rush: 1, halt: 1, veer: 1 },
  crashed: { forgive: 4, retaliate: 1 },
  parley: { keep: 8, truce: 0.5, beg: 0.1, flee: 0.1 },
  truceOffered: { accept: 2, refuse: 1 },
  mercyBegged: { spare: 3, finish: 1 },
  strandedFoe: { offer: 9, spare: 1 },
  surrenderOffered: { accept: 3, refuse: 1 },
  threatened: { comply: 1, fightBack: 1, flee: 1 }, warnedOff: { comply: 1, refuse: 1, fightBack: 1 },
  lootContested: { warn: 4, leave: 5.7, fight: 0.2 },
  warnRefused: { leave: 3, fight: 1 },
  mugging: { demand: 3, attack: 2 },
  claimContest: { buy: 1, takeIt: 0.4, giveUp: 0.5 },
  resume: { resume: 9, new: 1 },
  bountyDemanded: { pay: 3, fight: 1, flee: 1 },
  spotWork: { work: 0, moveOn: 1 },
  idle: { trade: 0, scavenge: 1, raid: 0, prowl: 0, wait: 0.1, patrol: 0, travel: 0, explore: 0, haul: 0, escort: 0, muster: 0, linger: 0 },
  crewAsked: { join: 2, decline: 1 },
  crewCalled: { fight: 3, flee: 0.5, keep: 1 },
  escortSeen: { keep: 1, hire: 0 },
  hireOffered: { take: 3, decline: 1 },
  aidAsked: { give: 1, refuse: 9 },
  escortWanted: { go: 3, post: 1 },
  needySeen: { keep: 1, aid: 0 },
  strangerSeen: { keep: 1, tale: 0, tip: 0, challenge: 0, courier: 0 },
  vigilCalled: { accept: 0.3, refuse: 1, flee: 3 },
  helpCalled: { help: 0.11, refuse: 1 },
};

export type WeightChange = { add?: number; mul?: number };
export type TraitWeights = { [D in DecisionId]?: Partial<Record<DecisionOptions[D], WeightChange>> };

export const STATE_WEIGHTS: Record<StateKindId, TraitWeights> = {
  feud: { hostileSeen: { fight: { add: 4 } } },
  backedOff: { preySeen: { rob: { mul: 0.005 } } },
  tow: {}, patch: {}, trade: {}, handover: {}, claimBid: {}, aid: {}, combat: {}, lootWarning: {}, lookOver: {}, sizedUp: {},
  truce: {},
  grievance: {},
  strayFire: {},
  plea: { parley: { truce: { mul: 0.01 }, beg: { mul: 0.01 } } },
  helpRefused: {},
  turnedDown: { strandedSeen: { tow: { mul: 0.001 } } },
  towPromise: { strandedSeen: { tow: { add: 20 } } },
  answering: {},
  escort: { strandedSeen: { tow: { add: 99 } } },
  crew: { strandedSeen: { tow: { add: 99 } } },
  hire: { strandedSeen: { tow: { add: 99 } } },
  cavalcade: {}, offering: {}, drag: {}, bountyStop: {},
  revenge: {
    hostileSeen: { fight: { add: 4 } },
    contactHeard: { investigate: { add: 2 } },
    attacked: { fightBack: { mul: 2 } },
    preySeen: { rob: { add: 2 } },
    ramChance: { ram: { mul: 2 } },
    crashed: { retaliate: { mul: 4 } },
    parley: { keep: { mul: 2 } },
    truceOffered: { refuse: { mul: 3 } },
    mercyBegged: { finish: { mul: 3 } },
    threatened: { fightBack: { mul: 2 } }, warnedOff: { fightBack: { mul: 2 } },
    lootContested: { fight: { mul: 2 } }, warnRefused: { fight: { mul: 2 } },
  },
};

export const STATE_TURNS: Record<StateKindId, number | null> = {
  feud: 10,
  backedOff: 30,
  tow: null,
  patch: 40,
  trade: 20,
  handover: 20,
  claimBid: 20,
  aid: 20,
  truce: 60,
  grievance: 5,
  strayFire: 60,
  plea: 20,
  helpRefused: 20,
  turnedDown: null,
  towPromise: null,
  revenge: 2000,
  answering: 20,
  escort: null,
  crew: CREW.huntTurns,
  hire: HIRE.turns,
  combat: 10,
  lootWarning: 30,
  lookOver: null,
  sizedUp: null,
  cavalcade: null,
  offering: null,
  drag: SUNWARD.dragTurns,
  bountyStop: BOUNTY.stopTurns,
};


export { CREW, FEMALE_NAMES, FIRST_NAMES, HELP_CALL, HIRE, HUNT, LOOK_OVER, MEMORY, NPC_BEHAVIOR, NPC_UPKEEP, RAID_NERVE, ROAD_KIT_PARTS, SURNAMES, TRADE_TIP } from './npc-behavior';
export { TRAITS, type Trait } from './npc-traits';

export const EXPLORE = { range: 120, minHop: 30, gapCap: 20, lookTurns: 19 };
