
import * as THREE from 'three';
import { PHYSICS } from '../../data/physics';
import { CHASE_VIEW, DEFAULT_ZOOM, TURNING_VIEW, VIEW } from '../../data/view';
import type { V3 } from '../../phys/frames';
import { angleDiff, type Vec } from '../../sim/vec';
import { fovSetting, type ViewMode } from '../../ui/camera-setting';

const S = PHYSICS.metersPerTile;
export const VIEW_METERS = 72;
export const CAMERA_DIR = new THREE.Vector3(-VIEW.screenUp.x, VIEW.rise, -VIEW.screenUp.y).normalize();
const OFFSET = CAMERA_DIR.clone().multiplyScalar(300);
export const TOWARD_CAMERA: Vec = { x: OFFSET.x / Math.hypot(OFFSET.x, OFFSET.z), y: OFFSET.z / Math.hypot(OFFSET.x, OFFSET.z) };
export const ZOOM = { min: 0.35, max: 4 };
const FOLLOW_TAU_MS = 250;
const LEAD = 0.5;
const LEAD_TAU_MS = 3000;
const VIEW_EDGE = 0.8;
export const OPENING_YAW = Math.atan2(-OFFSET.z, -OFFSET.x);
const OFFSET_ACROSS = Math.hypot(OFFSET.x, OFFSET.z);
export const SIN_ELEVATION = OFFSET.y / OFFSET.length();
const COS_ELEVATION = Math.sqrt(1 - SIN_ELEVATION * SIN_ELEVATION);

export class CameraRig {
  readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
  readonly lens = new THREE.PerspectiveCamera(fovSetting().degrees(), 1, CHASE_VIEW.nearMeters, CHASE_VIEW.farMeters);
  private chasing = false;
  private chaseYaw = OPENING_YAW;
  private center = new THREE.Vector3();
  private chase = new THREE.Vector3();
  private target: V3 | null = null;
  private heading: number | null = null;
  private groundRight = new THREE.Vector3();
  private groundUp = new THREE.Vector3();
  private offset = new THREE.Vector3();
  private lead = new THREE.Vector2();
  private moveLead = true;
  private pointInView = false;
  private viewMoved = false;
  private tether: { at: V3; radius: number } | null = null;
  private zoom = DEFAULT_ZOOM;
  private warned = false;
  private ray = new THREE.Raycaster();
  private rect: { left: number; top: number; width: number; height: number } | null = null;

