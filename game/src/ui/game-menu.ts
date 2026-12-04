
import { ESCAPE, keyTip, padMode, touchMode } from "./input-mode";
import { ERROR_REPORT_URL } from "../config";
import { modeRulesOf } from "../sim/settings";
import type { ModeRules, WorldSetup } from "../sim/types";
import { setupText } from "../text/names";
import { bindAttr, setText, unbindAttr } from "../text/language";
import { t, verbatim, type Msg } from "../text/msg";
import { isConfirmOpen } from "./confirm-dialog";
import { lamp, setData } from "./dash/skin";
import { createIcon, type IconName } from "./cards";
import { el, isBrowserChord, panel, topRight } from "./dom";
import { versionLabel } from "./hud-readout";
import { desktopHost } from "../three/save-db";
import { drawingRenderer } from "../three/webgl";
import { isNewGameOpen } from "./new-game";
import { keyPress } from "./control-sound";
import { OptionsPanel } from "./options";
import type { SoundSettings } from "./sound";
import { SavePanel, type SavePanelActions } from "./save-panel";
import type { TipSwitch } from "./tips";
import { FASTER_KEY, SLOWER_KEY } from "./travel-speed";

export type GameMenuActions = SavePanelActions & {
  hasSave: () => boolean;
  mainMenu: () => void;
  mainMenuReason: () => Msg | null;
  unstuck: { reason: () => Msg | null; run: () => void };
};

export type MenuEntry = "mainMenu" | "save" | "load" | "unstuck" | "options" | "fullscreen" | "tips" | "help" | "report";

export type FeedbackLinks = { report: () => void; reportOpen: () => boolean };

const MENU_ICONS: Record<MenuEntry, IconName> = { mainMenu: "turning", save: "box", load: "load", unstuck: "wrench", options: "options", fullscreen: "expand", tips: "scanner", help: "journal", report: "bug" };

const ENTRIES: { entry: MenuEntry; label: Msg }[] = [
  { entry: "mainMenu", label: t("menu.mainMenu") },
  { entry: "save", label: t("menu.save") },
  { entry: "load", label: t("menu.load") },
  { entry: "unstuck", label: t("menu.unstuck") },
  { entry: "options", label: t("menu.options") },
  { entry: "fullscreen", label: t("menu.fullscreen") },
  { entry: "tips", label: t("menu.showTips") },
  { entry: "help", label: t("menu.help") },
  { entry: "report", label: t("hud.feedbackTitle") },
];

type KeyCap = string | Msg;
type Control = { keys: KeyCap[]; on?: Msg; does: Msg; needs?: "radio" };
type ControlGroup = { title: Msg; controls: Control[] };

const click = t("help.key.click");

export const CONTROLS: ControlGroup[] = [
  {
    title: t("help.group.drive"),
    controls: [
      { keys: [click], on: t("help.on.ground"), does: t("help.does.driveByRoad") },
      { keys: [t("help.key.shift"), click], on: t("help.on.ground"), does: t("help.does.stopThere") },
      { keys: [t("help.key.space")], does: t("help.does.driveOrPause") },
      { keys: [t("help.key.holdSpace")], does: t("help.does.fastForward") },
      { keys: [SLOWER_KEY, FASTER_KEY], does: t("help.does.travelSpeed") },
      { keys: [click], on: t("help.on.yourTruck"), does: t("help.does.brake") },
      { keys: ["R"], does: t("help.does.manual") },
      { keys: ["P"], does: t("help.does.autoPatch") },
    ],
  },
  {
    title: t("help.group.places"),
    controls: [
      { keys: [click], on: t("help.on.townOrSite"), does: t("help.does.stopAtPad") },
      { keys: ["E"], on: t("help.on.pad"), does: t("help.does.padWork") },
      { keys: ["T"], does: t("help.does.radio"), needs: "radio" },
      { keys: ["1", "9"], does: t("help.does.reply"), needs: "radio" },
      { keys: ["H"], does: t("help.does.honk"), needs: "radio" },
    ],
  },
  {
    title: t("help.group.fight"),
    controls: [
      { keys: [click], on: t("help.on.truck"), does: t("help.does.inspectOrAim") },
      { keys: ["1", "4"], does: t("help.does.pickWeapon") },
      { keys: ["0"], does: t("help.does.allWeapons") },
      { keys: ["Q"], does: t("help.does.autoFire") },
      { keys: ["X"], does: t("help.does.showWeapons") },
    ],
  },
  {
    title: t("help.group.view"),
    controls: [
      { keys: ["W", "A", "S", "D"], does: t("help.does.pan") },
      { keys: [t("help.key.rightDrag")], does: t("help.does.pan") },
      { keys: [t("help.key.wheel")], does: t("help.does.zoom") },
      { keys: ["F"], does: t("help.does.center") },
      { keys: ["V"], does: t("help.does.camera") },
      { keys: ["I"], does: t("help.does.inventory") },
      { keys: ["R"], on: t("help.on.inventory"), does: t("help.does.turnItem") },
      { keys: ["C"], does: t("help.does.character") },
      { keys: ["J"], does: t("help.does.journal") },
      { keys: ["M"], does: t("help.does.map") },
      { keys: [t("help.key.esc")], does: t("help.does.escape") },
    ],
  },
];

