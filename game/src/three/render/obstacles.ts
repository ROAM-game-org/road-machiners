
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hashStr } from '../../render/noise';
import { PAL } from '../../render/palette';
import { PHYSICS } from '../../data/physics';
import { propBase, propPose, propReach, rockModel, type PropPose } from '../../sim/mapgen';
import { unitsOf } from '../../sim/body';
import { LOOT_LOOK, lootColor } from '../../render/lootLook';
import { baseModel, grayed, HULK_TILT, HULK_TONE, WEAR_LOOK_STEPS } from '../../render/partLooks';
import { heightAt, type Terrain } from '../../sim/terrain';
import { hasOpenSalvage, lootableProps, openUnits } from '../../sim/salvage';
import type { BrokenProp, Obstacle, SalvageStock, World } from '../../sim/types';
import { dist } from '../../sim/vec';
import type { V3, VehicleFrame } from '../../phys/frames';
import type { TurnResult } from '../../phys/drive';
import { DebrisSim, disposeTree, FLY_REACH, truckBoxes } from './debris';
import { dent } from './vehicle';
import { instancedModel, minorProp, model, SHIP_GLOW_MATERIAL, socket, type ModelName } from './models';
import { NIGHT_POOLS } from './lightPools';
import { FORT_MODELS } from '../../sim/fortress';
import { OutpostGateViews } from './outpostGates';
import { PartDebris } from './partDebris';
import type { Placement, RenderScope } from './scope';
import { TERRAIN_CHUNK } from './terrain';
import { posed, PropInstances } from './propInstances';
import { streamKind } from '../../perf';

const S = PHYSICS.metersPerTile;
const CRATES_RADIUS = 1.5;
const PILE_FULL_UNITS = 20;
const PILE_MIN_SIZE = 0.5;

export type LootSwatch = { material: THREE.MeshLambertMaterial; plain: number; loot: number };

export class ObstacleViews {
  private readonly byId = new Map<string, Placement>();
  private fixed: Fixed | null = null;
  private readonly piles = new Map<string, { obj: THREE.Object3D; units: number }>();
  private readonly debris = new Map<string, THREE.Object3D>();
  private readonly early = new Set<string>();
  private readonly flying: DebrisSim;
  readonly parts: PartDebris;
  private obstacles: readonly Obstacle[] = [];
  private salvage: readonly SalvageStock[] | null = null;
  private broken: readonly BrokenProp[] | null = null;
  private readonly glows = new Map<string, Glow>();
  private readonly swatches = new Map<string, LootSwatch[]>();
  private lit = new Set<string>();
  private clock = 0;
  private readonly bows = new Map<string, THREE.Object3D>();
  private readonly breach = breachSpot();
  private readonly batchLooks = new Map<THREE.Material, THREE.Material>();
  private readonly fortLooks = new Map<THREE.Material, THREE.Material>();

  private gates: OutpostGateViews | null = null;

  constructor(private readonly scope: RenderScope, private readonly terrain: Terrain, private readonly onGatesShut: () => void = () => {}) {
    this.flying = new DebrisSim(terrain);
    this.parts = new PartDebris(scope, terrain);
    scope.pin(this.breach, this.breach.target);
  }

  sync(all: Obstacle[], salvage: SalvageStock[], broken: readonly BrokenProp[]): void {
    if (this.unchanged(all, salvage, broken)) return;
    for (const b of broken) this.early.delete(b.obstacle.id);
    const obstacles = this.early.size === 0 ? all : all.filter((o) => !this.early.has(o.id));
    this.syncDebris(broken);
    this.syncPiles(salvage);
    const fixed = this.fixed ?? this.addFixed(obstacles, broken, salvage);
    syncRocks(fixed.rocks, obstacles);
    syncFixedProps(fixed, obstacles);
    this.syncViews(obstacles);
    this.syncLoot(salvage);
  }