  get camera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    return this.chasing ? this.lens : this.ortho;
  }

  isChasing(): boolean {
    return this.chasing;
  }

  chaseAlong(yaw: number | null): void {
    this.chasing = yaw !== null;
    if (yaw !== null) this.chaseYaw = yaw;
  }

  constructor(private view: HTMLElement) {
    this.turnTo(OPENING_YAW);
    this.ortho.position.copy(this.center).add(this.offset);
    this.ortho.lookAt(this.center);
    this.resize();
  }

  resize(): void {
    this.rect = null;
    const w = this.view.clientWidth;
    const h = this.view.clientHeight;
    if (!(w > 0 && h > 0)) return;
    const half = VIEW_METERS / 2 / this.zoom;
    const aspect = w / h;
    this.lens.aspect = aspect;
    this.lens.updateProjectionMatrix();
    Object.assign(
      this.ortho,
      aspect >= 1 ? { left: -half * aspect, right: half * aspect, top: half, bottom: -half } : { left: -half, right: half, top: half / aspect, bottom: -half / aspect },
    );
    const { left, right, top, bottom } = this.ortho;
    if (![left, right, top, bottom].every(Number.isFinite)) throw new Error(`Camera view extents must be finite, got zoom ${this.zoom}`);
    this.ortho.updateProjectionMatrix();
  }

  private refuse(what: string, value: number): void {
    if (this.warned) return;
    this.warned = true;
    console.warn(`Camera ignored an unusable ${what} number from the browser: ${value}`);
  }

  turnTo(yaw: number): void {
    this.groundUp.set(Math.cos(yaw), 0, Math.sin(yaw));
    this.groundRight.set(-Math.sin(yaw), 0, Math.cos(yaw));
    this.offset.set(-Math.cos(yaw) * OFFSET_ACROSS, OFFSET.y, -Math.sin(yaw) * OFFSET_ACROSS);
  }

  follow(p: V3 | null, heading: number | null = null, moveLead = true): void {
    this.target = p;
    this.heading = heading;
    this.moveLead = moveLead;
  }

  pointLeftView(p: V3): boolean {
    const v = new THREE.Vector3(p.x, p.y, p.z).project(this.camera);
    const inView = Math.max(Math.abs(v.x), Math.abs(v.y)) <= VIEW_EDGE;
    const left = this.pointInView && !inView && !this.viewMoved;
    this.pointInView = inView;
    this.viewMoved = false;
    return left;
  }

  private leadShare(heading: number): THREE.Vector2 {
    const hx = Math.cos(heading);
    const hz = Math.sin(heading);
    const sx = hx * this.groundRight.x + hz * this.groundRight.z;
    const sy = (hx * this.groundUp.x + hz * this.groundUp.z) * SIN_ELEVATION;
    const len = Math.hypot(sx, sy);
    const toEdge = Math.min(this.ortho.right / Math.abs(sx / len), this.ortho.top / Math.abs(sy / len));
    return new THREE.Vector2((LEAD * toEdge * sx) / len / this.ortho.right, (LEAD * toEdge * sy) / len / this.ortho.top);
  }

  private leadMeters(): THREE.Vector3 {
    return this.groundRight.clone()
      .multiplyScalar(this.lead.x * this.ortho.right)
      .addScaledVector(this.groundUp, (this.lead.y * this.ortho.top) / SIN_ELEVATION);
  }

  private keepInFrame(target: V3): void {
    const dx = target.x - this.center.x;
    const dy = target.y - this.center.y;
    const dz = target.z - this.center.z;
    const along = (axis: THREE.Vector3) => dx * axis.x + dz * axis.z;
    const sx = along(this.groundRight) / this.ortho.right;
    const sy = (along(this.groundUp) * SIN_ELEVATION + dy * COS_ELEVATION) / this.ortho.top;
    const excessX = sx - Math.min(VIEW_EDGE, Math.max(-VIEW_EDGE, sx));
    const excessY = sy - Math.min(VIEW_EDGE, Math.max(-VIEW_EDGE, sy));
    if (excessX === 0 && excessY === 0) return;
    const shift = this.groundRight.clone()
      .multiplyScalar(excessX * this.ortho.right)
      .addScaledVector(this.groundUp, (excessY * this.ortho.top) / SIN_ELEVATION);
    this.center.add(shift);
    this.chase.add(shift);
  }

  leash(at: V3, radius: number): void {
    if (!(radius > 0 && Number.isFinite(radius))) throw new Error(`Camera leash radius must be a finite positive number, got ${radius}`);
    this.tether = { at, radius };
    this.clampToLeash();
  }

  panBy(dxPx: number, dyPx: number): void {
    if (!(this.view.clientWidth > 0) || this.chasing) return;
    if (!Number.isFinite(dxPx) || !Number.isFinite(dyPx)) return this.refuse("pan", Number.isFinite(dxPx) ? dyPx : dxPx);
    this.target = null;
    this.heading = null;
    this.viewMoved = true;
    const metersPerPixel = (this.ortho.right - this.ortho.left) / this.view.clientWidth;
    const right = new THREE.Vector3().setFromMatrixColumn(this.ortho.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.ortho.matrixWorld, 1);
    right.y = 0;
    right.normalize();
    up.y = 0;
    up.normalize();
    this.center.addScaledVector(right, -dxPx * metersPerPixel).addScaledVector(up, dyPx * metersPerPixel);
    this.clampToLeash();
  }

  private clampToLeash(): void {
    if (!this.tether) return;
    const { at, radius } = this.tether;
    const dx = this.center.x - at.x;
    const dz = this.center.z - at.z;
    const d = Math.hypot(dx, dz);
    if (d <= radius) return;
    this.center.x = at.x + (dx / d) * radius;
    this.center.z = at.z + (dz / d) * radius;
  }

  zoomBy(wheelDeltaY: number): void {
    this.zoomByFactor(Math.exp(-wheelDeltaY * 0.001));
  }

  zoomByFactor(factor: number): void {
    if (!(factor > 0 && Number.isFinite(factor))) return this.refuse("zoom", factor);
    this.viewMoved = true;
    this.zoom = Math.min(ZOOM.max, Math.max(ZOOM.min, this.zoom * factor));
    this.resize();
  }

  setZoom(zoom: number): void {
    if (!(zoom >= ZOOM.min && zoom <= ZOOM.max)) throw new Error(`Zoom ${zoom} is outside ${ZOOM.min}..${ZOOM.max}`);
    this.zoom = zoom;
    this.resize();
  }

  private aimRay(clientX: number, clientY: number): void {
    const rect = this.view.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
  }

  hitDistance(clientX: number, clientY: number, object: THREE.Object3D | null): number | null {
    if (!object) return null;
    this.aimRay(clientX, clientY);
    return this.ray.intersectObject(object, true)[0]?.distance ?? null;
  }

  groundUnder(clientX: number, clientY: number, ground: THREE.Object3D): Vec | null {
    this.aimRay(clientX, clientY);
    const hit = this.ray.intersectObject(ground, true)[0];
    return hit ? { x: hit.point.x / S, y: hit.point.z / S } : null;
  }

  focus(): V3 {
    return { x: this.center.x, y: this.center.y, z: this.center.z };
  }

  groundReach(): number {
    if (this.chasing) return CHASE_VIEW.shadowReachMeters;
    return Math.hypot(this.ortho.right, this.ortho.top / SIN_ELEVATION);
  }

  screenOf(p: V3): { x: number; y: number } {
    const point = new THREE.Vector3(p.x, p.y, p.z);
    const behind = this.chasing && point.clone().applyMatrix4(this.lens.matrixWorldInverse).z >= 0;
    const v = point.project(this.camera);
    const rect = (this.rect ??= this.view.getBoundingClientRect());
    if (behind) return { x: rect.left - rect.width, y: rect.top + rect.height * 2 };
    return { x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (1 - (v.y * 0.5 + 0.5)) * rect.height };
  }

  dropLead(): void {
    this.lead.set(0, 0);
  }

  readPlace(): void {
    this.rect = this.view.getBoundingClientRect();
  }

  tick(dtMs: number): void {
    if (this.chasing) return this.tickChase(dtMs);
    if (this.target) {
      const k = 1 - Math.exp(-dtMs / FOLLOW_TAU_MS);
      const leadGoal = this.heading === null ? new THREE.Vector2() : this.leadShare(this.heading);
      if (this.moveLead) this.lead.lerp(leadGoal, 1 - Math.exp(-dtMs / LEAD_TAU_MS));
      this.chase.lerp(new THREE.Vector3(this.target.x, this.target.y, this.target.z).add(this.leadMeters()), k);
      this.center.lerp(this.chase, k);
      this.keepInFrame(this.target);
    } else {
      this.chase.copy(this.center);
    }
    this.ortho.position.copy(this.center).add(this.offset);
    this.ortho.lookAt(this.center);
  }

  private chaseDistance(): number {
    const fov = fovSetting().degrees();
    if (this.lens.fov !== fov) {
      this.lens.fov = fov;
      this.lens.updateProjectionMatrix();
    }
    return CHASE_VIEW.framingMeters / Math.tan((fov * Math.PI) / 360);
  }

  private tickChase(dtMs: number): void {
    if (this.target) this.center.lerp(new THREE.Vector3(this.target.x, this.target.y, this.target.z), 1 - Math.exp(-dtMs / FOLLOW_TAU_MS));
    this.chase.copy(this.center);
    const distance = this.chaseDistance() / this.zoom;
    const pitch = (CHASE_VIEW.pitchDeg * Math.PI) / 180;
    const back = distance * Math.cos(pitch);
    const aim = new THREE.Vector3(this.center.x, this.center.y + CHASE_VIEW.aimHeightMeters, this.center.z);
    this.lens.position.set(aim.x - Math.cos(this.chaseYaw) * back, aim.y + distance * Math.sin(pitch), aim.z - Math.sin(this.chaseYaw) * back);
    this.lens.lookAt(aim);
    this.lens.focus = distance;
    this.lens.updateMatrixWorld();
  }
}

