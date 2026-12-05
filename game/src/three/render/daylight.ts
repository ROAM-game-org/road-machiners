
import * as THREE from "three";
import { PERF } from "../../data/perf";
import { PHYSICS } from "../../data/physics";
import { TERRAIN } from "../../data/terrain";
import { TIME } from "../../data/time";
import { clockOf, sunAt } from "../../sim/sun";
import { hashStr } from "../../render/noise";
import type { V3, VehicleFrame } from "../../phys/frames";
import { PAL } from "../../render/palette";
import { frontBody } from "../../sim/body";
import { callTrucks, radioSpeakers } from "../../sim/dialogue";
import type { Vehicle, World } from "../../sim/types";
import { DEG, type Vec } from "../../sim/vec";
import { graphics, sunShadowSize, type ShadowQuality } from "../../ui/graphics-settings";
import { MODEL_FILL } from "./modelFill";
import { sessionShape } from "../memory-tier";
import { syncInkLight, type InkLight } from "./inkPaint";
import { TUNING } from "./inkTuning";
export { enableSunShadows } from "./shadowFilter";
export { refreshShadows } from "./shadowRefresh";

const MIN_LIGHT_ELEVATION = 6;
const TWILIGHT = 10;
const MOON_ELEVATION = 25;
const MOON_DIR = TERRAIN.light;
const WHITE = new THREE.Color(0xffffff);
const GLASS_SATURATION = 0.9;
const SHADOW_SOFTNESS = 1.5;
export const SHADOW_MAP = 4096;

export type Key = {
  h: number;
  sun: number;
  sunI: number;
  sky: number;
  ground: number;
  skyI: number;
  glassI: number;
  glassWhite: number;
  beamI: number;
  fillI: number;
};
const KEYS: Key[] = [
  {
    h: 45,
    sun: 0xfff0d8,
    sunI: 2.3,
    sky: 0xd8b08c,
    ground: 0xc08a52,
    skyI: 0.9,
    glassI: 0,
    glassWhite: 0,
    beamI: 0.3,
    fillI: 1,
  },
  {
    h: 20,
    sun: 0xffe4c0,
    sunI: 2.35,
    sky: 0xd8b08c,
    ground: 0xc08a52,
    skyI: 0.88,
    glassI: 0,
    glassWhite: 0,
    beamI: 0.45,
    fillI: 1,
  },
  {
    h: 8,
    sun: 0xffa050,
    sunI: 2.2,
    sky: 0xa79ebe,
    ground: 0x936c46,
    skyI: 0.85,
    glassI: 0.1,
    glassWhite: 0,
    beamI: 0.75,
    fillI: 1.2,
  },
  {
    h: 1,
    sun: 0xff5a30,
    sunI: 1.8,
    sky: 0x9070a0,
    ground: 0x3a2a28,
    skyI: 0.7,
    glassI: 0.4,
    glassWhite: 0,
    beamI: 1,
    fillI: 1,
  },
  {
    h: -4,
    sun: 0xa04050,
    sunI: 0.8,
    sky: 0x6a5c88,
    ground: 0x241e2a,
    skyI: 0.75,
    glassI: 0.35,
    glassWhite: 0.5,
    beamI: 1,
    fillI: 0.72,
  },
  {
    h: -TWILIGHT,
    sun: 0x8090c0,
    sunI: 0.7,
    sky: 0x5a6c9c,
    ground: 0x1c1e2a,
    skyI: 0.88,
    glassI: 0.2,
    glassWhite: 0.8,
    beamI: 1,
    fillI: 0.24,
  },
];

export type Daylight = {
  dir: Vec;
  elevation: number;
  sun: THREE.Color;
  sunIntensity: number;
  sky: THREE.Color;
  ground: THREE.Color;
  skyIntensity: number;
  fillIntensity: number;
  glass: THREE.Color;
  beam: number;
};