  private unchanged(obstacles: Obstacle[], salvage: SalvageStock[], broken: readonly BrokenProp[]): boolean {
    const same = obstacles === this.obstacles && salvage === this.salvage && broken === this.broken;
    [this.obstacles, this.salvage, this.broken] = [obstacles, salvage, broken];
    return same;
  }

  private syncViews(obstacles: Obstacle[]): void {
    const views = obstacles.filter((o) => o.kind !== 'rock' && !this.fixed?.props.holds(o.id));
    for (const o of views) if (!this.byId.has(o.id)) this.addView(o);
    const seen = new Set(views.map((o) => o.id));
    for (const id of this.byId.keys()) {
      if (seen.has(id)) continue;
      this.dropView(id);
      this.glows.delete(id);
      this.bows.delete(id);
    }
  }

  private dropView(id: string): void {
    const placement = this.byId.get(id);
    if (!placement) return;
    this.scope.remove(placement);
    if (placement.built) disposeTree(placement.built);
    this.byId.delete(id);
    this.swatches.delete(id);
    this.lit.delete(id);
  }

  private syncLoot(salvage: SalvageStock[]): void {
    const want = lootableProps(salvage);
    for (const id of want) {
      if (this.lit.has(id)) continue;
      if (this.fixed?.props.holds(id)) this.addView(this.fixed.props.withdraw(id));
      this.paintLoot(id);
    }
    for (const id of this.lit) {
      if (want.has(id)) continue;
      const swatches = this.swatches.get(id);
      if (swatches) paintSwatches(swatches, 'plain');
    }
    this.lit = want;
  }

  private paintLoot(id: string): void {
    if (!this.byId.has(id)) throw new Error(`Lootable prop ${id} has no view`);
    const swatches = this.swatches.get(id);
    if (swatches) paintSwatches(swatches, 'loot');
  }

  private addFixed(obstacles: Obstacle[], broken: readonly BrokenProp[], salvage: SalvageStock[]): Fixed {
    const loot = lootableProps(salvage);
    const plain = [...obstacles, ...broken.map((b) => b.obstacle)].filter(isPlain).filter((o) => !loot.has(o.id));
    this.fixed = {
      rocks: this.addRocks(obstacles.filter((o) => o.kind === 'rock')),
      props: new PropInstances(this.scope, this.terrain, plain, (name, source) => this.batchMaterial(name, source)),
    };
    addPowerLines(this.terrain, obstacles, this.scope);
    return this.fixed;
  }

  private batchMaterial(name: ModelName, source: THREE.Material): THREE.Material {
    const looks = FORT_PIECE_MODELS.has(name) ? this.fortLooks : this.batchLooks;
    const cached = looks.get(source);
    if (cached) return cached;
    const look = source.clone();
    look.userData.shared = true;
    glowShipMaterial(look as THREE.MeshLambertMaterial, name);
    if (FORT_PIECE_MODELS.has(name)) NIGHT_POOLS.light(look);
    looks.set(source, look);
    return look;
  }

  private addView(o: Obstacle): void {
    if (this.fixed?.props.holds(o.id)) throw new Error(`Prop ${o.id} still has a visible instance slot`);
    this.byId.set(o.id, this.scope.place(o.pos, viewReach(o), () => streamKind(`obstacle:${o.kind}`, this.buildView(o))));
  }

  private buildView(o: Obstacle): THREE.Object3D {
    const obj = buildObstacle(this.terrain, o);
    obj.traverse((m) => {
      m.updateMatrix();
      m.matrixAutoUpdate = false;
    });
    const swatches = lootSwatchesOf(obj);
    this.swatches.set(o.id, swatches);
    if (this.lit.has(o.id)) paintSwatches(swatches, 'loot');
    if (obj.userData.glow) this.glows.set(o.id, obj.userData.glow as Glow);
    if (obj.userData.breach) this.bows.set(o.id, obj);
    return obj;
  }

