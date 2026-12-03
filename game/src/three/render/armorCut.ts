import * as THREE from 'three';
import { isShield, partDef, type PartDef, type ShieldDef } from '../../data/parts';
import { PHYSICS } from '../../data/physics';
import { TRUCK_LOOK } from '../../render/partLooks';
import { CLIP_TOLERANCE, cellRect, cellSteps, restOn, unitBody, type Body, type CellRect } from '../../sim/body';
import { isMounted, itemCells, itemSize, plateSide, type SideLetter } from '../../sim/grid';
import type { GridItem, Vehicle } from '../../sim/types';
import { armorModel, armorSkinX } from './armorLook';
import { clearPlates, fitRamToBumper, placedBounds, poseArmor, settleOnBody, SIDE_FACE, skinBox, type Placement } from './armorFit';
import { TOP_MARGIN, type TopCut } from './armorTop';
import { bodyFace, FACE_COLUMN, faceProfile, lowestFace, profileFace, profileGlassLine, profileGlassSetback, profileNoseTop, type FaceProfile } from './gunStand';

export type { Placement } from './armorFit';
export { armorMatrix, poseArmor } from './armorFit';
export { unitTopCut } from './armorTop';
export { armorModel } from './armorLook';
export type WheelCut = { center: THREE.Vector3; radius: number; halfWidth: number };
export type CutSpec = { wheels: WheelCut[]; lamps: THREE.Box3[]; top: TopCut; stripe: THREE.Color; stripeAt: number };
export type CutFace = 'plain' | 'capped' | 'striped';

const CORNER_DIGITS = 3;
const CAP_TONE = 1.05;
const STRIPE_HALF_WIDTH = 0.04;

export const CUT_SLOTS = { wheels: 6, lamps: 8 };

type Positions = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

export function cutSpec(wheels: readonly THREE.Box3[], lamps: readonly THREE.Box3[], half: Body['half'], look: typeof TRUCK_LOOK, top: TopCut, stripe: number): CutSpec {
  return {
    wheels: wheels.map((box) => wheelCut(box, look)),
    lamps: lamps.filter((island) => atEnd(island, half, look)).map((island) => lampWindow(island, look)),
    top,
    stripe: new THREE.Color(stripe),
    stripeAt: sideMiddle(half, look),
  };
}

function sideMiddle(half: Body['half'], look: typeof TRUCK_LOOK): number {
  const armorFloor = -half.y + look.armorRise;
  const bodyTop = half.y;
  return (armorFloor + bodyTop) / 2;
}

export function cutFace(mesh: THREE.Mesh): CutFace {
  if (mesh.userData.outline) return 'plain';
  return mesh.userData.surface === 'armor' ? 'striped' : 'capped';
}

function wheelCut(box: THREE.Box3, look: typeof TRUCK_LOOK): WheelCut {
  const size = box.getSize(new THREE.Vector3());
  return { center: box.getCenter(new THREE.Vector3()), radius: (size.y / 2) * look.cutScale, halfWidth: size.z / 2 };
}

function atEnd(island: THREE.Box3, half: Body['half'], look: typeof TRUCK_LOOK): boolean {
  return Math.abs(island.getCenter(new THREE.Vector3()).x) > half.x * look.lampEndShare;
}

function lampWindow(island: THREE.Box3, look: typeof TRUCK_LOOK): THREE.Box3 {
  const c = island.getCenter(new THREE.Vector3());
  const reach = island.getSize(new THREE.Vector3()).multiplyScalar(look.cutScale / 2);
  const front = c.x > 0;
  const x0 = front ? c.x - reach.x : c.x - look.lampReach;
  const x1 = front ? c.x + look.lampReach : c.x + reach.x;
  return new THREE.Box3(new THREE.Vector3(x0, c.y - reach.y, c.z - reach.z), new THREE.Vector3(x1, c.y + reach.y, c.z + reach.z));
}

class DisjointSet {
  private readonly parent: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
  }

  find(i: number): number {
    let root = i;
    while (this.parent[root] !== root) root = this.parent[root];
    return root;
  }

  join(a: number, b: number): void {
    this.parent[this.find(b)] = this.find(a);
  }
}