function sunHeight(hour: number): { h: number; dir: Vec } {
  const span = TIME.sunset - TIME.sunrise;
  const t = (hour - TIME.sunrise) / span;
  if (t >= 0 && t <= 1) {
    return {
      h: Math.sin(Math.PI * t) * TIME.noonElevation,
      dir: { x: Math.cos(Math.PI * t), y: -Math.sin(Math.PI * t) },
    };
  }
  const rate = (TIME.noonElevation * Math.PI) / span;
  const afterSunset = (hour - TIME.sunset + 24) % 24;
  const beforeSunrise = (TIME.sunrise - hour + 24) % 24;
  const evening = afterSunset < beforeSunrise;
  return {
    h: -Math.min(afterSunset, beforeSunrise) * rate,
    dir: evening ? { x: -1, y: 0 } : { x: 1, y: 0 },
  };
}

export function nightKey(nightLight: number): Key {
  if (!(nightLight > 0 && nightLight <= 1)) throw new Error(`Night light must be in (0, 1], got ${nightLight}`);
  const night = KEYS[KEYS.length - 1];
  return { ...night, sunI: night.sunI * nightLight, skyI: night.skyI * nightLight };
}

let keysMemo: { nightLight: number; keys: Key[] } | null = null;

function keysFor(nightLight: number): Key[] {
  if (keysMemo?.nightLight !== nightLight) keysMemo = { nightLight, keys: [...KEYS.slice(0, -1), nightKey(nightLight)] };
  return keysMemo.keys;
}

function colorsAt(h: number, nightLight: number): Omit<Daylight, "dir" | "elevation"> {
  const keys = keysFor(nightLight);
  const hi = keys.findIndex((k) => k.h <= h);
  const a = hi === -1 ? keys[keys.length - 1] : keys[Math.max(0, hi - 1)];
  const b = hi === -1 ? a : keys[hi];
  const s = a === b ? 0 : (a.h - h) / (a.h - b.h);
  const mix = (x: number, y: number) =>
    new THREE.Color(x).lerp(new THREE.Color(y), s);
  return {
    sun: mix(a.sun, b.sun),
    sunIntensity: a.sunI + (b.sunI - a.sunI) * s,
    sky: mix(a.sky, b.sky),
    ground: mix(a.ground, b.ground),
    skyIntensity: a.skyI + (b.skyI - a.skyI) * s,
    fillIntensity: a.fillI + (b.fillI - a.fillI) * s,
    beam: a.beamI + (b.beamI - a.beamI) * s,
    glass: desaturate(mix(a.sun, b.sun).lerp(WHITE, a.glassWhite + (b.glassWhite - a.glassWhite) * s))
      .multiplyScalar(a.glassI + (b.glassI - a.glassI) * s),
  };
}

function desaturate(c: THREE.Color): THREE.Color {
  const hsl = c.getHSL({ h: 0, s: 0, l: 0 });
  return c.setHSL(hsl.h, hsl.s * GLASS_SATURATION, hsl.l);
}

const GOLDEN_HOUR_FROM = KEYS[1].h;
const INK_FULL_DAY: InkLight = { ...colorsAt(GOLDEN_HOUR_FROM, 1), elevation: GOLDEN_HOUR_FROM * DEG };

export function daylightAt(turn: number): Daylight {
  const { h, dir } = sunHeight(clockOf(turn).hour);
  const colors = colorsAt(h, TUNING.nightLight.value);
  if (h >= 0)
    return {
      ...colors,
      dir,
      elevation: Math.max(h, MIN_LIGHT_ELEVATION) * DEG,
    };
  const s = Math.min(1, -h / TWILIGHT);
  const x = dir.x + (MOON_DIR.x - dir.x) * s;
  const y = dir.y + (MOON_DIR.y - dir.y) * s;
  const len = Math.hypot(x, y);
  const elevation =
    MIN_LIGHT_ELEVATION + (MOON_ELEVATION - MIN_LIGHT_ELEVATION) * s;
  return {
    ...colors,
    dir: { x: x / len, y: y / len },
    elevation: elevation * DEG,
  };
}