  play(anim: { result: Pick<TurnResult, 'breaks' | 'frames'> } | null, step: number | null, world: World, frames: Record<string, VehicleFrame>, dt: number): void {
    if (anim) this.smash(anim.result, step ?? Infinity, world);
    const trucks = truckBoxes(world.vehicles, frames);
    this.flying.moveTrucks(trucks);
    this.flying.step(dt);
    this.parts.play(trucks, dt);
    this.pulse(dt, nearestBow(this.bows.values(), frames[world.player.vehicleId]?.pos));
    this.slideGates(anim !== null, world, dt);
  }

  private slideGates(playing: boolean, world: World, dt: number): void {
    if (!world.chaosHighway) return;
    this.gates ??= new OutpostGateViews(this.scope, this.terrain, world);
    if (this.gates.frame(world, playing, dt)) this.onGatesShut();
  }

  private pulse(dt: number, bow: THREE.Object3D | null): void {
    this.clock += dt;
    const k = 1 + REACTOR_PULSE.share * Math.sin((this.clock / REACTOR_PULSE.period) * Math.PI * 2);
    for (const glow of this.glows.values()) {
      for (const m of glow.materials) m.emissiveIntensity = REACTOR_GLOW.emissive * k;
      for (const light of glow.lights) light.intensity = REACTOR_GLOW.intensity * k;
    }
    if (bow) aimBreach(this.breach, bow);
    this.breach.intensity = bow ? REACTOR_GLOW.intensity * k : 0;
  }

  private smash(result: Pick<TurnResult, 'breaks' | 'frames'>, step: number, world: World): void {
    for (const b of result.breaks) {
      if (b.step > step || this.debris.has(b.prop)) continue;
      const found = this.brokenProp(b.prop, world);
      this.dropStanding(b.prop);
      this.addDebris(found, this.flying.burst(found, velocityAt(result.frames[b.vehicle], b.step), this.obstacles));
    }
  }

  private brokenProp(id: string, world: World): Obstacle {
    const broken = world.broken.find((p) => p.obstacle.id === id)?.obstacle;
    if (broken) return broken;
    const standing = world.obstacles.find((o) => o.id === id);
    if (!standing) throw new Error(`Prop ${id} broke but is neither broken nor standing`);
    this.early.add(id);
    return standing;
  }

  private dropStanding(id: string): void {
    if (this.fixed?.props.holds(id)) {
      this.fixed.props.hide(id);
      return;
    }
    this.dropView(id);
  }

  private syncDebris(broken: readonly BrokenProp[]): void {
    const ids = new Set([...broken.map((b) => b.obstacle.id), ...this.early]);
    for (const [id, obj] of this.debris) {
      if (ids.has(id)) continue;
      this.scope.remove(obj);
      disposeTree(obj);
      this.debris.delete(id);
    }
    const fresh = broken.filter(({ obstacle }) => !this.debris.has(obstacle.id));
    if (fresh.length === 0) return;
    const sim = new DebrisSim(this.terrain);
    for (const { obstacle } of fresh) this.addDebris(obstacle, sim.burst(obstacle, null, this.obstacles));
    sim.settle();
    sim.free();
  }

  private addDebris(o: Obstacle, pieces: THREE.Group): void {
    pieces.matrixAutoUpdate = false;
    this.scope.add(pieces, o.pos, propReach(o) + FLY_REACH / S);
    this.debris.set(o.id, pieces);
  }

  private syncPiles(salvage: SalvageStock[]): void {
    const shown = salvage.filter((stock) => stock.pile && hasOpenSalvage(stock));
    const ids = new Set(shown.map((stock) => stock.id));
    for (const [id, pile] of this.piles) {
      if (ids.has(id)) continue;
      this.scope.remove(pile.obj);
      disposeTree(pile.obj);
      this.piles.delete(id);
    }
    for (const stock of shown) {
      const pile = this.piles.get(stock.id) ?? this.addPile(stock);
      const units = openUnits(stock);
      if (pile.units === units) continue;
      pile.units = units;
      pile.obj.scale.setScalar(Math.max(PILE_MIN_SIZE, Math.min(1, Math.sqrt(units / PILE_FULL_UNITS))));
      pile.obj.traverse((o) => o.updateMatrix());
    }
  }

