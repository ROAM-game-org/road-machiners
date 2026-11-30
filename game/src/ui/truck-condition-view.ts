import type { TruckPaint } from "../data/chassis";
import { isShield, partDef } from "../data/parts";
import { conditionItems, PX_PER_METER } from "../three/render/portraitPixels";
import { CardGesture } from "./card-gesture";
import { CardZoom, densityCap, fitClearOf, fitZoom, type Point, type Size } from "./card-zoom";
import { wheelZoomFactor } from "./map-geometry";
import { spanOf } from "../sim/body";
import type { Vehicle } from "../sim/types";
import { chassisSize, type Glow, type Portrait, type TruckPortraits } from "../three/render/truckPortrait";
import { bindAttr, unbindAttr } from "../text/language";
import { t, verbatim } from "../text/msg";
import { workMeterEl } from "./cards";
import { el } from "./dom";
import { tipPlacement } from "./tip-placement";
import { ConditionPlan } from "./condition-plan";
import { conditionLabel, TruckConditionReadout } from "./hud-readout";
import { token } from "./tokens";
import { registerTipSource } from "./touch-tip";
import "./truck-condition.css";

const CELL = 30;
const METERS_PER_CELL = 0.65;
const FLASH_MS = 300;
const FLASH_TURNS = 2;
const FLASH_HOLD = 0.65;
const WHEEL_MODES = 3;

type ConditionPart = ReturnType<TruckConditionReadout["update"]>[number];
export type PartWork = { partId: string; done: number };
type Drawing = Portrait | ConditionPlan;
export type ZoomState = { canZoomIn: boolean; canZoomOut: boolean };
export type ConditionOptions = { magnify?: (state: ZoomState) => void; clearCorner?: HTMLElement };

const TIP_GAP = 2;

function boundsOf(drawing: Drawing, partId: string): { x: number; y: number; width: number; height: number } {
  if (drawing instanceof ConditionPlan) return drawing.boundsOf(partId);
  return drawing.footprint(partId);
}
export type ConditionAim = { marks: ReadonlyMap<string, number[]>; pick: (partId: string) => void };

function encoded(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("A truck portrait layer could not be encoded")))));
}

function withUrl(portrait: Portrait, canvas: HTMLCanvasElement, use: (url: string) => void): void {
  const pending = portrait.masks.get(canvas) ?? encoded(canvas);
  portrait.masks.set(canvas, pending);
  void pending.then(use);
}

function wholeOf(portrait: Portrait, canvas: HTMLCanvasElement): Glow {
  return { canvas, x: 0, y: 0, width: portrait.width, height: portrait.height };
}

function placeGlow(node: HTMLElement, portrait: Portrait, glow: Glow): HTMLElement {
  node.style.left = `${(100 * glow.x) / portrait.width}%`;
  node.style.top = `${(100 * glow.y) / portrait.height}%`;
  node.style.width = `${(100 * glow.width) / portrait.width}%`;
  node.style.height = `${(100 * glow.height) / portrait.height}%`;
  return node;
}

function layerImage(className: string, portrait: Portrait, glow: Glow, tier: string): HTMLElement {
  const copy = el("canvas", { class: className, "data-tier": tier, "aria-hidden": "true" }) as HTMLCanvasElement;
  copy.width = glow.canvas.width;
  copy.height = glow.canvas.height;
  const ctx = copy.getContext("2d");
  if (!ctx) throw new Error("No 2d canvas context for a truck portrait layer");
  ctx.drawImage(glow.canvas, 0, 0);
  return placeGlow(copy, portrait, glow);
}

function maskedLayer(className: string, portrait: Portrait, glow: Glow): HTMLElement {
  const layer = el("div", { class: className });
  withUrl(portrait, glow.canvas, (url) => {
    layer.style.setProperty("-webkit-mask-image", `url("${url}")`);
    layer.style.setProperty("mask-image", `url("${url}")`);
  });
  return placeGlow(layer, portrait, glow);
}

let alarmColor: string | null = null;

