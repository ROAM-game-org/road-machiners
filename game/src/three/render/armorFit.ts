import * as THREE from 'three';
import { CLIP_TOLERANCE } from '../../sim/body';
import type { SideLetter } from '../../sim/grid';
import { TRUCK_LOOK } from '../../render/partLooks';
import { STEEPEST_LEAN } from './armorTop';
import { bodyFace, FACE_COLUMN, type FaceProfile } from './gunStand';

export type Placement = { pos: THREE.Vector3; yaw: number; lean: number; scale: THREE.Vector3 };

export function armorMatrix(at: Placement): THREE.Matrix4 {
  return new THREE.Matrix4().compose(at.pos, new THREE.Quaternion().setFromEuler(new THREE.Euler(0, at.yaw, at.lean)), at.scale);
}

export function poseArmor(obj: THREE.Object3D, at: Placement): void {
  obj.position.copy(at.pos);
  obj.rotation.set(0, at.yaw, at.lean);
  obj.scale.copy(at.scale);
}

export const SIDE_FACE: Record<SideLetter, { axis: 'x' | 'z'; outward: 1 | -1 }> = {
  F: { axis: 'x', outward: 1 },
  B: { axis: 'x', outward: -1 },
  R: { axis: 'z', outward: 1 },
  L: { axis: 'z', outward: -1 },
};

export function placedBounds(at: Placement, box: THREE.Box3): THREE.Box3 {
  return box.clone().applyMatrix4(armorMatrix(at));
}

export function fitRamToBumper(at: Placement, box: THREE.Box3, body: THREE.Object3D, side: SideLetter, hubY: number, wheelRadius: number): void {
  if (SIDE_FACE[side].axis !== 'x') throw new Error(`Ram on side ${side}: rams mount only on the front and back`);
  const placed = placedBounds(at, box);
  const underside = new THREE.Box3().setFromObject(body).min.y;
  const bottom = Math.max(underside, hubY - (placed.max.y - placed.min.y) / 2, hubY - wheelRadius + TRUCK_LOOK.ramGroundGap);
  at.pos.y += bottom - placed.min.y;
  pullToBody(at, box, body, side);
}

function pullToBody(at: Placement, box: THREE.Box3, body: THREE.Object3D, side: SideLetter): void {
  const { axis, outward } = SIDE_FACE[side];
  const across = axis === 'x' ? 'z' : 'x';
  const placed = placedBounds(at, box);
  const face = bodyFace(body, axis, outward, [placed.min[across], placed.max[across]], [placed.min.y, placed.max.y]);
  if (face === null) throw new Error(`Ram on side ${side} finds no body face at its height to sit against`);
  const gap = outward * ((outward > 0 ? placed.min[axis] : placed.max[axis]) - face);
  if (gap > 0) at.pos[axis] -= outward * gap;
}

export function clearPlates(at: Placement, box: THREE.Box3, plates: THREE.Object3D | null, side: SideLetter): void {
  if (plates === null) return;
  const { axis, outward } = SIDE_FACE[side];
  const across = axis === 'x' ? 'z' : 'x';
  const placed = placedBounds(at, box);
  const lateral: [number, number] = [placed.min[across], placed.max[across]];
  const [foot, head] = innerEdge(at, box, axis, outward);
  const innerAt = (y: number): number => foot.out + ((y - foot.y) / (head.y - foot.y)) * (head.out - foot.out);
  const shortfalls: number[] = [];
  for (let bottom = placed.min.y; bottom < placed.max.y - 1e-6; bottom += FACE_COLUMN) {
    const y = bottom + FACE_COLUMN / 2;
    const face = y >= foot.y && y <= head.y ? bodyFace(plates, axis, outward, lateral, [bottom, bottom + FACE_COLUMN]) : null;
    if (face !== null) shortfalls.push(outward * face - innerAt(y));
  }
  if (shortfalls.length === 0) return;
  const shortfall = Math.max(...shortfalls);
  if (shortfall > 0) at.pos[axis] += outward * shortfall;
}

type Row = { index: number; y: number; reach: number };
type Span = { bottom: number; top: number };

export type Settle = { profile: FaceProfile; axis: 'x' | 'z'; toBodyTop: boolean; skinX: number; upright: () => void; fail: () => never };