function cornersOf(pos: Positions): { cornerOf: number[]; count: number } {
  const known = new Map<string, number>();
  const cornerOf = Array.from({ length: pos.count }, (_, i) => {
    const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map((n) => n.toFixed(CORNER_DIGITS)).join(',');
    const id = known.get(key) ?? known.size;
    known.set(key, id);
    return id;
  });
  return { cornerOf, count: known.size };
}

function vertexOrder(geo: THREE.BufferGeometry, vertexCount: number): ArrayLike<number> {
  return geo.index ? geo.index.array : Array.from({ length: vertexCount }, (_, i) => i);
}

export function lampIslands(geo: THREE.BufferGeometry): THREE.Box3[] {
  const pos = geo.getAttribute('position');
  const { cornerOf, count } = cornersOf(pos);
  const order = vertexOrder(geo, pos.count);
  const sets = new DisjointSet(count);
  for (let n = 0; n + 2 < order.length; n += 3) {
    sets.join(cornerOf[order[n]], cornerOf[order[n + 1]]);
    sets.join(cornerOf[order[n]], cornerOf[order[n + 2]]);
  }
  const boxes = new Map<number, THREE.Box3>();
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const root = sets.find(cornerOf[i]);
    boxes.set(root, (boxes.get(root) ?? new THREE.Box3()).expandByPoint(p.fromBufferAttribute(pos, i)));
  }
  return [...boxes.values()];
}

const VERTEX_DECLARE = 'varying vec3 vCutPos;';
const VERTEX_SET = 'vCutPos = transformed;';
const FRAGMENT_DECLARE = `varying vec3 vCutPos;
uniform vec4 cutWheelAt[CUT_WHEELS];
uniform vec4 cutWheelHalfWidth[(CUT_WHEELS + 3) / 4];
uniform vec3 cutLampMin[CUT_LAMPS];
uniform vec3 cutLampMax[CUT_LAMPS];
uniform sampler2D cutTop;
uniform vec2 cutTopFirst;
uniform vec2 cutTopSize;
uniform float cutTopCell;
uniform vec3 cutStripe;
uniform float cutStripeAt;
float cutTopAt(ivec2 at) {
  return texelFetch(cutTop, clamp(at, ivec2(0), ivec2(cutTopSize) - 1), 0).r;
}
float cutTopHeight(vec3 p) {
  vec2 cell = vec2(p.x, -p.z) / cutTopCell - cutTopFirst - 0.5;
  ivec2 at = ivec2(floor(cell));
  vec2 f = cell - floor(cell);
  float low = mix(cutTopAt(at), cutTopAt(at + ivec2(1, 0)), f.x);
  float high = mix(cutTopAt(at + ivec2(0, 1)), cutTopAt(at + ivec2(1, 1)), f.x);
  return mix(low, high, f.y);
}`;
const FRAGMENT_DISCARD = `for (int i = 0; i < CUT_WHEELS; i++) {
  if (length(vCutPos.xy - cutWheelAt[i].xy) < cutWheelAt[i].w && sign(cutWheelAt[i].z) * (vCutPos.z - cutWheelAt[i].z) > -cutWheelHalfWidth[i / 4][i % 4]) discard;
}
for (int i = 0; i < CUT_LAMPS; i++) {
  if (all(greaterThan(vCutPos, cutLampMin[i])) && all(lessThan(vCutPos, cutLampMax[i]))) discard;
}
if (vCutPos.y > cutTopHeight(vCutPos) + ${TOP_MARGIN.toFixed(3)}) discard;`;

const CAP_FRAGMENT = `if (!gl_FrontFacing) gl_FragColor.rgb = diffuseColor.rgb * ${CAP_TONE.toFixed(2)};`;
const STRIPE_FRAGMENT = `float cutStripeAa = fwidth(vCutPos.y);
float cutStripeOff = abs(vCutPos.y - cutStripeAt);
diffuseColor.rgb = mix(diffuseColor.rgb, cutStripe, 1.0 - smoothstep(${STRIPE_HALF_WIDTH.toFixed(3)} - cutStripeAa, ${STRIPE_HALF_WIDTH.toFixed(3)} + cutStripeAa, cutStripeOff));`;