function alarm(): string {
  alarmColor ??= getComputedStyle(document.documentElement).getPropertyValue("--alarm").trim();
  if (!alarmColor) throw new Error("The --alarm color is not set, so a hit cannot flash");
  return alarmColor;
}

function flashLayer(portrait: Portrait, glow: Glow): HTMLElement {
  const flash = layerImage("cond-flash", portrait, glow, "ok") as HTMLCanvasElement;
  const ctx = flash.getContext("2d");
  if (!ctx) throw new Error("No 2d canvas context for a hit flash");
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = alarm();
  ctx.fillRect(0, 0, flash.width, flash.height);
  return flash;
}

export function edgedWhenHealthy(defId: string): boolean {
  const def = partDef(defId);
  return isShield(def) || def.kind === "weapon" || (def.kind === "core" && def.role === "wheel");
}

function glowLayers(portrait: Portrait, parts: ConditionPart[]): HTMLElement[] {
  const glowing = parts.filter((part) => part.tier !== "ok" || edgedWhenHealthy(part.defId));
  return glowing.map((part) => layerImage("cond-glow", portrait, portrait.glow(part.id, part.tier), part.tier));
}

function haloLayers(portrait: Portrait, parts: ConditionPart[]): HTMLElement[] {
  const lit = parts.filter((part) => part.tier !== "ok");
  return lit.map((part) => layerImage("cond-halo", portrait, portrait.glow(part.id, part.tier), part.tier));
}

function hatchLayers(portrait: Portrait, parts: ConditionPart[]): HTMLElement[] {
  return parts.filter((part) => part.tier === "broken").map((part) => maskedLayer("cond-hatch", portrait, portrait.glow(part.id, part.tier)));
}

function layersFor(portrait: Portrait, parts: ConditionPart[]): HTMLElement[] {
  return [
    layerImage("cond-body", portrait, wholeOf(portrait, portrait.body), "ok"),
    ...haloLayers(portrait, parts),
    layerImage("cond-parts", portrait, wholeOf(portrait, portrait.parts), "ok"),
    ...glowLayers(portrait, parts),
    ...hatchLayers(portrait, parts),
  ];
}

function tipRows(part: ConditionPart): HTMLElement[] {
  return [
    el("span", {}, part.name),
    el("span", { class: part.percent === 0 ? "num bad" : "num" }, part.percent === 0 ? t("cond.broken") : t("setting.percent", { n: part.percent })),
  ];
}

function doneOf(working: PartWork | null | undefined, partId: string): number | null {
  return working?.partId === partId ? working.done : null;
}

function markFor(guns: number[] | undefined, done: number | null): HTMLElement | null {
  if (!guns && done === null) return null;
  const body = el("div", { class: "condition-mark-body" });
  if (guns) body.append(el("span", { class: "condition-aim", title: t("condition.aimedBy", { guns: verbatim(guns.join(", ")) }) }, verbatim(guns.join(" "))));
  if (done !== null) body.append(workMeterEl(done));
  return el("div", { class: "condition-mark" }, body);
}

function pxToken(name: string): number {
  const value = token(name);
  const alias = value.match(/^var\((--[a-z0-9-]+)\)$/);
  const px = parseFloat(alias ? token(alias[1]!) : value);
  if (!Number.isFinite(px)) throw new Error(`tokens: ${name} is ${value}, not a length in px`);
  return px;
}

function placeAt(node: HTMLElement, center: { x: number; y: number }, scale: number): void {
  node.style.left = `${center.x * scale}px`;
  node.style.top = `${center.y * scale}px`;
}