  private addPile(stock: SalvageStock): { obj: THREE.Object3D; units: number } {
    const obj = model('crates');
    obj.position.set(stock.pos.x * S, heightAt(this.terrain, stock.pos.x, stock.pos.y) * S, stock.pos.y * S);
    obj.rotation.y = hashStr(stock.id) * Math.PI * 2;
    obj.traverse((o) => {
      o.updateMatrix();
      o.matrixAutoUpdate = false;
    });
    paintSwatches(lootSwatches(obj), 'loot');
    const pile = { obj, units: 0 };
    this.scope.add(obj, stock.pos, CRATES_RADIUS / S);
    this.piles.set(stock.id, pile);
    return pile;
  }

  private addRocks(rocks: Obstacle[]): Set<string> {
    const byChunk = new Map<string, Obstacle[]>();
    for (const o of rocks) {
      const key = `${Math.floor(o.pos.x / TERRAIN_CHUNK)},${Math.floor(o.pos.y / TERRAIN_CHUNK)},${rockModel(o.id)}`;
      const list = byChunk.get(key);
      if (list) list.push(o);
      else byChunk.set(key, [o]);
    }
    for (const list of byChunk.values()) {
      const center = list.reduce((c, o) => ({ x: c.x + o.pos.x / list.length, y: c.y + o.pos.y / list.length }), { x: 0, y: 0 });
      const reach = Math.max(...list.map((o) => dist(center, o.pos) + propReach(o)));
      this.scope.place(center, reach, () => {
        const placed = list.map((o) => rockPlacement(this.terrain, o));
        return streamKind('rocks', minorProp(instancedModel(rockModel(list[0].id), placed.map((p) => p.matrix), placed.map((p) => p.tint), (m) => m)));
      });
    }
    return new Set(rocks.map((o) => o.id));
  }
}

function viewReach(o: Obstacle): number {
  return o.kind === 'water' || o.kind === 'site' ? o.r : propReach(o);
}

function velocityAt(frames: VehicleFrame[] | undefined, step: number): V3 {
  if (!frames || frames.length < 2) throw new Error(`Break at step ${step} by a truck with no turn frames`);
  const a = frames[Math.max(0, step - 1)].pos;
  const b = frames[Math.min(frames.length - 1, step + 1)].pos;
  const k = PHYSICS.stepsPerSecond / (Math.min(frames.length - 1, step + 1) - Math.max(0, step - 1));
  return { x: (b.x - a.x) * k, y: (b.y - a.y) * k, z: (b.z - a.z) * k };
}

function buildObstacle(t: Terrain, o: Obstacle): THREE.Object3D {
  if (o.kind === 'water') return buildWater(t, o);
  if (o.kind === 'site') return new THREE.Group();
  return buildProp(t, o);
}

function seat(t: Terrain, o: Obstacle): THREE.Group {
  const g = new THREE.Group();
  g.position.set(o.pos.x * S, propBase(t, o) * S, o.pos.y * S);
  return g;
}

function rockPlacement(t: Terrain, o: Obstacle): { matrix: THREE.Matrix4; tint: number } {
  const g = posed(propBase(t, o), propPose(o));
  g.updateMatrix();
  return { matrix: g.matrix, tint: 0.9 + hashStr(o.id) * 0.2 };
}

export function buildProp(t: Terrain, o: Obstacle): THREE.Object3D {
  const pose = propPose(o);
  if (pose.model === 'hulk') return buildHulk(t, o, pose);
  const g = posed(propBase(t, o), pose);
  const obj = model(pose.model);
  if (FORT_PIECE_MODELS.has(pose.model)) lightFortPiece(obj);
  if (pose.model === 'building') paintRoof(obj, o.id);
  g.add(obj);
  paintShipGlow(obj, pose.model);
  if (pose.model === 'reactor') lightCore(obj, g);
  if (pose.model === 'ship_bow') lightBreach(g);
  return g;
}