const SHADOW_REACH = 80;
const LOADED_GROUND_METERS = (TERRAIN.vision.radius * TERRAIN.vision.farFactor + PERF.stream.leadTiles) * PHYSICS.metersPerTile;
const STEEPEST_SUN_STRETCH = 2;
const CASTER_DEPTH = LOADED_GROUND_METERS * STEEPEST_SUN_STRETCH;

const snapZ = new THREE.Vector3();
const snapX = new THREE.Vector3();
const snapY = new THREE.Vector3();
const snapF = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export function snapToShadowTexels(focus: V3, toLight: V3, texel: number): V3 {
  if (!(texel > 0) || !Number.isFinite(texel)) throw new Error(`Shadow texel must be positive, got ${texel}`);
  if (!Number.isFinite(focus.x + focus.y + focus.z + toLight.x + toLight.y + toLight.z))
    throw new Error("Shadow snap needs finite vectors");
  snapZ.set(toLight.x, toLight.y, toLight.z).normalize();
  snapX.crossVectors(UP, snapZ).normalize();
  snapY.crossVectors(snapZ, snapX);
  snapF.set(focus.x, focus.y, focus.z);
  const fx = snapF.dot(snapX);
  const fy = snapF.dot(snapY);
  snapF.addScaledVector(snapX, Math.round(fx / texel) * texel - fx).addScaledVector(snapY, Math.round(fy / texel) * texel - fy);
  return { x: snapF.x, y: snapF.y, z: snapF.z };
}

const BACKDROP = new THREE.Color(PAL.bg);
const NOON_REACH = KEYS[0].sunI + KEYS[0].skyI;

export function backdropAt(light: Daylight): THREE.Color {
  return BACKDROP.clone().multiplyScalar((light.sunIntensity + light.skyIntensity) / NOON_REACH);
}

export function lightShareAt(light: Daylight): number {
  return (light.sunIntensity + light.skyIntensity) / NOON_REACH;
}

export function lightScene(sun: THREE.DirectionalLight, sky: THREE.HemisphereLight, drawn: V3, light: Daylight, reach = SHADOW_REACH, aim: Daylight = light): void {
  const { camera, mapSize } = sun.shadow;
  coverShadow(camera, reach);
  const distance = reach + CASTER_DEPTH;
  const flat = Math.cos(aim.elevation);
  const horiz = flat * distance;
  const lift = Math.sin(aim.elevation);
  const texel = (camera.right - camera.left) / mapSize.x;
  const focus = snapToShadowTexels(drawn, { x: aim.dir.x * flat, y: lift, z: aim.dir.y * flat }, texel);
  sun.target.position.set(focus.x, focus.y, focus.z);
  sun.position.set(focus.x + aim.dir.x * horiz, focus.y + lift * distance, focus.z + aim.dir.y * horiz);
  sun.color.copy(light.sun);
  sun.intensity = light.sunIntensity;
  sky.color.copy(light.sky);
  sky.groundColor.copy(light.ground);
  sky.intensity = light.skyIntensity;
  MODEL_FILL.sync(light);
  syncInkLight(light, INK_FULL_DAY);
}

export function sunCasters(sun: THREE.DirectionalLight): THREE.OrthographicCamera | null {
  if (!sun.castShadow || sun.intensity <= 0) return null;
  sun.updateMatrixWorld();
  sun.target.updateMatrixWorld();
  sun.shadow.updateMatrices(sun);
  return sun.shadow.camera;
}

export function applySunQuality(sun: THREE.DirectionalLight, quality: ShadowQuality): void {
  const size = sunShadowSize(quality, sessionShape().shadowCap);
  sun.castShadow = quality !== "off";
  if (sun.shadow.mapSize.x === size) return;
  sun.shadow.mapSize.set(size, size);
  sun.shadow.map?.dispose();
  sun.shadow.map = null;
}

export function refreshLitMaterials(scene: THREE.Scene): void {
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) material.needsUpdate = true;
  });
}

