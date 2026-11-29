import { PAD } from "../../config";
import { setPadMode } from "../input-mode";
import { controlTargets, itemInHand, emulatePadCapture, hoverAt, landingTarget, openingTarget, sameScreens, storyOnTop, screensNow, besideSidePanel, type ScreenMark, PadDrag, PadPress, PadRadial, PadReticle, pressKey, scrollAt, sendKey, stepTab, uncovered, zoomAt, zoomOpenMap, scrollList, within } from "./pad-dom";
import {
  choiceKey,
  cycledTarget,
  framesActive,
  INVENTORY_KEY,
  movedCursor,
  nearestTarget,
  padKeyOf,
  padRole,
  PadTracker,
  RADIAL_ENTRIES,
  isStrayClick,
  radialPick,
  readPads,
  sameControl,
  snapTarget,
  targetToward,
  turnKey,
  type PadButton,
  type PadEdges,
  type PadFrame,
  type PadPlace,
  type PadTarget,
  type Point,
  type Rect,
} from "./pad-model";

export type PadWorld = {
  open: () => boolean;
  menu: () => void;
  choices: () => boolean;
  targets: () => PadTarget[];
  surface: HTMLElement;
};

type Gamepads = () => readonly (Gamepad | null)[];
type PadSample = { frame: PadFrame; edges: PadEdges };

const DIRECTIONS: Partial<Record<PadButton, Point>> = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
const CYCLE: Partial<Record<PadButton, 1 | -1>> = { lb: -1, rb: 1 };
const ZOOM: Partial<Record<PadButton, number>> = { up: -1, down: 1 };
const TURN_ITEM_LABEL = "X";
const SCROLL_NUDGE_PX = 120;
const CLICK_LABEL: Record<PadPlace, string> = { world: "RT", screen: "A" };
const WAKE_ONLY: ReadonlySet<PadButton> = new Set(["a", "rt"]);
const NAVIGATES: ReadonlySet<PadButton> = new Set(["up", "down", "left", "right", "lb", "rb"]);

export class PadInput {
  private readonly tracker = new PadTracker(PAD.holdMs);
  private readonly reticle = new PadReticle();
  private readonly radial = new PadRadial(RADIAL_ENTRIES);
  private readonly press = new PadPress();
  private readonly drag = new PadDrag(() => this.world?.surface ?? null);
  private world: PadWorld | null = null;
  private active = false;
  private place: PadPlace = "screen";
  private controls: PadTarget[] = [];
  private controlsAt = -Infinity;
  private hoveredAt = -Infinity;
  private covered: ReadonlySet<string> = new Set();
  private targets: PadTarget[] = [];
  private stuck: string | null = null;
  private lost: PadTarget | null = null;
  private stuckTarget: PadTarget | null = null;
  private stuckScreens: ScreenMark[] = [];
  private relanding = false;
  private entering = false;
  private screens: ScreenMark[] = [];
  private parked = false;
  private steered = false;
  private sideShown = false;
  private waking = new Set<PadButton>();
  private samples: PadSample[] = [];
  private picked: number | null = null;
  private clicking: PadButton | null = null;
  private turning: PadButton | null = null;
  private last = 0;

  constructor(private readonly pads: Gamepads) {}