const TOUCH_CONTROLS: ControlGroup[] = [
  {
    title: t("help.group.touch"),
    controls: [
      { keys: [t("help.key.tap")], on: t("help.on.ground"), does: t("help.does.driveByRoad") },
      { keys: [t("help.key.hold")], on: t("help.on.ground"), does: t("help.does.stopThere") },
      { keys: [t("help.key.drag")], does: t("help.does.moveView") },
      { keys: [t("help.key.pinch")], does: t("help.does.zoom") },
      { keys: [t("help.key.tap")], on: t("help.on.truck"), does: t("help.does.look") },
      { keys: [t("help.key.tapAgain")], on: t("help.on.truck"), does: t("help.does.aimGun") },
      { keys: [t("help.key.hold")], on: t("help.on.control"), does: t("help.does.why") },
    ],
  },
];

const PAD_CONTROLS: ControlGroup[] = [
  {
    title: t("help.group.pad"),
    controls: [
      { keys: [t("help.key.leftStick")], does: t("help.does.point") },
      { keys: ["RT"], on: t("help.on.ground"), does: t("help.does.driveByRoad") },
      { keys: [t("help.key.hold"), "RT"], on: t("help.on.ground"), does: t("help.does.stopThere") },
      { keys: ["RT"], on: t("help.on.truck"), does: t("help.does.look") },
      { keys: ["RT"], on: t("help.on.townOrSite"), does: t("help.does.stopAtPad") },
      { keys: ["LB", "RB"], does: t("help.does.padCycle") },
      { keys: ["A"], does: t("help.does.driveOrPause") },
      { keys: [t("help.key.hold"), "A"], does: t("help.does.fastForward") },
      { keys: ["X"], on: t("help.on.pad"), does: t("help.does.padWork") },
      { keys: ["LT"], does: t("help.does.allWeapons") },
      { keys: ["Y"], does: t("help.does.inventory") },
      { keys: [t("help.key.hold"), "Y"], does: t("help.does.switches") },
      { keys: ["View"], does: t("help.does.map") },
      { keys: ["B"], does: t("help.does.escape") },
      { keys: [t("help.key.rightStick")], does: t("help.does.pan") },
      { keys: [t("help.key.dpadUpDown")], does: t("help.does.zoom") },
      { keys: [t("help.key.dpadSides")], does: t("help.does.travelSpeed") },
      { keys: ["L3"], does: t("help.does.camera") },
      { keys: [t("help.key.hold"), "RT"], on: t("help.on.control"), does: t("help.does.why") },
    ],
  },
];

export type HelpInput = "keys" | "touch" | "pad";

export function controlsFor(rules: ModeRules, input: HelpInput = "keys"): ControlGroup[] {
  if (input === "touch") return TOUCH_CONTROLS;
  if (input === "pad") return PAD_CONTROLS;
  return CONTROLS.map((group) => ({ ...group, controls: group.controls.filter((c) => !c.needs || rules[c.needs]) }));
}

function helpInput(): HelpInput {
  if (padMode()) return "pad";
  return touchMode() ? "touch" : "keys";
}

function controlKeys(c: Control): HTMLElement {
  const range = c.keys.length === 2 && c.keys.every((k) => typeof k === "string" && /^\d$/.test(k));
  const cap = (k: KeyCap) => el("kbd", { class: "key" }, typeof k === "string" ? verbatim(k) : k);
  const caps = range ? [cap(c.keys[0]!), el("span", { class: "help-on" }, t("help.to")), cap(c.keys[1]!)] : c.keys.map(cap);
  return el("span", { class: "help-keys" }, ...caps, ...(c.on ? [el("span", { class: "help-on" }, c.on)] : []));
}

