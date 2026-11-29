
import { keyPress } from "./control-sound";
import { ESCAPE, keyTip } from "./input-mode";
import type { GameModeId } from "../sim/types";
import type { SlotId, SlotInfo } from "../three/save-slots";
import { savedGroups, slotLabel } from "../three/save-slots";
import { bindAttr } from "../text/language";
import { date, t, type Msg } from "../text/msg";
import { modeName } from "../text/names";
import type { ImportResult } from "../three/save";
import { askConfirm, isConfirmOpen } from "./confirm-dialog";
import { el, panel, pickTextFile } from "./dom";
import { clock } from "./format";

export type SavePanelActions = {
  list: () => SlotInfo[];
  manualSlots: () => SlotId[];
  save: (slot: SlotId) => void;
  mode: () => GameModeId;
  reboot: (slot: SlotId) => void;
  exportSave: () => void;
  exportLog: () => void;
  importSave: (text: string) => Promise<ImportResult>;
};

export async function pickImport(importSave: SavePanelActions["importSave"]): Promise<ImportResult | null> {
  const text = await pickTextFile(".json,application/json");
  return text === null ? null : importSave(text);
}

export function importButton(onclick: () => void, cls = ""): HTMLElement {
  return el("button", { class: cls, onclick, title: t("save.importTitle") }, t("save.import"));
}

export function refusalLine(refusal: Msg): HTMLElement {
  return el("div", { class: "bad", role: "alert" }, refusal);
}

export function slotDetail(info: SlotInfo | null): { text: Msg; tone: "dim" | "bad" | "num" } {
  if (info === null) return { text: t("save.empty"), tone: "dim" };
  if (info.turn === null) return { text: t("save.damaged"), tone: "bad" };
  return { text: clock(info.turn).full, tone: "num" };
}

export function slotRealTime(info: SlotInfo | null): Msg | null {
  return info !== null && info.savedAt > 0 ? date(info.savedAt) : null;
}

function detailEl(info: SlotInfo | null): HTMLElement {
  const { text, tone } = slotDetail(info);
  return el("span", { class: `save-when ${tone}` }, text);
}

export function slotMode(info: SlotInfo | null): Msg | null {
  return info?.mode ? modeName(info.mode) : null;
}

function nameEl(slot: SlotId, info: SlotInfo | null): HTMLElement {
  const mode = slotMode(info);
  return el("span", { class: "save-name" }, el("b", {}, slotLabel(slot)), ...(mode ? [el("span", { class: "dim" }, mode)] : []));
}

export function saveSummary(info: SlotInfo): HTMLElement[] {
  return [nameEl(info.slot, info), detailEl(info)];
}

export function saveRow(slot: SlotId, info: SlotInfo | null, onclick: () => void): HTMLElement {
  return el("button", { class: "screen-line save-row", "data-slot": slot, title: slotRealTime(info) ?? undefined, onclick }, nameEl(slot, info), detailEl(info));
}

export class SaveList {
  private root: HTMLElement | null = null;
  private closeButton: HTMLElement | null = null;
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.code !== "Escape" || isConfirmOpen()) return;
    e.stopPropagation();
    keyPress(this.closeButton);
    this.close();
  };

  constructor(private onClose: () => void) {}

  isOpen(): boolean {
    return this.root !== null;
  }

  close(): void {
    if (this.root === null) return;
    this.dismiss();
    this.onClose();
  }

  openLoad(infos: SlotInfo[], pick: (slot: SlotId) => void): void {
    const runs = savedGroups(infos).map((group) => el("div", { class: "save-run" }, ...group.map((info) => saveRow(info.slot, info, () => pick(info.slot)))));
    this.show(t("menu.load"), runs.length > 0 ? runs : [el("div", { class: "dim" }, t("save.none"))], []);
  }

  show(title: Msg, rows: HTMLElement[], foot: HTMLElement[]): void {
    this.dismiss();
    this.root = panel("save-panel dialog");
    this.root.setAttribute("role", "dialog");
    bindAttr(this.root, "aria-label", title);
    const closeButton = el("button", { class: "close", title: keyTip(t("menu.close"), ESCAPE.key), onclick: () => this.close() }, t("menu.close"));
    this.closeButton = closeButton;
    this.root.append(el("h3", {}, title), el("div", { class: "screen-block save-slots" }, ...rows), ...foot, closeButton);
    window.addEventListener("keydown", this.onKey, true);
  }

  private dismiss(): void {
    this.root?.remove();
    this.root = null;
    window.removeEventListener("keydown", this.onKey, true);
  }
}

export class SavePanel {
  private readonly list = new SaveList(() => {});

  constructor(private actions: SavePanelActions) {}

  isOpen(): boolean {
    return this.list.isOpen();
  }

  close(): void {
    this.list.close();
  }

  openSave(refusal: Msg | null = null): void {
    const infos = new Map(this.actions.list().map((info) => [info.slot, info]));
    const rows = this.actions.manualSlots().map((slot) => saveRow(slot, infos.get(slot) ?? null, () => this.saveInto(slot, infos.get(slot) ?? null)));
    const exports = el(
      "div",
      { class: "save-exports" },
      el("button", { onclick: () => this.actions.exportSave(), title: t("save.exportSaveTitle") }, t("save.exportSave")),
      el("button", { onclick: () => this.actions.exportLog(), title: t("save.exportLogTitle") }, t("save.exportLog")),
      importButton(() => void this.importFile()),
    );
    this.list.show(t("menu.save"), rows, [exports, ...(refusal === null ? [] : [el("div", { class: "screen-block" }, refusalLine(refusal))])]);
  }

  private async importFile(): Promise<void> {
    const result = await pickImport(this.actions.importSave);
    if (result !== null) this.openSave("refusal" in result ? result.refusal : null);
  }

  openLoad(): void {
    this.list.openLoad(this.actions.list(), (slot) => void this.loadFrom(slot));
  }

  private async saveInto(slot: SlotId, info: SlotInfo | null): Promise<void> {
    const mode = this.actions.mode();
    const saved = info?.mode;
    if (saved && saved !== mode) {
      const question = t("save.confirmOverwrite", { slot: slotLabel(slot), saved: modeName(saved), current: modeName(mode) });
      if (!(await askConfirm({ question, yes: t("menu.save") }))) return;
    }
    this.actions.save(slot);
    this.openSave();
  }

  private async loadFrom(slot: SlotId): Promise<void> {
    if (!(await askConfirm({ question: t("save.confirmLoad"), yes: t("menu.loadSave") }))) return;
    this.actions.reboot(slot);
  }
}