export function sunLight(): THREE.DirectionalLight {
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  const size = sunShadowSize(graphics().shadows.value(), sessionShape().shadowCap);
  sun.shadow.mapSize.set(size, size);
  sun.shadow.normalBias = 0.3;
  sun.shadow.radius = SHADOW_SOFTNESS;
  coverShadow(sun.shadow.camera, SHADOW_REACH);
  graphics().shadows.subscribe((quality) => applySunQuality(sun, quality));
  applySunQuality(sun, graphics().shadows.value());
  return sun;
}

function coverShadow(camera: THREE.OrthographicCamera, reach: number): void {
  if (!(reach > 0 && Number.isFinite(reach))) throw new Error(`Shadow reach must be a finite positive number, got ${reach}`);
  if (camera.right === reach) return;
  Object.assign(camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: CASTER_DEPTH + 3 * reach });
  camera.updateProjectionMatrix();
}

const BEAM_COLOR = 0xfff2c8;
const BEAM_INTENSITY = 25;
const BEAM_DECAY = 0.4;
const BEAM_RANGE = 70;
const BEAM_ANGLE = 42 * DEG;
const BEAM_PENUMBRA = 0.6;
const BEAM_HEIGHT = 4;
export const SHADOW_BEAMS = 3;
const PLAIN_BEAMS = 1;
export const BEAM_CAP = SHADOW_BEAMS + PLAIN_BEAMS;
export const BEAM_SHADOW_MAP = 1024;
const BEAM_SHADOW_BIAS = 0.3;
const BEAM_AIM = { ahead: 30, down: 6 };

const GLOW_INTENSITY = 0.5;
const GLOW_RANGE = 4.5;
const GLOW_DECAY = 1;
const GLOW_HEIGHT = 3;

export function vehicleLampsOn(world: World, v: Vehicle, lightTurn: number): boolean {
  return v.id === world.player.vehicleId ? world.player.headlights : lampsOn(v.id, lightTurn);
}

export function lampsOn(id: string, lightTurn: number): boolean {
  const delay = 1 - hashStr(id);
  return !sunAt(Math.floor(lightTurn + 1 - delay));
}

export type LitVehicle = { chassisId: string; frame: VehicleFrame; on: boolean; player: boolean };

export function nightLightsWanted(turn: number, lit: Pick<LitVehicle, "on" | "player">[]): boolean {
  return !sunAt(turn) || lit.some((v) => !v.player && v.on);
}

const scratchRot = new THREE.Quaternion();
const scratchAt = new THREE.Vector3();

export function beamOrder(lit: LitVehicle[], truck: V3): LitVehicle[] {
  const dist = (v: LitVehicle) => Math.hypot(v.frame.pos.x - truck.x, v.frame.pos.y - truck.y, v.frame.pos.z - truck.z);
  return lit
    .flatMap((v, i) => (v.on ? [{ v, i, d: dist(v) }] : []))
    .sort((x, y) => x.d - y.d || (x.v.chassisId < y.v.chassisId ? -1 : x.v.chassisId > y.v.chassisId ? 1 : 0) || x.i - y.i)
    .map((e) => e.v);
}

export class VehicleLights {
  private readonly shadowed: THREE.SpotLight[] = [];
  private readonly plain: THREE.SpotLight[] = [];
  private glow: THREE.PointLight | null = null;

  constructor(
    private readonly scene: THREE.Scene,
    private spotShadows: boolean,
  ) {}

  setSpotShadows(on: boolean): void {
    if (on === this.spotShadows) return;
    this.spotShadows = on;
    for (const beam of this.shadowed) {
      beam.castShadow = on;
      if (on) this.dressShadow(beam);
      else {
        beam.shadow.map?.dispose();
        beam.shadow.map = null;
      }
    }
  }

