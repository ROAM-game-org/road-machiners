import { CardGesture } from "./card-gesture";
import type { Point, Size } from "./card-zoom";
import { createIcon } from "./cards";
import { el, markDisabled, uiRoot } from "./dom";
import { GridZoom, centerOf } from "./grid-zoom";
import { WORLD_MAP } from "../data/minimap";
import { wheelZoomFactor } from "./map-geometry";
import { uiSize } from "./ui-size";
import { t } from "../text/msg";
import { endWhenDetached } from "./gesture-host";

export type ZoomHost = {
  redraw: () => void;
  truckBox: () => Size;
  partHeld: () => boolean;
  cancelPresses: () => void;
  cancelPressOf: (pointerId: number) => void;
};

const NO_SCROLL: Point = { x: 0, y: 0 };

export function gestureCancels(fingers: number, magnified: boolean, panned: boolean): boolean {
  return fingers >= 2 || (magnified && panned);
}

export class ScreenZoom {
  private readonly zoom = new GridZoom();
  private readonly out = el("button", { class: "screen-btn icon-btn", title: t("map.zoomOut"), "aria-label": t("map.zoomOut"), onclick: () => this.press(-1) }, createIcon("minus"));
  private readonly inn = el("button", { class: "screen-btn icon-btn", title: t("map.zoomIn"), "aria-label": t("map.zoomIn"), onclick: () => this.press(1) }, createIcon("plus"));
  readonly keys = el("div", { class: "screen-zoom", onpointerdown: (e: Event) => e.stopPropagation() }, this.out, this.inn);
  private readonly gesture = new CardGesture({ pan: (dx, dy) => this.panBy(dx, dy), zoom: (factor, at) => this.zoomAt(factor, at) });
  private readonly fingers = new Set<number>();
  private scroll: Point = { ...NO_SCROLL };
  private pad: Point = { ...NO_SCROLL };
  private box: Size | null = null;
  private frame = 0;
  private moved = false;
  private disarm: (() => void) | null = null;
  fitting = false;
  reserve = 0;

  constructor(
    private readonly host: ZoomHost,
    private readonly root: HTMLElement,
  ) {
    root.addEventListener("pointerdown", (e) => this.pointerDown(e), true);
    window.addEventListener("pointermove", (e) => this.pointerMove(e));
    window.addEventListener("pointerup", (e) => this.pointerUp(e));
    window.addEventListener("pointercancel", (e) => this.pointerUp(e));
  }

  get magnify(): number {
    return this.fitting ? 1 : this.zoom.magnify;
  }

  reset(): void {
    this.zoom.reset();
    this.scroll = { ...NO_SCROLL };
    this.box = null;
    this.reserve = 0;
  }

  pan(content: HTMLElement): HTMLElement {
    const pan = el("div", { class: "truck-pan" }, content);
    if (this.reserve > 0) pan.style.paddingBottom = `${this.reserve}px`;
    if (this.box && this.magnify > 1) {
      pan.style.width = `${this.box.width}px`;
      pan.style.height = `${this.box.height}px`;
    }
    pan.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    return pan;
  }

  private panEl(): HTMLElement | null {
    return this.root.querySelector<HTMLElement>(".truck-pan");
  }

  private gridEl(): HTMLElement | null {
    return this.panEl()?.querySelector<HTMLElement>(".inv-grid") ?? null;
  }

  markKeys(): void {
    markDisabled(this.inn, this.zoom.canZoomIn() ? null : t("map.zoomedIn"));
    markDisabled(this.out, this.zoom.canZoomOut() ? null : t("card.zoomedOut"));
  }

  measureBox(): void {
    const pan = this.panEl();
    if (!pan) throw new Error("The truck screen is not drawn");
    this.box = { width: pan.offsetWidth, height: pan.offsetHeight };
    this.measurePad();
  }

  private measurePad(): void {
    const pan = this.panEl();
    const grid = this.gridEl();
    if (!pan || !grid || !pan.isConnected) return;
    const a = pan.getBoundingClientRect();
    const b = grid.getBoundingClientRect();
    this.pad = { x: uiSize().toLayer(b.left - a.left) + pan.scrollLeft, y: uiSize().toLayer(b.top - a.top) + pan.scrollTop };
  }

  refit(pxPerMeter: number): void {
    if (!(pxPerMeter > 0) || !Number.isFinite(pxPerMeter)) return;
    if (!this.box) throw new Error("The truck screen was not measured before its refit");
    this.scroll = this.zoom.refit(pxPerMeter, this.box, this.scroll, this.pad);
  }

  settle(): void {
    const pan = this.panEl();
    if (!pan || !pan.isConnected) return;
    pan.scrollLeft = this.scroll.x;
    pan.scrollTop = this.scroll.y;
    this.scroll = { x: pan.scrollLeft, y: pan.scrollTop };
    this.measurePad();
  }