type CutUniforms = Record<string, THREE.IUniform>;

const uniformsOfSpec = new WeakMap<CutSpec, CutUniforms>();

function padded<T>(values: T[], slots: number, empty: () => T, what: string): T[] {
  if (values.length > slots) throw new Error(`Armor cut has ${values.length} ${what}, more than its ${slots} shader slots`);
  return [...values, ...Array.from({ length: slots - values.length }, empty)];
}

function packedByFour(values: number[]): THREE.Vector4[] {
  return Array.from({ length: Math.ceil(values.length / 4) }, (_, row) => new THREE.Vector4(...[0, 1, 2, 3].map((k) => values[row * 4 + k] ?? 0)));
}

function uniformsOf(spec: CutSpec): CutUniforms {
  const known = uniformsOfSpec.get(spec);
  if (known) return known;
  const wheels = padded(spec.wheels, CUT_SLOTS.wheels, () => ({ center: new THREE.Vector3(), radius: 0, halfWidth: 0 }), 'wheels');
  const lamps = padded(spec.lamps, CUT_SLOTS.lamps, () => new THREE.Box3(), 'lamps');
  const uniforms: CutUniforms = {
    cutWheelAt: { value: wheels.map((w) => new THREE.Vector4(w.center.x, w.center.y, w.center.z, w.radius)) },
    cutWheelHalfWidth: { value: packedByFour(wheels.map((w) => w.halfWidth)) },
    cutLampMin: { value: lamps.map((b) => b.min.clone()) },
    cutLampMax: { value: lamps.map((b) => b.max.clone()) },
    cutTop: { value: spec.top.texture },
    cutTopFirst: { value: spec.top.first },
    cutTopSize: { value: spec.top.size },
    cutTopCell: { value: spec.top.cell },
    cutStripe: { value: spec.stripe },
    cutStripeAt: { value: spec.stripeAt },
  };
  uniformsOfSpec.set(spec, uniforms);
  return uniforms;
}

function insertAfter(source: string, token: string, extra: string): string {
  if (!source.includes(token)) throw new Error(`Shader has no ${token} to cut at`);
  return source.replace(token, () => `${token}\n${extra}`);
}