  start(): void {
    emulatePadCapture();
    for (const type of ["pointermove", "pointerdown", "keydown", "wheel"]) window.addEventListener(type, (e) => e.isTrusted && this.leave(), true);
    window.setInterval(() => this.sample(performance.now()), PAD.sampleMs);
    const loop = (): void => {
      this.tick(performance.now());
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  attachWorld(world: PadWorld): void {
    this.world = world;
  }

  private tick(now: number): void {
    this.step(now);
    if (this.active) this.reticle.draw();
  }

  private sample(now: number): void {
    const frame = readPads(this.pads(), PAD);
    const edges = this.tracker.step(frame, now);
    if (edges.pressed.length + edges.released.length + edges.heldNow.length > 0) this.samples.push({ frame, edges });
  }

  private step(now: number): void {
    const dt = Math.min(100, now - this.last);
    this.last = now;
    this.sample(now);
    for (const sample of this.samples.splice(0)) this.take(sample, now);
    const frame = this.tracker.frame();
    if (framesActive(frame)) this.enter(frame);
    if (!this.active) return;
    this.refresh(now);
    if (this.radial.isOpen()) return this.aimRadial(frame);
    this.steer(frame, dt);
  }

  private take({ frame, edges }: PadSample, now: number): void {
    const woken = this.awake(edges);
    if (framesActive(frame)) this.enter(frame);
    if (!this.active) return;
    this.refresh(now);
    if (this.radial.isOpen()) return this.steerRadial(frame, woken);
    this.runEdges(woken);
  }

  private awake(edges: PadEdges): PadEdges {
    const released = edges.released.filter((r) => !this.waking.delete(r.button));
    return { pressed: edges.pressed, released, heldNow: edges.heldNow.filter((b) => !this.waking.has(b)) };
  }

  private enter(frame: PadFrame): void {
    if (this.active) return;
    this.active = true;
    this.waking = new Set([...frame.down].filter((button) => WAKE_ONLY.has(button)));
    this.entering = true;
    this.reticle.show(true);
    setPadMode(true);
  }

  private leave(): void {
    if (!this.active) return;
    this.active = false;
    if (this.turning) sendKey("keyup", turnKey());
    this.turning = null;
    this.clicking = null;
    this.press.up(false);
    this.drag.end();
    this.radial.close();
    this.reticle.show(false);
    setPadMode(false);
  }

  private refresh(now: number): void {
    const place = this.placeNow();
    const moved = place !== this.place;
    if (moved || now - this.controlsAt >= this.refreshEvery(place)) this.refreshControls(now);
    this.targets = this.targetsIn(place);
    if (moved || this.entering) this.arrive(place, moved);
    this.place = place;
    this.reticle.clickLabel(CLICK_LABEL[place], this.turnLabel());
    this.follow();
  }

  private refreshEvery(place: PadPlace): number {
    return place === "world" ? PAD.worldRefreshMs : PAD.targetRefreshMs;
  }

  private turnLabel(): string | null {
    return this.press.pressing() && itemInHand() ? TURN_ITEM_LABEL : null;
  }

  private placeNow(): PadPlace {
    return this.world?.open() ? "world" : "screen";
  }

  private refreshControls(now: number): void {
    this.controls = controlTargets((node) => node === this.world?.surface);
    this.controlsAt = now;
    this.covered = this.coveredTargets();
    const screens = screensNow();
    if (screens.length > this.screens.length && this.placeNow() === "world") this.entering = true;
    this.screens = screens;
    this.followSidePanel();
  }

  private followSidePanel(): void {
    const spot = besideSidePanel();
    if (spot && !this.sideShown) this.visit(spot);
    this.sideShown = spot !== null;
  }

  private visit(spot: Point): void {
    this.stuck = null;
    this.reticle.place(spot, false);
    this.hover();
  }

  private targetsIn(place: PadPlace): PadTarget[] {
    if (place !== "world" || !this.world) return this.controls;
    return [...this.world.targets().filter((target) => !this.covered.has(target.key)), ...this.controls];
  }

  private coveredTargets(): ReadonlySet<string> {
    if (!this.world || this.placeNow() !== "world") return new Set();
    const surface = this.world.surface;
    return new Set(this.world.targets().filter((target) => !uncovered(target, surface)).map((target) => target.key));
  }

  private arrive(place: PadPlace, moved: boolean): void {
    this.entering = false;
    if (moved || place === "screen") return this.landOnScreen(place);
    if (this.screens.length > 0) this.landInWorld();
  }

  private landInWorld(): void {
    this.lost = null;
    this.relanding = true;
    this.reland();
  }

  private landOnScreen(place: PadPlace): void {
    if (place === "world") return this.stayPut();
    this.lost = null;
    this.relanding = true;
    this.reland();
  }


  private stayPut(): void {
    this.relanding = false;
    this.stuck = null;
  }

  private follow(): void {
    const target = this.stuck === null ? undefined : this.targets.find((t) => t.key === this.stuck);
    if (target) this.stuckTarget = target;
    else if (this.stuck !== null) this.loseStuck();
    if (this.relanding) return this.reland();
    if (target) this.reticle.place({ x: target.x, y: target.y }, true);
  }

  private loseStuck(): void {
    this.stuck = null;
    if (this.place !== "screen" || this.press.pressing()) return;
    this.lost = sameScreens(this.stuckScreens, this.screens) ? this.stuckTarget : null;
    this.relanding = true;
  }

  private reland(): void {
    if (this.screens.length === 0) return;
    const same = this.sameAsLost();
    if (same) return this.moveTo(same);
    const land = landingTarget(this.targets) ?? this.withoutStory();
    if (!land) return;
    this.lost = null;
    this.moveTo(land);
  }

  private sameAsLost(): PadTarget | null {
    return this.lost ? sameControl(this.lost, this.targets, PAD.snapPx) : null;
  }

  private withoutStory(): PadTarget | null {
    if (storyOnTop()) return null;
    if (this.lost) return nearestTarget(this.reticle.where(), this.targets, PAD.snapPx);
    return openingTarget(this.targets) ?? this.fallback();
  }

  private fallback(): PadTarget | null {
    return nearestTarget(this.reticle.where(), this.targets, Infinity);
  }


  private moveTo(target: PadTarget): void {
    this.stuck = target.key;
    this.stuckTarget = target;
    this.stuckScreens = this.screens;
    this.reticle.place({ x: target.x, y: target.y }, true);
    this.carry(target);
  }

  private runEdges(edges: PadEdges): void {
    this.refreshAfter(edges);
    for (const button of edges.pressed) if (!this.waking.has(button)) this.pressed(button);
    for (const button of edges.heldNow) if (button === "y") this.openRadial();
    for (const release of edges.released) this.released(release.button, release.held);
  }

  private refreshAfter(edges: PadEdges): void {
    if (edges.pressed.some((b) => NAVIGATES.has(b))) this.relanding = false;
    if (edges.pressed.length + edges.released.length > 0) this.controlsAt = -Infinity;
  }

  private pressed(button: PadButton): void {
    const role = padRole(button, this.place);
    if (role === "click") return this.pressClick(button);
    if (role === "turn") return this.pressTurn(button);
    if (button === "y") return;
    if (this.place === "world") return this.pressedInWorld(button);
    this.pressedOnScreen(button);
  }

  private pressClick(button: PadButton): void {
    if (this.clicking) return;
    this.clicking = button;
    this.reticle.pressed(true);
    this.press.down(this.reticle.where());
  }

  private pressTurn(button: PadButton): void {
    if (this.turning) return;
    this.turning = button;
    sendKey("keydown", turnKey());
  }

  private pressedInWorld(button: PadButton): void {
    if (button === "menu") return this.world?.menu();
    const cycle = CYCLE[button];
    if (cycle) return this.cycle(cycle);
    const zoom = ZOOM[button];
    if (zoom) return this.zoom(zoom);
    this.pressWorldKey(button);
  }

  private pressWorldKey(button: PadButton): void {
    const key = padKeyOf(button, "world");
    if (key && !isStrayClick(button, this.tracker.frame())) pressKey(key);
  }

  private zoom(step: number): void {
    if (this.world) zoomAt(this.world.surface, step * PAD.zoomStep);
  }

  private pressedOnScreen(button: PadButton): void {
    const cycle = CYCLE[button];
    if (cycle) return void stepTab(this.reticle.where(), cycle);
    if (this.zoomsMap(button)) return;
    const direction = DIRECTIONS[button];
    if (direction) return this.jump(direction);
    const key = padKeyOf(button, "screen");
    if (key) pressKey(key);
  }

  private zoomsMap(button: PadButton): boolean {
    const zoom = ZOOM[button];
    return zoom !== undefined && zoomOpenMap(this.reticle.where(), zoom * PAD.zoomStep);
  }

  private jump(direction: Point): void {
    const nudge = direction.y * SCROLL_NUDGE_PX;
    const list = scrollList(this.reticle.where(), nudge);
    if (list) return this.stepList(direction, list, nudge);
    const near = this.toward(direction, this.targets) ?? this.toward(direction, this.targets, true);
    if (near) return this.moveTo(near);
    this.scroll(nudge);
  }

  private stepList(direction: Point, list: Rect, nudge: number): void {
    if (this.stepInside(direction, list)) return;
    this.scroll(nudge);
    this.refreshControls(this.last);
    this.targets = this.targetsIn(this.place);
    this.stepInside(direction, list);
  }

  private stepInside(direction: Point, list: Rect): boolean {
    const near = this.toward(direction, this.targets.filter((t) => within(list, t)));
    if (near) this.moveTo(near);
    return near !== null;
  }

  private toward(direction: Point, targets: readonly PadTarget[], wide = false): PadTarget | null {
    const stuck = this.stuck === null ? undefined : this.targets.find((t) => t.key === this.stuck);
    return targetToward(stuck ?? this.reticle.where(), targets, direction, wide);
  }

  private scroll(nudge: number): void {
    scrollAt(this.reticle.where(), nudge);
    this.controlsAt = -Infinity;
  }

  private cycle(step: 1 | -1): void {
    if (this.world?.choices()) return pressKey(choiceKey(step));
    this.cycleTrucks(step);
  }

  private cycleTrucks(step: 1 | -1): void {
    const trucks = this.targets.filter((t) => t.kind === "truck");
    const own = this.targets.find((t) => t.kind === "own") ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const next = cycledTarget(trucks, own, this.stuck, step);
    if (next) this.moveTo(next);
  }

  private released(button: PadButton, held: boolean): void {
    if (button === this.clicking) return this.releaseClick(held);
    if (button === this.turning) return this.releaseTurn();
    if (button === "y" && !held) pressKey(INVENTORY_KEY);
  }

  private releaseClick(held: boolean): void {
    this.clicking = null;
    this.reticle.pressed(false);
    this.press.up(!held);
  }

  private releaseTurn(): void {
    this.turning = null;
    sendKey("keyup", turnKey());
  }

  private steerRadial(frame: PadFrame, edges: PadEdges): void {
    this.aimRadial(frame);
    if (edges.pressed.includes("b")) return this.closeRadial();
    if (!edges.released.some((r) => r.button === "y")) return;
    this.closeRadial();
    const entry = this.picked === null ? null : RADIAL_ENTRIES[this.picked];
    if (entry) pressKey(entry);
  }

  private aimRadial(frame: PadFrame): void {
    this.picked = radialPick(frame.left, RADIAL_ENTRIES.length, PAD.radialPick) ?? this.picked;
    this.radial.highlight(this.picked);
  }

  private openRadial(): void {
    this.picked = null;
    this.radial.open();
    this.reticle.show(false);
  }

  private closeRadial(): void {
    this.radial.close();
    this.reticle.show(this.active);
    this.parked = true;
  }

  private steer(frame: PadFrame, dt: number): void {
    this.steerReticle(frame, dt);
    this.steerView(frame, dt);
  }

  private steerReticle(frame: PadFrame, dt: number): void {
    const { left } = frame;
    if (left.x === 0 && left.y === 0) return this.rest();
    if (this.parked) return;
    this.steered = true;
    this.stuck = null;
    this.relanding = false;
    const at = this.reticle.where();
    const over = nearestTarget(at, this.targets, 0);
    const next = movedCursor(at, { stick: left, dtMs: dt, pxPerS: PAD.cursorPxPerS, slowNear: PAD.cursorSlowNear, bounds: { width: window.innerWidth, height: window.innerHeight } }, over);
    this.reticle.place(next, nearestTarget(next, this.targets, 0) !== null);
    this.carry(next);
  }

  private rest(): void {
    const letGo = this.steered;
    this.parked = false;
    this.steered = false;
    if (this.stuck !== null || this.relanding || this.press.pressing()) return;
    if (letGo) return this.settle();
    this.hoverInWorld();
  }

  private settle(): void {
    const near = snapTarget(this.reticle.where(), this.targets, this.place, PAD.snapPx);
    if (near) return this.moveTo(near);
    this.hoverInWorld();
  }

  private hoverInWorld(): void {
    if (this.place !== "world" || this.last - this.hoveredAt < PAD.targetRefreshMs) return;
    this.hoveredAt = this.last;
    this.hover();
  }

  private steerView(frame: PadFrame, dt: number): void {
    const { right } = frame;
    const still = right.x === 0 && right.y === 0;
    if (this.place !== "world") return still ? undefined : scrollAt(this.reticle.where(), (right.y * PAD.scrollPxPerS * dt) / 1000);
    if (still) return this.drag.end();
    const px = (PAD.panPxPerS * dt) / 1000;
    this.drag.by(-right.x * px, -right.y * px);
  }

  private hover(): void {
    if (!this.press.pressing()) hoverAt(this.reticle.where());
  }

  private carry(at: Point): void {
    if (this.press.pressing()) return this.press.move(at);
    this.hover();
  }
}

export function startPad(): PadInput {
  const input = new PadInput(() => (typeof navigator.getGamepads === "function" ? navigator.getGamepads() : []));
  input.start();
  return input;
}