  private viewport(): Size {
    if (!this.box) throw new Error("The truck screen was not measured");
    return this.box;
  }

  private press(direction: 1 | -1): void {
    if (direction === 1 ? !this.zoom.canZoomIn() : !this.zoom.canZoomOut()) return;
    this.scroll = this.zoom.zoomAt(WORLD_MAP.buttonStep ** direction, this.keyAnchor(), this.scroll, this.pad);
    this.schedule();
  }

  private keyAnchor(): Point {
    const view = this.viewport();
    const pan = this.panEl();
    const grid = this.gridEl();
    if (!pan || !grid) return centerOf(view);
    const a = pan.getBoundingClientRect();
    const b = grid.getBoundingClientRect();
    const truck = this.host.truckBox();
    const left = uiSize().toLayer(b.left - a.left);
    const top = uiSize().toLayer(b.top - a.top);
    const near = { x: Math.max(0, left), y: Math.max(0, top) };
    const far = { x: Math.min(view.width, left + truck.width), y: Math.min(view.height, top + truck.height) };
    if (far.x <= near.x || far.y <= near.y) return centerOf(view);
    return { x: (near.x + far.x) / 2, y: (near.y + far.y) / 2 };
  }

  private zoomAt(factor: number, client: Point): void {
    this.scroll = this.zoom.zoomAt(factor, this.localPoint(client), this.scroll, this.pad);
    this.schedule();
  }

  private panBy(dx: number, dy: number): void {
    if (!this.zoom.magnified()) return;
    this.scroll = { x: this.scroll.x - uiSize().toLayer(dx), y: this.scroll.y - uiSize().toLayer(dy) };
    this.schedule();
  }

  private localPoint(client: Point): Point {
    const rect = this.panEl()?.getBoundingClientRect();
    if (!rect) throw new Error("The truck screen is not drawn");
    return { x: uiSize().toLayer(client.x - rect.left), y: uiSize().toLayer(client.y - rect.top) };
  }

  private schedule(): void {
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.host.redraw();
    });
  }

  private wheel(e: WheelEvent): void {
    const narrow = uiRoot().classList.contains("narrow");
    if (this.host.partHeld() || (narrow && !e.ctrlKey)) return;
    if (!Number.isFinite(e.deltaY) || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY) || e.deltaMode > 2) {
      if (e.ctrlKey) e.preventDefault();
      return;
    }
    const factor = wheelZoomFactor(e.deltaY, e.deltaMode);
    const can = factor > 1 ? this.zoom.canZoomIn() : this.zoom.canZoomOut();
    if (can) this.zoomAt(factor, { x: e.clientX, y: e.clientY });
    if (can || e.ctrlKey) e.preventDefault();
  }

  private onScreen(e: PointerEvent): boolean {
    const target = e.target as Element;
    const pan = this.panEl();
    return pan !== null && pan.contains(target) && target.closest(".screen-zoom") === null;
  }

  private pointerDown(e: PointerEvent): void {
    if (!this.onScreen(e) || e.button !== 0) return;
    if (e.pointerType === "mouse" && (e.target as Element).closest(".inv-item, button") !== null) return;
    this.moved = false;
    if (e.pointerType === "touch") this.fingers.add(e.pointerId);
    if (gestureCancels(this.fingers.size, false, false)) {
      this.host.cancelPresses();
      e.stopPropagation();
      e.preventDefault();
      this.root.setPointerCapture(e.pointerId);
      for (const id of this.fingers) if (id !== e.pointerId) this.capture(id);
      this.moved = true;
    }
    this.gesture.down(e.pointerId, e.clientX, e.clientY);
    this.disarm ??= endWhenDetached(this.root, () => this.forgetFingers());
  }

  private forgetFingers(): void {
    this.disarm = null;
    this.fingers.clear();
    this.gesture.cancel();
    this.moved = false;
  }

  private capture(pointerId: number): void {
    try {
      this.root.setPointerCapture(pointerId);
    } catch {
      this.fingers.delete(pointerId);
    }
  }

  private pointerMove(e: PointerEvent): void {
    if (this.fingers.size < 2 && this.host.partHeld()) return;
    const slopped = this.gesture.move(e.pointerId, e.clientX, e.clientY);
    if (!slopped || !gestureCancels(this.fingers.size, this.zoom.magnified(), true)) return;
    if (!this.moved) {
      this.moved = true;
      this.host.cancelPressOf(e.pointerId);
      this.capture(e.pointerId);
    }
  }

  private pointerUp(e: PointerEvent): void {
    this.fingers.delete(e.pointerId);
    this.gesture.up(e.pointerId);
    if (this.gesture.touching) return;
    this.disarm?.();
    this.disarm = null;
  }
}