const FORT_PIECE_MODELS: ReadonlySet<string> = new Set([...[...FORT_MODELS.values()].map((f) => f.model), 'fort_outpost_shut']);

function lightFortPiece(obj: THREE.Object3D): void {
  obj.traverse((o) => {
    if (o instanceof THREE.Mesh) for (const material of Array.isArray(o.material) ? o.material : [o.material]) NIGHT_POOLS.light(material);
  });
}

const PER_PROP_MODELS: ReadonlySet<string> = new Set(['hulk', 'building', 'reactor', 'ship_bow']);

export type HulkPose = Extract<PropPose, { model: 'hulk' }>;

export function buildHulk(t: Terrain, o: Obstacle, pose: HulkPose): THREE.Group {
  const g = posed(propBase(t, o), pose);
  const swatches = unitsOf(pose.chassisId).map((u) => {
    const obj = model(baseModel(pose.chassisId, u.index));
    const swatch = char(obj);
    const key = u.index === 0 ? o.id : `${o.id}:${u.index}`;
    dent(obj, key, WEAR_LOOK_STEPS);
    const unit = new THREE.Group();
    unit.position.y = u.body.half.y;
    const bend = pose.bend ?? 0;
    if (u.pivot !== null && u.index > 0) {
      const pivot = u.offset + u.pivot;
      unit.position.x = pivot - u.pivot * Math.cos(bend);
      unit.position.z = u.pivot * Math.sin(bend);
      unit.rotation.y = bend;
    }
    obj.rotation.set((hashStr(`${key}:roll`) * 2 - 1) * HULK_TILT, 0, (hashStr(`${key}:pitch`) * 2 - 1) * HULK_TILT);
    unit.add(obj);
    g.add(unit);
    return swatch;
  });
  g.userData.lootSwatches = swatches.flat();
  return g;
}

function char(obj: THREE.Object3D): LootSwatch[] {
  const swatches: LootSwatch[] = [];
  obj.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const mat = o.material;
    if (!(mat instanceof THREE.MeshLambertMaterial)) throw new Error(`Hulk mesh ${o.name} has material ${mat.type}, expected one Lambert material`);
    const paint = mat.color.getHex();
    const plain = new THREE.Color(grayed(paint, 1)).multiplyScalar(HULK_TONE).getHex();
    const painted = new THREE.Color(grayed(paint, 1 - LOOT_LOOK.hulkPaint)).multiplyScalar(HULK_TONE).getHex();
    const loot = lootColor(plain, painted);
    mat.color.setHex(plain);
    mat.emissive.setHex(0x000000);
    swatches.push({ material: mat, plain, loot });
  });
  return swatches;
}

export function lootSwatchesOf(prop: THREE.Object3D): LootSwatch[] {
  return (prop.userData.lootSwatches as LootSwatch[] | undefined) ?? lootSwatches(prop);
}

function lootSwatches(obj: THREE.Object3D): LootSwatch[] {
  const swatches: LootSwatch[] = [];
  eachMaterial(obj, (material) => {
    const plain = material.color.getHex();
    swatches.push({ material, plain, loot: lootColor(plain) });
  });
  return swatches;
}

function paintSwatches(swatches: LootSwatch[], state: 'plain' | 'loot'): void {
  for (const swatch of swatches) swatch.material.color.setHex(swatch[state]);
}

function lightCore(reactor: THREE.Object3D, g: THREE.Group): void {
  const materials: THREE.MeshLambertMaterial[] = [];
  eachMaterial(reactor, (m) => {
    if (m.name !== 'glow') return;
    m.emissive.setHex(PAL.reactorGlow);
    m.emissiveIntensity = REACTOR_GLOW.emissive;
    materials.push(m);
  });
  const glow: Glow = { materials, lights: [] };
  g.userData.glow = glow;
}