  withNightPools(compile: () => void): void {
    const shadowed = this.shadowed.length;
    const plain = this.plain.length;
    const glow = this.glow !== null;
    this.aim(this.shadowed, [], true, 0, SHADOW_BEAMS);
    this.aim(this.plain, [], false, 0, PLAIN_BEAMS);
    this.addGlow();
    try {
      compile();
    } finally {
      this.trim(this.shadowed, shadowed);
      this.trim(this.plain, plain);
      if (!glow) this.removeGlow();
    }
  }

  sync(world: World, frames: Record<string, VehicleFrame>, lightTurn: number, reaches: (pos: V3) => boolean, truck: V3): void {
    const lit = world.vehicles
      .filter((v) => frames[v.id] && reaches(frames[v.id].pos))
      .map((v) => ({
        chassisId: v.chassisId,
        frame: frames[v.id],
        on: vehicleLampsOn(world, v, lightTurn),
        player: v.id === world.player.vehicleId,
      }));
    this.update(nightLightsWanted(world.turn, lit), daylightAt(lightTurn).beam, truck, lit);
  }

  update(night: boolean, beam: number, truck: V3, lit: LitVehicle[]): void {
    const order = beamOrder(lit, truck);
    const plainBeams = order.slice(SHADOW_BEAMS, SHADOW_BEAMS + PLAIN_BEAMS);
    if (!night) {
      this.removeGlow();
      this.trim(this.shadowed, Math.min(order.length, SHADOW_BEAMS));
      this.trim(this.plain, plainBeams.length);
    }
    this.aim(this.shadowed, order.slice(0, SHADOW_BEAMS), true, beam, night ? SHADOW_BEAMS : 0);
    this.aim(this.plain, plainBeams, false, beam, night ? PLAIN_BEAMS : 0);
    if (!night) return;
    this.addGlow().position.set(truck.x, truck.y + GLOW_HEIGHT, truck.z);
  }

  private addGlow(): THREE.PointLight {
    if (!this.glow) {
      this.glow = new THREE.PointLight(PAL.truckGlow, GLOW_INTENSITY, GLOW_RANGE, GLOW_DECAY);
      this.scene.add(this.glow);
    }
    return this.glow;
  }

  private trim(pool: THREE.SpotLight[], n: number): void {
    for (const beam of pool.splice(n)) {
      this.scene.remove(beam, beam.target);
      beam.dispose();
    }
  }

  private removeGlow(): void {
    if (!this.glow) return;
    this.scene.remove(this.glow);
    this.glow.dispose();
    this.glow = null;
  }

  private dressShadow(beam: THREE.SpotLight): void {
    beam.shadow.mapSize.set(BEAM_SHADOW_MAP, BEAM_SHADOW_MAP);
    beam.shadow.normalBias = BEAM_SHADOW_BIAS;
  }

  private newBeam(shadows: boolean): THREE.SpotLight {
    const beam = new THREE.SpotLight(BEAM_COLOR, 0, BEAM_RANGE, BEAM_ANGLE, BEAM_PENUMBRA, BEAM_DECAY);
    if (shadows && this.spotShadows) {
      beam.castShadow = true;
      this.dressShadow(beam);
    }
    this.scene.add(beam, beam.target);
    return beam;
  }

  private aim(pool: THREE.SpotLight[], vehicles: LitVehicle[], shadows: boolean, share: number, held: number): void {
    while (pool.length < Math.max(vehicles.length, held)) pool.push(this.newBeam(shadows));
    pool.forEach((beam, i) => {
      const v = vehicles[i];
      beam.intensity = v ? BEAM_INTENSITY * share : 0;
      if (v) this.aimAt(beam, v);
    });
  }

  private aimAt(beam: THREE.SpotLight, v: LitVehicle): void {
    const f = v.frame;
    const rot = scratchRot.set(f.rot.x, f.rot.y, f.rot.z, f.rot.w);
    const at = scratchAt.set(f.pos.x, f.pos.y, f.pos.z);
    const nose = frontBody(v.chassisId).half.x;
    beam.position.set(nose, BEAM_HEIGHT, 0).applyQuaternion(rot).add(at);
    beam.target.position.set(nose + BEAM_AIM.ahead, -BEAM_AIM.down, 0).applyQuaternion(rot).add(at);
  }
}