function controlGroup(group: ControlGroup): HTMLElement {
  return el(
    "div",
    { class: "help-group" },
    el("div", { class: "help-title" }, group.title),
    ...group.controls.flatMap((c) => [controlKeys(c), el("span", { class: "help-does" }, c.does)]),
  );
}

export function entryEnabled(entry: MenuEntry, hasSave: boolean): boolean {
  return entry !== "load" || hasSave;
}

export function entryReason(entry: MenuEntry, hasSave: boolean, mainMenuReason: Msg | null = null): Msg | null {
  if (entry === "mainMenu") return mainMenuReason;
  return entryEnabled(entry, hasSave) ? null : t("save.none");
}

export function buildNote(): Msg {
  const renderer = drawingRenderer();
  if (renderer === null) throw new Error("The Help panel opened before the game made its drawing context");
  const host = desktopHost() ? t("help.hostDesktop") : t("help.hostBrowser");
  return t("help.build", { version: verbatim(versionLabel()), host, renderer: verbatim(renderer) });
}

export class HelpPanel {
  constructor(private setup: () => WorldSetup) {}

  private root: HTMLElement | null = null;
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.code !== "Escape") return;
    e.stopPropagation();
    keyPress(this.root?.querySelector<HTMLElement>(".close") ?? null);
    this.close();
  };

  isOpen(): boolean {
    return this.root !== null;
  }

  open(): void {
    if (this.root) return;
    const root = panel("help dialog");
    bindAttr(root, "aria-label", t("help.title"));
    const setup = this.setup();
    const notes = [buildNote(), setupText(setup), ...(ERROR_REPORT_URL ? [t("help.errorsSent")] : [])];
    root.append(
      el("button", { class: "close btn-s", title: keyTip(t("menu.close"), ESCAPE.key), onclick: () => this.close() }, t("menu.close")),
      el("div", { class: "help-groups" }, ...controlsFor(modeRulesOf(setup.mode), helpInput()).map(controlGroup)),
      el("div", { class: "help-notes screen-block" }, ...notes.map((note) => el("div", {}, note))),
    );
    this.root = root;
    window.addEventListener("keydown", this.onKey, true);
  }

  close(): void {
    if (!this.root) return;
    this.root.remove();
    this.root = null;
    window.removeEventListener("keydown", this.onKey, true);
  }

  toggle(): void {
    if (this.root) this.close();
    else this.open();
  }
}

export class GameMenu {
  private root = panel("game-menu", topRight());
  private list = el("div", { id: "game-menu-list", role: "menu", "aria-label": t("menu.menu"), hidden: true });
  private items = {} as Record<MenuEntry, HTMLButtonElement>;
  private savePanel: SavePanel;
  private help: HelpPanel;
  private options: OptionsPanel;

  private readonly onKey = (e: KeyboardEvent) => {
    if (isConfirmOpen()) return;
    if (e.code === "Escape") {
      e.stopPropagation();
      if (!e.repeat) {
        if (!this.list.hidden) keyPress(this.button);
        this.closeList(true);
      }
      return;
    }
    if (isBrowserChord(e)) return;
    const move = { ArrowDown: 1, ArrowUp: -1, Home: 0, End: 0 }[e.code];
    if (move !== undefined) {
      e.preventDefault();
      this.moveFocus(e.code, move);
    }
    e.stopPropagation();
  };

  private readonly onPointer = (e: PointerEvent) => {
    if (e.target instanceof Node && (this.root.contains(e.target) || this.button.contains(e.target))) return;
    this.closeList(false);
    e.stopPropagation();
    e.preventDefault();
  };