export class TruckConditionView {
  readonly root = el("div", { class: "truck-condition", "aria-label": t("condition.panel") });
  private readonly stage = el("div", { class: "condition-stage" });
  private readonly layers = el("div", { class: "condition-layers crt-picture" });
  private readonly outline = el("div", { class: "condition-hover crt-picture" });
  private readonly marks = el("div", { class: "condition-marks" });
  private readonly flashes = el("div", { class: "condition-flashes crt-picture" });
  private readonly hit = el("div", { class: "condition-hit" });
  private readonly tipBody = el("div", { class: "condition-tip-body tooltip" });
  private readonly tip = el("div", { class: "condition-tip" }, this.tipBody);
  private readonly readout = new TruckConditionReadout();
  private drawing: Drawing | null = null;
  private plan: { key: string; plan: ConditionPlan } | null = null;
  private size: { width: number; height: number } | null = null;
  private last: { vehicle: Vehicle; playerPaint: TruckPaint; aim: ConditionAim | undefined; working: PartWork | null | undefined } | null = null;
  private layered: Drawing | null = null;
  private layerKey = "";
  private parts: ConditionPart[] = [];
  private aim: ConditionAim | undefined;
  private scale = 1;
  private lengthZoom = 1;
  private heightCap = Number.POSITIVE_INFINITY;
  private hoverId: string | null = null;
  private pointerType = "mouse";
  private pressedId: string | null = null;
  private readonly zoom: CardZoom | null;
  private readonly gesture: CardGesture | null;
  private box: HTMLElement | null = null;
  private fitted = false;
  private swallowClick = false;
  private zoomState: ZoomState | null = null;

  constructor(private readonly portraits: TruckPortraits, private readonly maxLength: number | null, private readonly options: ConditionOptions = {}) {
    this.zoom = options.magnify ? new CardZoom() : null;
    this.gesture = this.zoom ? new CardGesture({ pan: (dx, dy) => this.panBy(dx, dy), zoom: (factor, at) => this.zoomAt(factor, at) }) : null;
    this.stage.append(this.layers, this.outline, this.marks, this.flashes, this.hit, this.tip);
    this.root.append(this.stage);
    this.hit.addEventListener("pointerdown", (e) => this.pressed(e));
    this.hit.addEventListener("pointermove", (e) => this.moved(e));
    this.hit.addEventListener("pointerleave", (e) => this.left(e));
    this.hit.addEventListener("click", (e) => this.clicked(e));
    registerTipSource(this.hit, () => el("div", { class: "tooltip-row" }, ...this.tipRowsOfPress()));
    this.tip.style.display = "none";
    portraits.onReady((vehicleId) => {
      if (this.last?.vehicle.id === vehicleId) this.render(this.last.vehicle, this.last.playerPaint, this.last.aim, this.last.working);
    });
  }

  private naturalSize(): { width: number; height: number } {
    if (!this.size) throw new Error("The condition view has no truck drawn yet");
    const pad = pxToken("--cond-pad");
    return { width: this.size.width * this.scale + 2 * pad, height: this.size.height * this.scale + 2 * pad };
  }

  fitTo(box: HTMLElement): void {
    if (this.zoom && this.box !== box) this.listenForZoom(box);
    this.box = box;
    const outline = parseFloat(token("--space-4"));
    const natural = this.naturalSize();
    const room = contentBox(box);
    const inner = { width: room.width - outline, height: room.height - outline };
    if (inner.width <= 0 || inner.height <= 0) return;
    const cap = densityCap(this.scale, window.devicePixelRatio);
    const fit = this.options.clearCorner ? fitClearOf(inner, natural, cap, cornerTaken(box, this.options.clearCorner)) : fitZoom(inner, natural, cap);
    if (!this.zoom) return this.setZoom(fit);
    this.zoom.refit(fit, room, natural, PX_PER_METER * this.scale);
    this.fitted = true;
    this.apply();
  }

  zoomStep(direction: 1 | -1): void {
    if (!this.zoom || !this.fitted) return;
    this.zoom.step(direction);
    this.apply();
  }

  resetZoom(): void {
    if (!this.zoom) return;
    this.zoom.reset();
    if (this.fitted) this.apply();
  }

  private apply(): void {
    if (!this.zoom) return;
    const total = this.zoom.total();
    const pan = this.zoom.pan();
    const magnified = this.zoom.magnified();
    this.setZoom(total);
    this.stage.style.translate = `${pan.x / total}px ${pan.y / total}px`;
    if (this.box) this.box.style.touchAction = magnified ? "none" : "pan-y";
    this.root.classList.toggle("magnified", magnified);
    this.tellZoomState();
  }