export function lightBreach(g: THREE.Group): void {
  const core = breachCore();
  g.add(core);
  const glow: Glow = { materials: [core.material as THREE.MeshLambertMaterial], lights: [] };
  g.userData.glow = glow;
  g.userData.breach = true;
}

function breachSpot(): THREE.SpotLight {
  return new THREE.SpotLight(PAL.reactorLight, 0, REACTOR_GLOW.range, BREACH_LIGHT.angle, BREACH_LIGHT.penumbra, REACTOR_GLOW.decay);
}

function aimBreach(spot: THREE.SpotLight, bow: THREE.Object3D): void {
  spot.position.set(BOW_BREACH.along, BOW_BREACH.height, BOW_BREACH.out).applyMatrix4(bow.matrix);
  spot.target.position.set(BOW_BREACH.along, BOW_BREACH.height - Math.sin(BREACH_LIGHT.tilt), BOW_BREACH.out + Math.cos(BREACH_LIGHT.tilt)).applyMatrix4(bow.matrix);
  spot.updateMatrixWorld();
  spot.target.updateMatrixWorld();
}

export function aimedBreach(bow: THREE.Object3D): THREE.SpotLight {
  const spot = breachSpot();
  aimBreach(spot, bow);
  return spot;
}

function nearestBow(bows: Iterable<THREE.Object3D>, at: V3 | undefined): THREE.Object3D | null {
  if (!at) return null;
  let best: THREE.Object3D | null = null;
  let bestDist = Infinity;
  for (const bow of bows) {
    const d = Math.hypot(bow.matrix.elements[12] - at.x, bow.matrix.elements[14] - at.z);
    if (d < bestDist) [best, bestDist] = [bow, d];
  }
  return best;
}

function breachCore(): THREE.Mesh {
  const material = new THREE.MeshLambertMaterial({ color: 0x000000, emissive: new THREE.Color(PAL.reactorGlow).multiplyScalar(BREACH_CORE.strength), emissiveIntensity: REACTOR_GLOW.emissive, side: THREE.DoubleSide });
  const core = new THREE.Mesh(new THREE.CircleGeometry(BREACH_CORE.radius, 16), material);
  core.position.set(BOW_BREACH.along, BOW_BREACH.height, BOW_BREACH.out - BREACH_CORE.inset);
  return core;
}

export function paintShipGlow(obj: THREE.Object3D, name: ModelName): void {
  eachMaterial(obj, (m) => glowShipMaterial(m, name));
}

function glowShipMaterial(m: THREE.MeshLambertMaterial, name: ModelName): void {
  if (m.name !== SHIP_GLOW_MATERIAL) return;
  const glow = SHIP_GLOW_BY_MODEL[name] ?? SHIP_GLOW;
  m.emissive.setHex(PAL.shipGlow);
  m.emissiveIntensity = glow.emissive;
  m.color.multiplyScalar(glow.base);
}

function paintRoof(house: THREE.Object3D, id: string): void {
  const roof = PAL.roof[Math.floor(hashStr(id) * 97) % PAL.roof.length];
  eachMaterial(house, (m) => {
    if (m.name === 'roof') m.color.setHex(roof);
  });
}

function eachMaterial(obj: THREE.Object3D, fn: (m: THREE.MeshLambertMaterial) => void): void {
  obj.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) fn(m as THREE.MeshLambertMaterial);
  });
}

function buildWater(t: Terrain, o: Obstacle): THREE.Object3D {
  const r = o.r * S;
  const g = seat(t, o);
  const pond = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.3, 24), new THREE.MeshLambertMaterial({ color: PAL.water }));
  pond.position.y = 0.1;
  pond.receiveShadow = true;
  g.add(pond);
  return g;
}