export const RADIO_LIGHT = {
  flashMs: 200,
  talkMs: 1200,
};

export type RadioCue = { start: number; end: number | null };

function closeStart(cue: RadioCue): number {
  return cue.end === null ? Infinity : Math.max(cue.end, cue.start + 4 * RADIO_LIGHT.flashMs);
}

function cueEnd(cue: RadioCue): number {
  return closeStart(cue) + 2 * RADIO_LIGHT.flashMs;
}

export function radioLit(cue: RadioCue, now: number): boolean {
  const f = RADIO_LIGHT.flashMs;
  if (now < cue.start) return false;
  const open = now - cue.start;
  if (open < 4 * f) return Math.floor(open / f) % 2 === 0;
  const close = now - closeStart(cue);
  if (close < 0) return true;
  return close >= f && close < 2 * f;
}

export class RadioLights {
  private readonly cues = new Map<string, RadioCue[]>();
  private noted: World | null = null;
  private notedShown = true;
  private calling = new Set<string>();
  private beacon = false;

  note(world: World, now: number, callShown = true): void {
    this.prune(now);
    if (world === this.noted && callShown === this.notedShown) return;
    const first = this.noted === null;
    const fresh = world !== this.noted;
    this.noted = world;
    this.notedShown = callShown;
    const onCall = new Set(callTrucks(world));
    const call = callShown ? onCall : new Set<string>();
    this.noteCall(call, now);
    if (!first && fresh) this.noteTalk(world, onCall, now);
    this.calling = call;
    this.beacon = world.player.beacon;
  }

  private noteCall(call: Set<string>, now: number): void {
    for (const id of call) if (!this.calling.has(id)) this.open(id, now);
    for (const id of this.calling) if (!call.has(id)) this.close(id, now);
  }

  private noteTalk(world: World, call: Set<string>, now: number): void {
    for (const id of radioSpeakers(world.events, world.player.vehicleId)) {
      if (!this.calling.has(id) && !call.has(id)) this.talk(id, now);
    }
    this.noteBeacon(world, call, now);
  }

  private noteBeacon(world: World, call: Set<string>, now: number): void {
    const switchedOn = world.player.beacon && !this.beacon;
    if (switchedOn && call.size === 0) this.talk(world.player.vehicleId, now);
  }

  lit(id: string, now: number): boolean {
    const list = this.cues.get(id);
    if (!list) return false;
    for (const cue of list) if (radioLit(cue, now)) return true;
    return false;
  }

  private open(id: string, now: number): void {
    const joined = this.joinable(id, now);
    if (joined) joined.end = null;
    else this.push(id, now, null);
  }

  private close(id: string, now: number): void {
    const last = this.cues.get(id)?.at(-1);
    if (last && last.end === null) last.end = now;
  }

  private talk(id: string, now: number): void {
    const joined = this.joinable(id, now);
    if (joined) {
      if (joined.end !== null) joined.end = Math.max(joined.end, now + RADIO_LIGHT.talkMs);
    } else this.push(id, now, now + RADIO_LIGHT.talkMs);
  }

  private joinable(id: string, now: number): RadioCue | null {
    const last = this.cues.get(id)?.at(-1);
    return last && now < closeStart(last) ? last : null;
  }

  private push(id: string, now: number, end: number | null): void {
    const list = this.cues.get(id) ?? [];
    const last = list.at(-1);
    const start = last ? Math.max(now, cueEnd(last) + RADIO_LIGHT.flashMs) : now;
    list.push({ start, end: end === null ? null : start + (end - now) });
    this.cues.set(id, list);
  }

  private prune(now: number): void {
    for (const [id, list] of this.cues) {
      while (list.length > 0 && cueEnd(list[0]) <= now) list.shift();
      if (list.length === 0) this.cues.delete(id);
    }
  }
}
