import { t, verbatim } from "../../text/msg";
import { fromHand } from "../control-sound";
import { el, moveTo } from "../dom";
import { PLAYER_PANEL } from "../character";
import { radialRadii, radialSpot, type PadKey, type PadTarget, type Point, type RadialEntry, type Rect } from "./pad-model";

export const PAD_POINTER_ID = 7331;
const DRAG_POINTER_ID = 7332;

const CONTROLS = [
  "button:not(:disabled)",
  "[role=button]",
  "[role=switch]",
  "[role=tab]",
  "[role=menuitem]",
  "a[href]",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
  ".inv-cell[data-cell]",
  ".inv-chip",
].join(", ");
const OPENING_CONTROLS = CONTROLS.split(", ")
  .filter((selector) => !selector.startsWith("[tabindex]") && !selector.startsWith(".inv-cell"))
  .map((selector) => `${selector}:not(.hud-close, .close, [aria-disabled=true])`)
  .join(", ");

const TAB_SELECTOR = "[role=tab], [data-tab]";
const CONTROL_TARGET_PX = 18;
const SIDE_PANEL_GAP_PX = 40;

function centreOf(rect: DOMRect): Point {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function reachable(node: Element, at: Point): boolean {
  const hit = document.elementFromPoint(at.x, at.y);
  return hit !== null && (hit === node || node.contains(hit) || hit.closest(".inv-grid") === node.closest(".inv-grid") && node.matches(".inv-cell"));
}

function shown(rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
}

let nextKey = 0;
const keys = new WeakMap<Element, string>();

function keyOf(node: Element): string {
  let key = keys.get(node);
  if (key === undefined) {
    key = `control-${nextKey++}`;
    keys.set(node, key);
  }
  return key;
}

const SCREENS = ".modal, .dialog, [role=dialog], [role=alertdialog], [role=menu]";

const ON_TOP_SAMPLES: readonly Point[] = [
  { x: 0.5, y: 0.5 },
  { x: 0.25, y: 0.25 },
  { x: 0.75, y: 0.25 },
  { x: 0.25, y: 0.75 },
  { x: 0.75, y: 0.75 },
];

function onTop(node: Element): boolean {
  const rect = node.getBoundingClientRect();
  if (!shown(rect)) return false;
  return ON_TOP_SAMPLES.some((share) => {
    const hit = document.elementFromPoint(rect.left + rect.width * share.x, rect.top + rect.height * share.y);
    return hit !== null && node.contains(hit);
  });
}

function openScreens(): Element[] {
  return [...document.querySelectorAll(SCREENS)].filter(onTop);
}

export type ScreenMark = { node: Element; classes: string; page: string };

export function screensNow(): ScreenMark[] {
  return openScreens().map((node) => ({ node, classes: screenClasses(node), page: townPage(node) }));
}

function screenClasses(node: Element): string {
  return node.classList.contains(PLAYER_PANEL) ? PLAYER_PANEL : node.className;
}

export function sameScreens(before: readonly ScreenMark[], now: readonly ScreenMark[]): boolean {
  return before.length === now.length && before.every((mark, i) => sameScreen(mark, now[i]));
}

function sameScreen(before: ScreenMark, now: ScreenMark): boolean {
  return before.page === now.page && (before.node === now.node || before.classes === now.classes);
}

function townPage(screen: Element): string {
  return screen.matches(".town-screen") ? (screen.querySelector("h2.quest-place")?.textContent ?? "") : "";
}

function isOwnWords(node: Element, text: Node): boolean {
  const holder = text.parentElement;
  return Boolean(text.textContent?.trim()) && !holder?.closest(".key") && holder?.closest(CONTROLS) === node;
}

function ownWords(node: Element, text: Node): DOMRect | null {
  if (!isOwnWords(node, text)) return null;
  const range = document.createRange();
  range.selectNodeContents(text);
  const rect = range.getClientRects()[0];
  return rect && shown(rect) ? rect : null;
}

function wordsOf(node: Element): DOMRect | null {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const rect = ownWords(node, text);
    if (rect) return rect;
  }
  return null;
}

function aimAt(node: Element, rect: DOMRect): Point | null {
  const words = wordsOf(node);
  const spots = words ? [centreOf(words), centreOf(rect)] : [centreOf(rect)];
  return spots.find((at) => reachable(node, at)) ?? null;
}

function controlTarget(node: Element): PadTarget | null {
  const rect = node.getBoundingClientRect();
  const at = shown(rect) ? aimAt(node, rect) : null;
  if (!at) return null;
  return { key: keyOf(node), kind: "control", x: at.x, y: at.y, r: Math.max(CONTROL_TARGET_PX, Math.min(rect.width, rect.height) / 2), label: node.textContent ?? "", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } };
}