  private tellZoomState(): void {
    if (!this.zoom || !this.options.magnify) return;
    const state = { canZoomIn: this.zoom.canZoomIn(), canZoomOut: this.zoom.canZoomOut() };
    if (this.zoomState?.canZoomIn === state.canZoomIn && this.zoomState.canZoomOut === state.canZoomOut) return;
    this.zoomState = state;
    this.options.magnify(state);
  }

  private pixelRatio(): number {
    if (!this.box || this.box.offsetWidth === 0) return 1;
    return this.box.getBoundingClientRect().width / this.box.offsetWidth;
  }

  private fromCenter(clientX: number, clientY: number): Point {
    if (!this.box) throw new Error("The condition view has no screen to zoom in");
    const rect = this.box.getBoundingClientRect();
    const k = this.pixelRatio();
    return { x: (clientX - (rect.left + rect.width / 2)) / k, y: (clientY - (rect.top + rect.height / 2)) / k };
  }

  private panBy(dx: number, dy: number): void {
    if (!this.zoom || !this.fitted) return;
    const k = this.pixelRatio();
    this.zoom.panBy(dx / k, dy / k);
    this.apply();
  }

  private zoomAt(factor: number, at: Point): void {
    if (!this.zoom || !this.fitted) return;
    this.zoom.zoomAt(factor, this.fromCenter(at.x, at.y));
    this.apply();
  }

  endGesture(): void {
    this.gesture?.cancel();
    this.swallowClick = false;
  }

  private listenForZoom(box: HTMLElement): void {
    box.style.touchAction = "pan-y";
    box.style.userSelect = "none";
    box.addEventListener("dragstart", (e) => e.preventDefault());
    box.addEventListener("wheel", (e) => this.wheeled(e), { passive: false });
    box.addEventListener("pointerdown", (e) => this.gesture?.down(e.pointerId, e.clientX, e.clientY));
    box.addEventListener("pointermove", (e) => this.dragged(e, box));
    box.addEventListener("pointerup", (e) => this.released(e));
    box.addEventListener("pointercancel", (e) => this.released(e));
  }

  private dragged(e: PointerEvent, box: HTMLElement): void {
    if (!this.gesture?.move(e.pointerId, e.clientX, e.clientY)) return;
    box.setPointerCapture(e.pointerId);
    this.focus(null);
  }

  private wheeled(e: WheelEvent): void {
    if (!this.zoom || !this.fitted) return;
    if (!Number.isFinite(e.deltaY) || e.deltaY === 0 || e.deltaMode < 0 || e.deltaMode >= WHEEL_MODES) return;
    const factor = wheelZoomFactor(e.deltaY, e.deltaMode);
    if (factor < 1 && !this.zoom.canZoomOut()) return;
    e.preventDefault();
    this.zoomAt(factor, { x: e.clientX, y: e.clientY });
    this.focus(this.partUnder(e));
  }

  private released(e: PointerEvent): void {
    this.swallowClick = this.gesture?.up(e.pointerId) ?? false;
  }

  private setZoom(zoom: number): void {
    this.root.style.zoom = String(zoom);
    this.root.style.setProperty("--cond-unzoom", String(1 / zoom));
  }

  capHeight(height: number): void {
    this.heightCap = height;
    if (this.size && this.maxLength !== null) this.setZoom(this.cappedZoom());
  }

  private fitLength(length: number): void {
    if (this.maxLength === null) return;
    this.lengthZoom = Math.min(1, this.maxLength / length);
    this.setZoom(this.cappedZoom());
  }

  private cappedZoom(): number {
    return Math.max(0, Math.min(this.lengthZoom, this.heightCap / this.naturalSize().height));
  }