type Landmark = Extract<Obstacle, { kind: 'landmark' }>;

function isPlain(o: Obstacle): o is Landmark {
  return o.kind === 'landmark' && !PER_PROP_MODELS.has(propPose(o).model);
}

type Fixed = { rocks: Set<string>; props: PropInstances };

function syncRocks(ids: Set<string>, obstacles: readonly Obstacle[]): void {
  const rocks = obstacles.filter((o) => o.kind === 'rock');
  for (const o of rocks) if (!ids.has(o.id)) throw new Error(`Rock ${o.id} appeared after map generation; rocks are drawn as fixed instances`);
  if (rocks.length !== ids.size) throw new Error('A map rock was removed; rocks are drawn as fixed instances');
}

function syncFixedProps(fixed: Fixed, obstacles: readonly Obstacle[]): void {
  const standing = new Set<string>();
  for (const o of obstacles) {
    if (!fixed.props.has(o.id)) continue;
    standing.add(o.id);
    fixed.props.show(o.id);
  }
  for (const id of fixed.props.ids()) if (!standing.has(id)) fixed.props.hide(id);
}

export const REACTOR_GLOW = { emissive: 2.2, intensity: 500, range: 40, decay: 1.5 };
export const BOW_BREACH = { along: 10, height: 5, out: 17, radius: 7 };
const BREACH_LIGHT = { tilt: (25 * Math.PI) / 180, angle: (55 * Math.PI) / 180, penumbra: 0.5 };
const BREACH_CORE = { radius: 6.2, inset: 1.5, strength: 0.4 };
const SHIP_GLOW = { emissive: 0.12, base: 0.2 };
const SHIP_GLOW_BY_MODEL: Partial<Record<ModelName, { emissive: number; base: number }>> = {
  hull_bay: { emissive: 1.0, base: 0.2 },
};
const REACTOR_PULSE = { share: 0.2, period: 5 };
type Glow = { materials: THREE.MeshLambertMaterial[]; lights: THREE.SpotLight[] };
const WIRES = ['wire0', 'wire1', 'wire2'];
const SAG = 0.7;
const WIRE_POINTS = 8;

export function addPowerLines(t: Terrain, obstacles: Obstacle[], scope: RenderScope): void {
  const poles = new Map(obstacles.filter((o): o is Landmark => o.kind === 'landmark' && o.look === 'pole').map((o) => [o.id, o]));
  const material = new THREE.MeshLambertMaterial({ color: PAL.wheel });
  for (const a of poles.values()) {
    const b = poles.get(nextId(a.id));
    if (!b) continue;
    scope.place({ x: (a.pos.x + b.pos.x) / 2, y: (a.pos.y + b.pos.y) / 2 }, dist(a.pos, b.pos) / 2 + 1, () => streamKind('power-line', powerLine(t, a, b, material)));
  }
}

function powerLine(t: Terrain, a: Landmark, b: Landmark, material: THREE.MeshLambertMaterial): THREE.Mesh {
  const ends = [a, b].map((p) => buildProp(t, p));
  for (const e of ends) e.updateMatrixWorld(true);
  const spans = WIRES.map((w) => span(socket('power_pole', w).applyMatrix4(ends[0].matrixWorld), socket('power_pole', w).applyMatrix4(ends[1].matrixWorld)));
  return new THREE.Mesh(mergeGeometries(spans), material);
}

function nextId(id: string): string {
  const cut = id.lastIndexOf('-');
  return `${id.slice(0, cut)}-${Number(id.slice(cut + 1)) + 1}`;
}

function span(from: THREE.Vector3, to: THREE.Vector3): THREE.BufferGeometry {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= WIRE_POINTS; i++) {
    const k = i / WIRE_POINTS;
    points.push(from.clone().lerp(to, k).add(new THREE.Vector3(0, -SAG * 4 * k * (1 - k), 0)));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), WIRE_POINTS, 0.05, 3, false);
}