function inScreens(screens: readonly Element[], node: Element): boolean {
  return screens.length === 0 || screens.some((screen) => screen.contains(node));
}

export function controlTargets(skip: (node: Element) => boolean): PadTarget[] {
  const screens = openScreens();
  return [...document.querySelectorAll(CONTROLS)].filter((node) => !skip(node) && inScreens(screens, node)).flatMap((node) => controlTarget(node) ?? []);
}

function targetOf(node: Element | null, targets: readonly PadTarget[]): PadTarget | null {
  const key = node ? keys.get(node) : undefined;
  return key === undefined ? null : (targets.find((t) => t.key === key) ?? null);
}

export function landingTarget(targets: readonly PadTarget[]): PadTarget | null {
  const active = document.activeElement;
  const focused = active && active !== document.body ? targetOf(active, targets) : null;
  return focused ?? firstTarget(document, ".quest-choice:not(.compact), .quest-next", targets);
}

export function openingTarget(targets: readonly PadTarget[]): PadTarget | null {
  return landingTarget(targets) ?? firstInTopScreen(targets);
}

export function besideSidePanel(): Point | null {
  const side = document.querySelector<HTMLElement>(".journal-side");
  if (!side || side.style.display === "none") return null;
  const rect = side.getBoundingClientRect();
  return { x: rect.left - SIDE_PANEL_GAP_PX, y: centreOf(rect).y };
}

export function storyOnTop(): boolean {
  return openScreens().at(-1)?.matches(".quest-screen") ?? false;
}

function firstTarget(root: ParentNode, selector: string, targets: readonly PadTarget[]): PadTarget | null {
  return [...root.querySelectorAll(selector)].map((node) => targetOf(node, targets)).find((target) => target !== null) ?? null;
}

function firstInTopScreen(targets: readonly PadTarget[]): PadTarget | null {
  const top = openScreens().at(-1);
  return top ? firstTarget(top, OPENING_CONTROLS, targets) : null;
}

function under(at: Point): Element {
  return document.elementFromPoint(at.x, at.y) ?? document.body;
}

const captured = new Map<number, Element>();
const PAD_POINTERS: ReadonlySet<number> = new Set([PAD_POINTER_ID, DRAG_POINTER_ID]);

export function emulatePadCapture(): void {
  const proto = Element.prototype;
  const { setPointerCapture, releasePointerCapture, hasPointerCapture } = proto;
  proto.setPointerCapture = function (this: Element, id: number): void {
    if (!PAD_POINTERS.has(id)) return setPointerCapture.call(this, id);
    captured.set(id, this);
  };
  proto.releasePointerCapture = function (this: Element, id: number): void {
    if (!PAD_POINTERS.has(id)) return releasePointerCapture.call(this, id);
    if (captured.get(id) === this) loseCapture(id);
  };
  proto.hasPointerCapture = function (this: Element, id: number): boolean {
    if (!PAD_POINTERS.has(id)) return hasPointerCapture.call(this, id);
    return captured.get(id) === this;
  };
}

function loseCapture(id: number): void {
  const holder = captured.get(id);
  if (!holder) return;
  captured.delete(id);
  const reach: EventTarget = holder.isConnected ? holder : document;
  reach.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, composed: true, pointerId: id, pointerType: id === PAD_POINTER_ID ? "touch" : "mouse", isPrimary: true }));
}

function holderOf(id: number): Element | null {
  const holder = captured.get(id) ?? null;
  if (holder && !holder.isConnected) {
    loseCapture(id);
    return null;
  }
  return holder;
}

function receiver(id: number, at: Point): Element {
  return holderOf(id) ?? under(at);
}

function pointer(type: string, at: Point, init: PointerEventInit): PointerEvent {
  return new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, isPrimary: true, ...init });
}

let hovered: Element | null = null;

function mouse(type: string, at: Point, init: PointerEventInit = {}): PointerEvent {
  return pointer(type, at, { pointerType: "mouse", pointerId: 1, buttons: 0, ...init });
}

function lineOf(node: Element | null): Element[] {
  const line: Element[] = [];
  for (let at = node; at; at = at.parentElement) line.push(at);
  return line;
}

function boundary(type: string, at: Point, nodes: readonly Element[], keep: ReadonlySet<Element>): void {
  for (const node of nodes) if (!keep.has(node)) node.dispatchEvent(mouse(type, at, { bubbles: false }));
}