export type LeadAim = { kind: "along"; heading: number } | { kind: "hold" } | { kind: "center" };

export function leadAim(auto: boolean, onOrder: boolean, heading: number | null): LeadAim {
  if (!auto || !onOrder) return { kind: "center" };
  return heading === null ? { kind: "hold" } : { kind: "along", heading };
}

export class TruckFollow {
  private readonly yaw = new ViewYaw(OPENING_YAW);
  private following = true;
  private recentering = true;
  private dangerSeen = false;

  constructor(
    private rig: CameraRig,
    readonly keyPan: KeyPan,
    canvas: HTMLElement,
  ) {
    let from: { x: number; y: number } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 2) from = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener("pointermove", (e) => {
      if (!from) return;
      this.pan(e.clientX - from.x, e.clientY - from.y);
      from = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener("pointerup", () => (from = null));
  }

  pan(dxPx: number, dyPx: number): void {
    this.rig.panBy(dxPx, dyPx);
    this.following = false;
  }

  isFollowing(): boolean {
    return this.following;
  }

  recenter(): void {
    this.resume();
    this.rig.dropLead();
  }

  private resume(): void {
    this.following = true;
    this.recentering = true;
  }

  release(): void {
    this.following = false;
  }

  noteDanger(danger: boolean): void {
    if (danger && !this.dangerSeen) this.resume();
    this.dangerSeen = danger;
  }

  update(truck: TruckPose, aim: LeadAim, dtMs: number, worldMs: number, view: ViewMode): void {
    const playing = worldMs > 0;
    if (this.keyPan.pan(this.rig, dtMs)) this.following = false;
    if (playing) this.recentering = false;
    this.turn(truck, view, worldMs);
    this.track(truck.pos, aim, playing);
    this.rig.tick(this.recentering ? dtMs : worldMs);
    if (this.rig.pointLeftView(truck.pos)) this.resume();
  }

  private track(truck: V3, aim: LeadAim, playing: boolean): void {
    if (this.following) this.aim(truck, aim, playing);
  }

  private turn(truck: TruckPose, view: ViewMode, worldMs: number): void {
    if (view === "isometric") {
      this.yaw.reset(truck.heading);
      return this.rig.chaseAlong(null);
    }
    this.rig.chaseAlong(this.yaw.follow(truck, worldMs));
  }

  private aim(truck: V3, aim: LeadAim, playing: boolean): void {
    const heading = aim.kind === "along" ? aim.heading : null;
    this.rig.follow(truck, heading, playing && aim.kind !== "hold");
  }
}

const KEY_PAN_DIRECTIONS: Record<string, { x: number; y: number }> = {
  KeyW: { x: 0, y: -1 },
  KeyA: { x: -1, y: 0 },
  KeyS: { x: 0, y: 1 },
  KeyD: { x: 1, y: 0 },
};
const KEY_PAN_PX_PER_S = 1000;

export class KeyPan {
  private held = new Set<string>();
  private speed = 1;