  render(vehicle: Vehicle, playerPaint: TruckPaint, aim?: ConditionAim, working?: PartWork | null): void {
    const drawing = this.portraits.refused() ? this.planOf(vehicle) : this.portraits.shown(vehicle, playerPaint);
    this.drawing = drawing;
    this.last = { vehicle, playerPaint, aim, working };
    this.aim = aim;
    this.parts = this.readout.update(vehicle);
    const drawn = drawing ? this.parts.filter((part) => drawing.has(part.id)) : [];
    const length = 2 * spanOf(vehicle.chassisId).half.x;
    this.scale = CELL / (PX_PER_METER * METERS_PER_CELL);
    this.size = drawing ?? chassisSize(vehicle.chassisId);
    if (!this.zoom) this.fitLength(length);
    this.stage.style.width = `${this.size.width * this.scale}px`;
    this.stage.style.height = `${this.size.height * this.scale}px`;
    this.root.classList.toggle("aimable", aim !== undefined);
    this.paintLayers(drawing, drawn);
    this.paintMarks(drawing, drawn, aim, working);
    if (drawing) for (const part of drawn.filter((p) => p.hit)) this.flash(drawing, part);
    if (this.zoom && this.box) this.fitTo(this.box);
    this.focus(this.parts.some((p) => p.id === this.hoverId) ? this.hoverId : null);
  }

  private planOf(vehicle: Vehicle): ConditionPlan {
    const items = conditionItems(vehicle);
    const key = `${vehicle.id}|${vehicle.chassisId}|${items.map((item) => `${item.part.id}:${item.x}:${item.y}:${item.rot}`).join(",")}`;
    if (this.plan?.key !== key) this.plan = { key, plan: new ConditionPlan(vehicle.chassisId, items) };
    return this.plan.plan;
  }

  private paintLayers(drawing: Drawing | null, drawn: ConditionPart[]): void {
    const key = drawn.map((part) => `${part.id}:${part.tier}`).join(",");
    if (this.layered === drawing && this.layerKey === key) return;
    this.layered = drawing;
    this.layerKey = key;
    this.layers.replaceChildren(...(drawing ? this.layersOf(drawing, drawn) : []));
  }

  private layersOf(drawing: Drawing, drawn: ConditionPart[]): HTMLElement[] {
    return drawing instanceof ConditionPlan ? drawing.layers(drawn, this.scale) : layersFor(drawing, drawn);
  }

  private paintMarks(drawing: Drawing | null, drawn: ConditionPart[], aim: ConditionAim | undefined, working: PartWork | null | undefined): void {
    if (!drawing) return this.marks.replaceChildren();
    const nodes: HTMLElement[] = [];
    for (const part of drawn) {
      const mark = markFor(aim?.marks.get(part.id), doneOf(working, part.id));
      if (!mark) continue;
      placeAt(mark, drawing.centerOf(part.id), this.scale);
      nodes.push(mark);
    }
    this.marks.replaceChildren(...nodes);
  }