function crossInto(node: Element, at: Point): void {
  if (node === hovered) return;
  const left = lineOf(hovered);
  const entered = lineOf(node);
  hovered?.dispatchEvent(mouse("pointerout", at, { relatedTarget: node }));
  boundary("pointerleave", at, left, new Set(entered));
  node.dispatchEvent(mouse("pointerover", at, { relatedTarget: hovered }));
  boundary("pointerenter", at, [...entered].reverse(), new Set(left));
  hovered = node;
}

export function hoverAt(at: Point): void {
  const node = under(at);
  crossInto(node, at);
  node.dispatchEvent(mouse("pointermove", at));
}

export class PadPress {
  private target: Element | null = null;
  private at: Point = { x: 0, y: 0 };

  down(at: Point): void {
    this.at = at;
    this.target = under(at);
    this.target.dispatchEvent(fromHand(pointer("pointerdown", at, { pointerType: "touch", pointerId: PAD_POINTER_ID, button: 0, buttons: 1 })));
  }

  move(at: Point): void {
    if (!this.target) return;
    this.at = at;
    receiver(PAD_POINTER_ID, at).dispatchEvent(pointer("pointermove", at, { pointerType: "touch", pointerId: PAD_POINTER_ID, button: -1, buttons: 1 }));
  }

  up(click: boolean): void {
    const target = this.target;
    if (!target) return;
    this.target = null;
    const end = under(this.at);
    receiver(PAD_POINTER_ID, this.at).dispatchEvent(pointer("pointerup", this.at, { pointerType: "touch", pointerId: PAD_POINTER_ID, button: 0, buttons: 0 }));
    loseCapture(PAD_POINTER_ID);
    if (click && target.contains(end) && !(end instanceof HTMLCanvasElement)) end.dispatchEvent(fromHand(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, clientX: this.at.x, clientY: this.at.y, detail: 1 })));
  }

  pressing(): boolean {
    return this.target !== null;
  }
}

export class PadDrag {
  private at: Point | null = null;

  constructor(private readonly surface: () => HTMLElement | null) {}

  by(dx: number, dy: number): void {
    const surface = this.surface();
    if (!surface) return;
    if (!this.at) {
      const r = surface.getBoundingClientRect();
      this.at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      surface.dispatchEvent(pointer("pointerdown", this.at, { pointerType: "mouse", pointerId: DRAG_POINTER_ID, button: 2, buttons: 2 }));
    }
    this.at = { x: this.at.x + dx, y: this.at.y + dy };
    (holderOf(DRAG_POINTER_ID) ?? window).dispatchEvent(pointer("pointermove", this.at, { pointerType: "mouse", pointerId: DRAG_POINTER_ID, button: -1, buttons: 2 }));
  }

  end(): void {
    if (!this.at) return;
    (holderOf(DRAG_POINTER_ID) ?? window).dispatchEvent(pointer("pointerup", this.at, { pointerType: "mouse", pointerId: DRAG_POINTER_ID, button: 2, buttons: 0 }));
    loseCapture(DRAG_POINTER_ID);
    this.at = null;
  }
}

export function sendKey(type: "keydown" | "keyup", key: PadKey): void {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent(type, { code: key.code, key: key.key, bubbles: true, cancelable: true, composed: true }));
}

export function pressKey(key: PadKey): void {
  sendKey("keydown", key);
  sendKey("keyup", key);
}

export function zoomAt(surface: HTMLElement, deltaY: number, at?: Point): void {
  const rect = surface.getBoundingClientRect();
  const spot = at && within(rect, at) ? at : centreOf(rect);
  surface.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY, clientX: spot.x, clientY: spot.y }));
}

export function zoomOpenMap(at: Point, deltaY: number): boolean {
  const map = openScreens().map((screen) => screen.querySelector<HTMLElement>(".map-tab canvas")).find((canvas) => canvas !== null);
  if (map) zoomAt(map, deltaY, at);
  return map !== undefined;
}

function scrollerOf(node: Element | null): Element | null {
  for (let at = node; at; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (/(auto|scroll)/.test(style.overflowY) && at.scrollHeight > at.clientHeight) return at;
  }
  return null;
}

function screenScroller(): Element | null {
  for (const screen of openScreens()) {
    const inside = [screen, ...screen.querySelectorAll("*")].find((node) => scrollerOf(node) === node);
    if (inside) return inside;
  }
  return null;
}

export function uncovered(at: Point, surface: Element): boolean {
  return document.elementFromPoint(at.x, at.y) === surface;
}