  constructor(ignore: (e: KeyboardEvent) => boolean) {
    window.addEventListener("keydown", (e) => {
      if (e.code in KEY_PAN_DIRECTIONS && !ignore(e)) this.held.add(e.code);
    });
    window.addEventListener("keyup", (e) => this.held.delete(e.code));
    window.addEventListener("blur", () => this.held.clear());
  }

  setSpeed(factor: number): void {
    if (!(factor > 0 && Number.isFinite(factor))) throw new Error(`Key pan speed must be a finite positive number, got ${factor}`);
    this.speed = factor;
  }

  pan(rig: CameraRig, dtMs: number): boolean {
    let x = 0;
    let y = 0;
    for (const code of this.held) {
      x += KEY_PAN_DIRECTIONS[code].x;
      y += KEY_PAN_DIRECTIONS[code].y;
    }
    const len = Math.hypot(x, y);
    if (len === 0) return false;
    const px = (KEY_PAN_PX_PER_S * this.speed * Math.max(0, dtMs)) / 1000;
    rig.panBy((-x / len) * px, (-y / len) * px);
    return true;
  }
}

export type TruckPose = { pos: V3; heading: number };

export class ViewYaw {
  private yaw: number;
  private rate = 0;
  private last: TruckPose | null = null;

  constructor(start: number) {
    this.yaw = start;
  }

  get value(): number {
    return this.yaw;
  }

  reset(heading: number): void {
    this.yaw = heading;
    this.rate = 0;
    this.last = null;
  }

  follow(pose: TruckPose, worldMs: number): number {
    const last = this.last;
    if (!(worldMs > 0)) return this.yaw;
    this.last = { pos: { ...pose.pos }, heading: pose.heading };
    if (!last) return this.yaw;
    return this.chase(angleDiff(this.yaw, this.goal(last, pose, worldMs)), worldMs / 1000);
  }

  private goal(last: TruckPose, pose: TruckPose, ms: number): number {
    const travel = travelOf(last, pose, ms);
    const spin = Math.abs(angleDiff(last.heading, pose.heading)) / (ms / 1000);
    return travel.share < 1 && spin > TURNING_VIEW.holdSpinRadPerS ? this.yaw : travel.heading;
  }

  private chase(gap: number, dt: number): number {
    const smooth = TURNING_VIEW.smoothMs / 1000;
    const omega = 2 / smooth;
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const reach = TURNING_VIEW.maxTurnRadPerS * smooth;
    const behind = Math.max(-reach, Math.min(reach, gap));
    const pull = (this.rate - omega * behind) * dt;
    this.rate = (this.rate - omega * pull) * decay;
    const cap = TURNING_VIEW.maxTurnRadPerS * dt;
    const step = Math.max(-cap, Math.min(cap, behind - (behind - pull) * decay));
    if (Math.abs(step) === cap) this.rate = step / dt;
    this.yaw += step;
    return this.yaw;
  }
}

function travelOf(last: TruckPose, now: TruckPose, ms: number): { heading: number; share: number } {
  const vx = ((now.pos.x - last.pos.x) * 1000) / ms;
  const vz = ((now.pos.z - last.pos.z) * 1000) / ms;
  const forward = vx * Math.cos(now.heading) + vz * Math.sin(now.heading);
  if (forward <= TURNING_VIEW.travelBelowMps) return { heading: now.heading, share: 0 };
  const share = Math.min(1, (forward - TURNING_VIEW.travelBelowMps) / (TURNING_VIEW.travelAboveMps - TURNING_VIEW.travelBelowMps));
  return { heading: now.heading + angleDiff(now.heading, Math.atan2(vz, vx)) * share, share };
}