export function settleOnBody(at: Placement, box: THREE.Box3, { profile, axis, toBodyTop, skinX, upright, fail }: Settle): void {
  const placed = placedBounds(at, box);
  const found = FACE_FILLS.map((fill) => faceIn(profile, placed, toBodyTop ? bodyTop(profile, fill) : placed.max.y, fill)).find((f) => f !== null);
  if (!found) return upright();
  coverFace(at, box, found.face, found.span, fail);
  touchFace(at, skinBox(box, skinX), found.face, axis, profile.outward);
}

const FACE_FILLS = [0.5, 0];

export function skinBox(box: THREE.Box3, skinX: number): THREE.Box3 {
  const skin = box.clone();
  skin.min.x = skinX;
  return skin;
}

function faceIn(profile: FaceProfile, placed: THREE.Box3, top: number | null, fill: number): { face: Row[]; span: Span } | null {
  const face = top === null ? null : tallestFace(profileRows(profile, placed.min.y, top, fill));
  if (top === null || face === null) return null;
  return { face, span: { bottom: Math.max(placed.min.y, face[0].y - FACE_COLUMN / 2), top: Math.min(top, (face.at(-1) as Row).y + FACE_COLUMN / 2) } };
}

function bodyTop(profile: FaceProfile, fill: number): number | null {
  const highest = profileRows(profile, -Infinity, Infinity, fill).at(-1);
  return highest === undefined ? null : highest.y + FACE_COLUMN / 2;
}

function profileRows(profile: FaceProfile, bottom: number, top: number, fill: number): Row[] {
  return profile.reach.flatMap((reach, index) => {
    const y = profile.bottom + (index + 0.5) * FACE_COLUMN;
    return reach !== null && profile.fill[index] >= fill && y >= bottom && y <= top ? [{ index, y, reach }] : [];
  });
}

function tallestFace(rows: Row[]): Row[] | null {
  const faces = facesOf(rows);
  if (faces.length === 0) return null;
  const outer = (face: Row[]): number => Math.max(...face.map((r) => r.reach));
  return faces.reduce((best, face) => (face.length > best.length || (face.length === best.length && outer(face) > outer(best)) ? face : best));
}

function facesOf(rows: Row[]): Row[][] {
  const faces: Row[][] = [];
  for (const row of rows) {
    const last = faces.at(-1)?.at(-1);
    if (last && row.index === last.index + 1 && Math.abs(row.reach - last.reach) <= FACE_COLUMN) (faces.at(-1) as Row[]).push(row);
    else faces.push([row]);
  }
  return faces;
}

function coverFace(at: Placement, box: THREE.Box3, face: Row[], span: Span, fail: () => never): void {
  at.lean = leanOf(face, span);
  const thickness = (box.max.x - box.min.x) * at.scale.x;
  const length = box.max.y - box.min.y;
  at.scale.y = (span.top - span.bottom - thickness * Math.sin(at.lean)) / (length * Math.cos(at.lean));
  if (!(at.scale.y > 0)) return fail();
  at.pos.y += span.bottom - placedBounds(at, box).min.y;
}

function leanOf(face: Row[], span: Span): number {
  const low = face[0];
  const high = face.at(-1) as Row;
  const lean = Math.atan2(low.reach - high.reach, high.y - low.y);
  return lean > 0 && (span.top - span.bottom) * Math.sin(lean) > CLIP_TOLERANCE ? Math.min(lean, STEEPEST_LEAN) : 0;
}

function touchFace(at: Placement, box: THREE.Box3, face: Row[], axis: 'x' | 'z', outward: number): void {
  const [foot, head] = innerEdge(at, box, axis, outward);
  const innerAt = (y: number): number => foot.out + ((y - foot.y) / (head.y - foot.y)) * (head.out - foot.out);
  const gap = Math.min(...face.map((r) => innerAt(r.y) - r.reach));
  at.pos[axis] -= outward * gap;
}

function innerEdge(at: Placement, box: THREE.Box3, axis: 'x' | 'z', outward: number): { y: number; out: number }[] {
  const middle = (box.min.z + box.max.z) / 2;
  const matrix = armorMatrix(at);
  return [box.min.y, box.max.y].map((y) => {
    const p = new THREE.Vector3(box.min.x, y, middle).applyMatrix4(matrix);
    return { y: p.y, out: outward * p[axis] };
  });
}