  private flash(drawing: Drawing, part: ConditionPart): void {
    const flash = drawing instanceof ConditionPlan ? drawing.flashOf(part.id) : flashLayer(drawing, drawing.glow(part.id, part.tier));
    this.flashes.append(flash);
    const run = flash.animate(
      [
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: FLASH_HOLD },
        { opacity: 0, offset: 1 },
      ],
      { duration: FLASH_MS, iterations: FLASH_TURNS },
    );
    run.onfinish = () => flash.remove();
  }

  private partUnder(e: MouseEvent): string | null {
    if (!this.drawing) return null;
    const rect = this.hit.getBoundingClientRect();
    return this.drawing.partAt(((e.clientX - rect.left) / rect.width) * this.drawing.width, ((e.clientY - rect.top) / rect.height) * this.drawing.height);
  }

  private pressed(e: PointerEvent): void {
    this.pointerType = e.pointerType;
    this.swallowClick = false;
    this.pressedId = this.partUnder(e);
    this.hit.toggleAttribute("data-hold", this.pressedId === null);
  }

  private moved(e: PointerEvent): void {
    if (this.gesture?.active) return;
    if (e.pointerType === "touch") return;
    this.focus(this.partUnder(e));
  }

  private left(e: PointerEvent): void {
    if (e.pointerType === "touch") return;
    this.focus(null);
  }

  private clicked(e: MouseEvent): void {
    if (this.swallowClick) {
      this.swallowClick = false;
      return;
    }
    const id = this.partUnder(e);
    if (this.pointerType === "touch") return this.tapped(id);
    if (id && this.aim) this.aim.pick(id);
  }

  private tapped(id: string | null): void {
    if (id !== null && id === this.hoverId && this.aim) return this.aim.pick(id);
    this.focus(id);
  }

  private focus(id: string | null): void {
    this.hoverId = id;
    this.hit.dataset.over = id === null ? "" : "part";
    this.labelHit();
    this.showTip();
    this.showOutline();
  }

  private labelHit(): void {
    const part = this.hovered();
    if (part) bindAttr(this.hit, "aria-label", conditionLabel(part));
    else unbindAttr(this.hit, "aria-label");
  }

  private hovered(): ConditionPart | undefined {
    return this.parts.find((p) => p.id === this.hoverId && this.drawing?.has(p.id));
  }

  private tipRowsOfPress(): HTMLElement[] {
    const part = this.parts.find((p) => p.id === this.pressedId);
    return part ? tipRows(part) : [];
  }

  private showTip(): void {
    const part = this.hovered();
    this.tip.style.display = part && this.drawing ? "" : "none";
    if (!part || !this.drawing) return;
    this.tipBody.replaceChildren(...tipRows(part));
    const onScreen = this.stage.getBoundingClientRect().width;
    const inStage = onScreen > 0 ? this.stage.offsetWidth / onScreen : 1;
    const body = this.tipBody.getBoundingClientRect();
    const bounds = boundsOf(this.drawing, part.id);
    const spot = tipPlacement(
      { x: bounds.x * this.scale, y: bounds.y * this.scale, width: bounds.width * this.scale, height: bounds.height * this.scale },
      { width: body.width * inStage, height: body.height * inStage },
      this.visibleArea(inStage),
      TIP_GAP,
    );
    this.tip.style.left = `${spot.left}px`;
    this.tip.style.top = `${spot.top}px`;
  }

  private visibleArea(inStage: number): { x: number; y: number; width: number; height: number } {
    const stage = this.stage.getBoundingClientRect();
    let clip: Element | null = this.stage.parentElement;
    while (clip && getComputedStyle(clip).overflow === "visible") clip = clip.parentElement;
    const view = clip ? clip.getBoundingClientRect() : stage;
    return {
      x: (view.left - stage.left) * inStage,
      y: (view.top - stage.top) * inStage,
      width: view.width * inStage,
      height: view.height * inStage,
    };
  }

  private showOutline(): void {
    const part = this.hovered();
    if (!part || !this.drawing) return this.outline.replaceChildren();
    if (this.drawing instanceof ConditionPlan) return this.outline.replaceChildren(this.drawing.pickOf(part.id));
    this.outline.replaceChildren(
      maskedLayer("cond-cells", this.drawing, this.drawing.footprint(part.id)),
      layerImage("cond-pick", this.drawing, this.drawing.glow(part.id, part.tier), part.tier),
    );
  }
}

function cornerTaken(box: HTMLElement, corner: HTMLElement): Size {
  const at = corner.getBoundingClientRect();
  if (at.width === 0 || at.height === 0) return { width: 0, height: 0 };
  const edge = box.getBoundingClientRect();
  const style = getComputedStyle(box);
  const right = edge.left + box.clientLeft + box.clientWidth - parseFloat(style.paddingRight);
  const bottom = edge.top + box.clientTop + box.clientHeight - parseFloat(style.paddingBottom);
  return { width: Math.max(0, right - at.left), height: Math.max(0, bottom - at.top) };
}

function contentBox(box: HTMLElement): { width: number; height: number } {
  const style = getComputedStyle(box);
  const across = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const down = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  return { width: box.clientWidth - across, height: box.clientHeight - down };
}