  private readonly onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node && !this.root.contains(e.relatedTarget) && !this.button.contains(e.relatedTarget)) this.closeList(false);
  };

  private readonly tipsLamp = lamp("key-mark");
  private readonly labels = {} as Record<MenuEntry, HTMLElement>;

  constructor(private button: HTMLElement, private actions: GameMenuActions, setup: () => WorldSetup, private tips: TipSwitch, private feedback: FeedbackLinks, sound: SoundSettings) {
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", "game-menu-list");
    this.options = new OptionsPanel(sound, () => this.button.focus());
    this.help = new HelpPanel(setup);
    this.savePanel = new SavePanel(actions);
    this.tipsLamp.classList.add("menu-lamp");
    for (const { entry, label } of ENTRIES) {
      const role = entry === "tips" ? "menuitemcheckbox" : "menuitem";
      const text = el("span", { class: "menu-label" }, label);
      const item = el("button", { role, class: "menu-key", "data-entry": entry, onclick: entry === "fullscreen" ? () => this.toggleFullscreen() : () => this.choose(entry) }, el("span", { class: "menu-cap", "aria-hidden": "true" }, createIcon(MENU_ICONS[entry])), text) as HTMLButtonElement;
      this.labels[entry] = text;
      this.items[entry] = item;
      this.list.append(item);
    }
    document.addEventListener("fullscreenchange", () => this.refresh());
    this.root.append(this.list);
    this.refresh();
  }

  cameraKey(): HTMLElement | null {
    return this.options.cameraKey();
  }

  isOpen(): boolean {
    return !this.list.hidden || this.savePanel.isOpen() || this.options.isOpen() || this.help.isOpen() || this.feedback.reportOpen() || isNewGameOpen() || isConfirmOpen();
  }

  refresh(): void {
    const saved = this.actions.hasSave();
    for (const { entry } of ENTRIES) this.setReason(this.items[entry], entry === "unstuck" ? this.actions.unstuck.reason() : entryReason(entry, saved, this.actions.mainMenuReason()));
    this.items.fullscreen.hidden = !document.fullscreenEnabled;
    setText(this.labels.fullscreen, t(document.fullscreenElement ? "menu.exitFullscreen" : "menu.fullscreen"));
    const on = this.tips.isOn();
    this.items.tips.setAttribute("aria-checked", String(on));
    setData(this.tipsLamp, "lamp", on ? "amber" : "off");
    if (this.tipsLamp.parentElement !== this.items.tips) this.items.tips.append(this.tipsLamp);
  }

  private setReason(item: HTMLButtonElement, reason: Msg | null): void {
    if (reason === null) {
      item.removeAttribute("aria-disabled");
      unbindAttr(item, "data-reason");
      return;
    }
    item.setAttribute("aria-disabled", "true");
    bindAttr(item, "data-reason", reason);
  }

  open(): void {
    if (this.list.hidden) this.openList();
  }

  toggle(): void {
    if (this.list.hidden) this.openList();
    else this.closeList(true);
  }

  private allItems(): HTMLButtonElement[] {
    return ENTRIES.map((e) => this.items[e.entry]).filter((item) => !item.hidden);
  }

  private enabledItems(): HTMLButtonElement[] {
    return this.allItems().filter((b) => !b.hasAttribute("aria-disabled"));
  }

  private moveFocus(code: string, step: number): void {
    const items = this.allItems();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = code === "Home" ? 0 : code === "End" ? items.length - 1 : (at + step + items.length) % items.length;
    items[next].focus();
  }

  private openList(): void {
    this.list.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
    this.refresh();
    window.addEventListener("keydown", this.onKey, true);
    window.addEventListener("pointerdown", this.onPointer, true);
    this.root.addEventListener("focusout", this.onFocusOut);
    this.enabledItems()[0]?.focus();
  }

  private closeList(returnFocus: boolean): void {
    if (this.list.hidden) return;
    this.list.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
    window.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("pointerdown", this.onPointer, true);
    this.root.removeEventListener("focusout", this.onFocusOut);
    if (returnFocus) this.button.focus();
  }

  private choose(entry: MenuEntry): void {
    if (this.items[entry].hasAttribute("aria-disabled")) return;
    this.closeList(false);
    if (entry === "save") this.savePanel.openSave();
    else if (entry === "load") this.savePanel.openLoad();
    else if (entry === "unstuck") this.actions.unstuck.run();
    else if (entry === "options") this.options.open();
    else if (entry === "tips") {
      this.tips.setOn(!this.tips.isOn());
      this.refresh();
    } else if (entry === "report") this.feedback.report();
    else if (entry === "help") this.help.toggle();
    else this.actions.mainMenu();
  }

  private toggleFullscreen(): void {
    this.closeList(false);
    const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    change.catch(() => this.refresh());
    this.button.focus();
  }
}