function canScroll(at: Point, dy: number): boolean {
  const scroller = scrollerOf(under(at));
  if (!scroller || dy === 0) return false;
  return dy > 0 ? scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1 : scroller.scrollTop > 0;
}

export function scrollList(at: Point, dy: number): Rect | null {
  return canScroll(at, dy) ? scrollerOf(under(at))!.getBoundingClientRect() : null;
}

export function within(rect: Rect, at: Point): boolean {
  return at.x >= rect.left && at.x <= rect.right && at.y >= rect.top && at.y <= rect.bottom;
}

export function scrollAt(at: Point, dy: number): void {
  const scroller = scrollerOf(under(at)) ?? screenScroller();
  scroller?.dispatchEvent(new WheelEvent("wheel"));
  scroller?.scrollBy({ top: dy, behavior: "instant" });
}

function tabsNear(at: Point): HTMLElement[] {
  const scope = under(at).closest("[role=dialog], [role=alertdialog], .panel, section") ?? document.body;
  return [...scope.querySelectorAll<HTMLElement>(TAB_SELECTOR)].filter((tab) => shown(tab.getBoundingClientRect()));
}

function isCurrentTab(tab: HTMLElement): boolean {
  return tab.getAttribute("aria-selected") === "true" || tab.classList.contains("on") || tab.classList.contains("active");
}

export function stepTab(at: Point, step: 1 | -1): boolean {
  const tabs = tabsNear(at);
  if (tabs.length < 2) return false;
  const index = Math.max(0, tabs.findIndex(isCurrentTab));
  tabs[(index + step + tabs.length) % tabs.length]!.dispatchEvent(fromHand(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true })));
  return true;
}

const RADIAL_RADIUS_SHARE = 0.32;
const RADIAL_GAP_PX = 8;

export function itemInHand(): boolean {
  return document.querySelector(".inv-ghost") !== null;
}

export class PadReticle {
  private readonly node = el("div", { class: "pad-reticle", "aria-hidden": "true" });
  private cap = el("span", { class: "pad-reticle-cap" });
  private capText = "";
  private at: Point = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  private onTarget = false;
  private drawn: Point | null = null;

  constructor() {
    this.node.append(this.cap);
    document.body.append(this.node);
    this.show(false);
  }

  clickLabel(button: string, turnsWith: string | null): void {
    const text = turnsWith ?? button;
    if (this.capText === text) return;
    this.capText = text;
    this.node.classList.toggle("turning", turnsWith !== null);
    const next = el("span", { class: "pad-reticle-cap" }, ...(turnsWith ? [el("span", { class: "key" }, verbatim(turnsWith)), t("inv.rotate")] : [verbatim(button)]));
    this.cap.replaceWith(next);
    this.cap = next;
  }

  where(): Point {
    return this.at;
  }

  place(at: Point, onTarget: boolean): void {
    this.at = at;
    this.onTarget = onTarget;
  }

  draw(): void {
    if (this.drawn?.x !== this.at.x || this.drawn.y !== this.at.y) moveTo(this.node, this.at.x, this.at.y);
    this.drawn = this.at;
    this.node.classList.toggle("on-target", this.onTarget);
  }

  pressed(down: boolean): void {
    this.node.classList.toggle("pressed", down);
  }

  show(on: boolean): void {
    this.node.hidden = !on;
  }
}

export class PadRadial {
  private node: HTMLElement | null = null;
  private spots: HTMLElement[] = [];

  constructor(private readonly entries: readonly RadialEntry[]) {}

  isOpen(): boolean {
    return this.node !== null;
  }

  open(): void {
    if (this.node) return;
    this.spots = this.entries.map((entry) => el("div", { class: "pad-radial-entry screen-line" }, t(entry.label)));
    this.node = el("div", { class: "pad-radial", role: "menu" }, el("div", { class: "pad-radial-hub" }, ...this.spots));
    document.body.append(this.node);
    const entry = { width: Math.max(...this.spots.map((spot) => spot.offsetWidth)), height: Math.max(...this.spots.map((spot) => spot.offsetHeight)) };
    const radii = radialRadii({ width: window.innerWidth, height: window.innerHeight }, entry, this.entries.length, RADIAL_RADIUS_SHARE, RADIAL_GAP_PX);
    this.spots.forEach((spot, i) => {
      const at = radialSpot(i, this.entries.length, radii);
      moveTo(spot, at.x, at.y);
    });
  }


  highlight(index: number | null): void {
    this.spots.forEach((spot, i) => spot.classList.toggle("picked", i === index));
  }

  close(): void {
    this.node?.remove();
    this.node = null;
    this.spots = [];
  }
}