export function withCut<M extends THREE.Material>(source: M, spec: CutSpec, face: CutFace = 'plain'): M {
  const own = source.clone() as M;
  const shaded = face !== 'plain' && !(own instanceof THREE.MeshDepthMaterial);
  if (face !== 'plain') own.side = THREE.DoubleSide;
  const before = source.onBeforeCompile;
  const sourceKey = source.customProgramCacheKey;
  const uniforms = uniformsOf(spec);
  own.defines = { ...source.defines, CUT_WHEELS: CUT_SLOTS.wheels, CUT_LAMPS: CUT_SLOTS.lamps };
  own.onBeforeCompile = (shader, renderer) => {
    before.call(own, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = insertAfter(insertAfter(shader.vertexShader, '#include <common>', VERTEX_DECLARE), '#include <project_vertex>', VERTEX_SET);
    shader.fragmentShader = insertAfter(insertAfter(shader.fragmentShader, '#include <common>', FRAGMENT_DECLARE), '#include <clipping_planes_fragment>', FRAGMENT_DISCARD);
    if (face === 'striped' && shaded) shader.fragmentShader = insertAfter(shader.fragmentShader, '#include <color_fragment>', STRIPE_FRAGMENT);
    if (shaded) shader.fragmentShader = insertAfter(shader.fragmentShader, '#include <tonemapping_fragment>', CAP_FRAGMENT);
  };
  own.customProgramCacheKey = () => `${sourceKey.call(source)}|armor-cut-${face}`;
  return own;
}

type PartItem = Extract<GridItem, { kind: 'part' }>;

const CELL = PHYSICS.cell;

const SIDE_YAW: Record<SideLetter, number> = { F: 0, B: Math.PI, R: -Math.PI / 2, L: Math.PI / 2 };

export function armorPlacement(v: Pick<Vehicle, 'chassisId' | 'items'>, item: PartItem, box: THREE.Box3, body: THREE.Object3D): Placement {
  const def = partDef(item.part.defId);
  if (!isShield(def)) throw new Error(`Part ${def.id} is not armor or an accessory`);
  const side = armorSide(v, item);
  return isMounted(v.chassisId, item) ? mountedArmorPlacement(v, item, def, side, box, body) : spareArmorPlacement(v, item, side, box);
}

export function drawnArmorPlacement(v: Pick<Vehicle, 'chassisId' | 'items'>, item: PartItem, box: THREE.Box3, body: THREE.Object3D): Placement {
  const at = armorPlacement(v, item, box, body);
  if (!isMounted(v.chassisId, item)) return at;
  const unit = cellRect(v.chassisId, itemCells(item)).unit;
  const def = partDef(item.part.defId);
  if (!isRam(def)) return at;
  const side = armorSide(v, item);
  const hull = unitBody(v.chassisId, unit);
  fitRamToBumper(at, box, body, side, hull.wheelY - PHYSICS.truck.settledSuspension, hull.wheelRadius);
  clearPlates(at, box, platesBehind(v, item, body), side);
  return at;
}

export function isRam(def: PartDef): boolean {
  return isShield(def) && (def as ShieldDef).look === 'ram';
}

export function cutToBody(def: PartDef): boolean {
  return isShield(def) && !isRam(def);
}

function armorSide(v: Pick<Vehicle, 'chassisId'>, item: PartItem): SideLetter {
  const size = itemSize(item);
  const side = plateSide(v.chassisId, item);
  const depthCells = ['F', 'B'].includes(side) ? size.h : size.w;
  if (depthCells !== 1) throw new Error(`Armor ${item.part.id} is ${depthCells} cells deep on side ${side}, expected 1`);
  return side;
}

const CUT_EDGE_INSET = 0.1;

function backedOffFromCuts(rested: CellRect, whole: CellRect): CellRect {
  const back = (lo: number, hi: number, wholeLo: number, wholeHi: number): [number, number] => {
    const cutLo = lo - wholeLo > 1e-6;
    const cutHi = wholeHi - hi > 1e-6;
    const inset = Math.min(CUT_EDGE_INSET, (hi - lo) / 4);
    return [cutLo ? lo + inset : lo, cutHi ? hi - inset : hi];
  };
  const [x0, x1] = back(rested.x0, rested.x1, whole.x0, whole.x1);
  const [z0, z1] = back(rested.z0, rested.z1, whole.z0, whole.z1);
  return { unit: rested.unit, x0, x1, z0, z1 };
}

function spareArmorPlacement(v: Pick<Vehicle, 'chassisId'>, item: PartItem, side: SideLetter, box: THREE.Box3): Placement {
  const whole = cellRect(v.chassisId, itemCells(item));
  const { rect: rested, y } = restOn(v.chassisId, whole);
  const rect = backedOffFromCuts(rested, whole);
  const dx = rect.x1 - rect.x0;
  const dz = rect.z1 - rect.z0;
  const size = box.getSize(new THREE.Vector3());
  const middle = box.getCenter(new THREE.Vector3());
  const scale = SIDE_FACE[side].axis === 'x' ? new THREE.Vector3(dx / size.x, 1, dz / size.z) : new THREE.Vector3(dz / size.x, 1, dx / size.z);
  const yaw = SIDE_YAW[side];
  const shiftX = middle.x * scale.x;
  const shiftZ = middle.z * scale.z;
  const pos = new THREE.Vector3((rect.x0 + rect.x1) / 2 - (shiftX * Math.cos(yaw) + shiftZ * Math.sin(yaw)), y, (rect.z0 + rect.z1) / 2 - (shiftZ * Math.cos(yaw) - shiftX * Math.sin(yaw)));
  return { pos, yaw, lean: 0, scale };
}

function mountedArmorPlacement(v: Pick<Vehicle, 'chassisId' | 'items'>, item: PartItem, def: ShieldDef, side: SideLetter, box: THREE.Box3, body: THREE.Object3D): Placement {
  const { axis, outward } = SIDE_FACE[side];
  const across = axis === 'x';
  const depthScale = depthScaleOf(def, box, across);
  const rect = cellRect(v.chassisId, itemCells(item));
  const half = unitBody(v.chassisId, rect.unit).half;
  const span = across ? rect.z1 - rect.z0 : rect.x1 - rect.x0;
  const scale = new THREE.Vector3(depthScale, 1, span / (Math.max(def.bulk.w, def.bulk.h) * CELL.across));
  const snug = half[axis] - TRUCK_LOOK.armorInset;
  const lateral: [number, number] = across ? [rect.z0, rect.z1] : [rect.x0, rect.x1];
  const seat = def.look === 'ram' ? ramSeat(body, axis, outward, lateral, box, half.y) : half.y - box.max.y;
  const pos = new THREE.Vector3((rect.x0 + rect.x1) / 2, seat + TRUCK_LOOK.armorRise, (rect.z0 + rect.z1) / 2);
  pos[axis] = outward * (snug - depthScale * box.min.x);
  const at: Placement = { pos, yaw: SIDE_YAW[side], lean: 0, scale };
  const placed = placedBounds(at, box);
  const placedLateral: [number, number] = across ? [placed.min.z, placed.max.z] : [placed.min.x, placed.max.x];
  const profile = faceProfile(body, axis, outward, placedLateral);
  const touchAt = (shift: number): number | null => bodyFace(body, axis, outward, placedLateral, [placed.min.y + shift, placed.max.y + shift]);
  const fail = (): never => {
    throw new Error(`Armor ${def.id} on side ${side} of ${v.chassisId} finds no height at its face`);
  };
  const shift = standShift({ profile, placed, touchAt, floor: -half.y + TRUCK_LOOK.armorRise, glassMatters: ['F', 'B'].includes(side), ram: def.look === 'ram', row: cellSteps(v.chassisId).row, fail });
  pos.y += shift;
  const upright = (): void => void (pos[axis] += outward * Math.min(0, outward * (touchAt(shift) as number) - snug));
  if (def.look === 'ram') upright();
  else settleOnBody(at, box, { profile, axis, toBodyTop: !across, skinX: armorSkinX(def.id), upright, fail });
  if (def.look !== 'ram') bedIntoNarrowRows(at, box, armorSkinX(def.id), body, side);
  if (def.kind === 'accessory') clearPlates(at, box, platesBehind(v, item, body), side);
  return at;
}

const BED_SLICES = 6;
const BED_MARGIN = 0.01;

function bedIntoNarrowRows(at: Placement, box: THREE.Box3, skinX: number, body: THREE.Object3D, side: SideLetter): void {
  const { axis, outward } = SIDE_FACE[side];
  const across = axis === 'x' ? 'z' : 'x';
  const placed = placedBounds(at, box);
  const skin = placedBounds(at, skinBox(box, skinX));
  const inner = outward > 0 ? skin.min[axis] : skin.max[axis];
  const from = placed.min[across];
  const width = (placed.max[across] - from) / BED_SLICES;
  const airs = Array.from({ length: BED_SLICES }, (_, i) => {
    const face = bodyFace(body, axis, outward, [from + i * width, from + (i + 1) * width], [placed.min.y, placed.max.y]);
    return face === null ? 0 : outward * (inner - face);
  });
  const room = CLIP_TOLERANCE + Math.min(0, ...airs) - BED_MARGIN;
  const sink = Math.max(0, Math.min(Math.max(0, ...airs), room));
  at.pos[axis] -= outward * sink;
}

function depthScaleOf(def: ShieldDef, box: THREE.Box3, across: boolean): number {
  if (across && def.look !== 'plates') return TRUCK_LOOK.armorDeepScale;
  return TRUCK_LOOK.armorDepth / thinDepthOf(def, box);
}

type Stand = { profile: FaceProfile; placed: THREE.Box3; touchAt: (shift: number) => number | null; floor: number; glassMatters: boolean; ram: boolean; row: number; fail: () => never };

const LONG_NOSE_ROWS = 5;

function standShift({ profile, placed, touchAt, floor, glassMatters, ram, row, fail }: Stand): number {
  const face = profileFace(profile, floor);
  if (face === null) return fail();
  const glass = glassMatters ? profileGlassLine(profile, floor, row) : null;
  const setback = glassMatters ? profileGlassSetback(profile, floor, row) : null;
  const nose = !ram && setback !== null && setback > LONG_NOSE_ROWS * row ? profileNoseTop(profile, floor, row) : null;
  const standsUnder = (ceiling: number | null) => (shift: number): boolean => {
    const touch = touchAt(shift);
    const atFace = touch !== null && profile.outward * (face - touch) <= row;
    return atFace && (ceiling === null || placed.max.y + shift <= ceiling);
  };
  const shifts = candidateShifts(profile, placed);
  const hood = nose === null || glass === null ? undefined : shifts.find(standsUnder(Math.min(nose + TRUCK_LOOK.armorRise, glass + row)));
  const found = hood ?? shifts.find(standsUnder(glass === null ? null : glass + row));
  if (found === undefined) return fail();
  return found;
}

function candidateShifts(profile: FaceProfile, placed: THREE.Box3): number[] {
  const top = profile.bottom + profile.reach.length * FACE_COLUMN;
  const down: number[] = [0];
  for (let shift = -FACE_COLUMN; placed.min.y + shift >= profile.bottom; shift -= FACE_COLUMN) down.push(shift);
  const up: number[] = [];
  for (let shift = FACE_COLUMN; placed.max.y + shift <= top + TRUCK_LOOK.armorRise; shift += FACE_COLUMN) up.push(shift);
  return [...down, ...up];
}

function ramSeat(body: THREE.Object3D, axis: 'x' | 'z', outward: number, lateral: [number, number], box: THREE.Box3, hull: number): number {
  const low = lowestFace(body, axis, outward, lateral);
  if (low === null) throw new Error(`Ram on the ${axis} axis has no body face in its span`);
  const height = box.max.y - box.min.y;
  const highest = Math.max(low, -hull + TRUCK_LOOK.armorRise);
  let best = { seat: low, air: Infinity };
  for (let bottom = low; bottom <= highest + 1e-6; bottom += RAM_SEAT_STEP) {
    const air = airBehind(body, axis, outward, lateral, [bottom, bottom + height]);
    if (air < best.air) best = { seat: bottom, air };
  }
  return best.seat - box.min.y;
}

const RAM_SEAT_STEP = 0.05;

function airBehind(body: THREE.Object3D, axis: 'x' | 'z', outward: number, lateral: [number, number], height: [number, number]): number {
  const outer = bodyFace(body, axis, outward, lateral, height);
  if (outer === null) return Infinity;
  let air = 0;
  for (let y = height[0]; y < height[1] - 1e-6; y += RAM_ROW) {
    const face = bodyFace(body, axis, outward, lateral, [y, Math.min(y + RAM_ROW, height[1])]);
    if (face === null || outward * (outer - face) > CLIP_TOLERANCE) air++;
  }
  return air;
}

const RAM_ROW = 0.1;

function platesBehind(v: Pick<Vehicle, 'chassisId' | 'items'>, item: PartItem, body: THREE.Object3D): THREE.Object3D | null {
  const cells = new Set(itemCells(item).map((c) => `${c.x},${c.y}`));
  const side = plateSide(v.chassisId, item);
  const plates = v.items.filter(
    (it): it is PartItem => it.kind === 'part' && partDef(it.part.defId).kind === 'armor' && isMounted(v.chassisId, it) && plateSide(v.chassisId, it) === side && itemCells(it).some((c) => cells.has(`${c.x},${c.y}`)),
  );
  if (plates.length === 0) return null;
  const group = new THREE.Group();
  for (const plate of plates) {
    const drawn = armorModel(plate.part.defId);
    poseArmor(drawn, armorPlacement(v, plate, new THREE.Box3().setFromObject(drawn), body));
    group.add(drawn);
  }
  group.updateMatrixWorld(true);
  return group;
}

function thinDepthOf(def: ShieldDef, box: THREE.Box3): number {
  const depth = box.max.x - box.min.x;
  const width = box.max.z - box.min.z;
  if (!(depth < width)) throw new Error(`Armor model of ${def.id} is ${depth.toFixed(2)} m deep and ${width.toFixed(2)} m wide, expected its thin axis along x`);
  return depth;
}
