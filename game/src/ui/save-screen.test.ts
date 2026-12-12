import { afterEach, describe, expect, it, vi } from "vitest";
import type { StartEnding } from "../three/boot-marker";
import { startNotice } from "../three/start-attempt";
import type { BootRequest, SlotId, SlotInfo } from "../three/save-slots";
import { t } from "../text/msg";
import { isNewGameOpen } from "./new-game";
import { pickTextFile } from "./dom";
import { resolve } from "../text/resolve";
import { clock } from "./format";
import { SavePanel } from "./save-panel";
import { chooseStart } from "./save-screen";
import { SoundSettings } from "./sound";
import type { Mixer } from "../audio/mixer";

vi.mock("./dom", async (original) => ({ ...(await original<Record<string, unknown>>()), pickTextFile: vi.fn() }));

class FakeNode {
  attrs: Record<string, string> = {};
  className = "";
  children: (FakeNode | string)[] = [];
  listeners = new Map<string, ((e: unknown) => void)[]>();
  parent: FakeNode | null = null;
  focused = 0;
  style = { props: {} as Record<string, string>, setProperty(k: string, v: string) { this.props[k] = v; } };
  constructor(readonly tag: string) {}
  get textContent(): string { return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); }
  set textContent(text: string) { this.children = [text]; }
  append(...c: (FakeNode | string)[]) { for (const n of c) if (typeof n !== "string") n.parent = this; this.children.push(...c); }
  replaceChildren(...c: (FakeNode | string)[]) { this.children = []; this.append(...c); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener(type: string, fn: (e: unknown) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener(type: string, fn: (e: unknown) => void) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)); }
  focus() { this.focused++; }
  fire(type: string, extra: object = {}) { for (const f of this.listeners.get(type) ?? []) f({ stopPropagation: () => {}, ...extra }); }
  all(pred: (n: FakeNode) => boolean): FakeNode[] {
    return [...(pred(this) ? [this] : []), ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.all(pred)))];
  }
  byClass(name: string): FakeNode[] { return this.all((n) => n.className.split(" ").includes(name)); }
  button(text: string): FakeNode {
    const found = this.all((n) => n.tag === "button" && n.textContent === text)[0];
    if (!found) throw new Error(`No ${text} button`);
    return found;
  }
}

const info = (slot: SlotId, savedAt: number, turn: number | null = 0, mode: SlotInfo['mode'] = 'roaming'): SlotInfo => ({ slot, savedAt, turn, mode, run: slot.replace(/^(auto|day)-/, '') });
const SAVES = [info('slot2', 900, 120), info('auto', 500, 40, 'chaosHighway')];

const importSave = vi.fn();

function open(saves: SlotInfo[], options: { unfinished?: StartEnding; hasAutosave?: boolean } = {}) {
  const ui = new FakeNode("div");
  const opener = new FakeNode("button");
  vi.stubGlobal("document", { createElement: (t: string) => new FakeNode(t), createTextNode: (text: string) => Object.assign(new FakeNode("#text"), { children: [text] }), getElementById: () => ui, activeElement: opener });
  vi.stubGlobal("window", Object.assign(new FakeNode("window"), { localStorage: { getItem: () => null, setItem: vi.fn() } }));
  const requests: BootRequest[] = [];
  const actions = { requestBoot: (r: BootRequest) => requests.push(r), reload: vi.fn() };
  const chosen = vi.fn();
  const sound = new SoundSettings({ setBusVolume: vi.fn(), setMuted: vi.fn() } as unknown as Mixer, { getItem: () => null, setItem: vi.fn() } as unknown as Storage);
  void chooseStart(saves, actions, sound, importSave, options.unfinished ? startNotice(options.unfinished === 'killed' ? 'killed' : 'unfinished') : null).then(chosen);
  const menu = ui.byClass("start-menu")[0];
  return { ui, menu, requests, actions, chosen };
}

describe("the start menu", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the title, Continue, Load, New game and Options", () => {
    const { menu } = open(SAVES);

    expect(menu.all((n) => n.tag === "h1")[0].textContent).toBe("Road Machiners");
    expect(menu.all((n) => n.tag === "button").map((b) => b.textContent)).toEqual(["Continue", "Load", "Import save", "New game", "Options"]);
  });

  it("plays the slot an imported file lands in", async () => {
    const { menu, ui, chosen } = open([]);
    vi.mocked(pickTextFile).mockResolvedValue("file text");
    importSave.mockResolvedValue({ slot: "slot1" });

    menu.button("Import save").fire("click");
    await vi.waitFor(() => expect(chosen).toHaveBeenCalledWith("slot1"));

    expect(importSave).toHaveBeenCalledWith("file text");
    expect(ui.byClass("start-menu")).toEqual([]);
  });

  it("shows why a file was refused and stays open", async () => {
    const { menu, chosen } = open([]);
    vi.mocked(pickTextFile).mockResolvedValue("file text");
    importSave.mockResolvedValue({ refusal: t("save.importUnreadable") });

    menu.button("Import save").fire("click");
    await vi.waitFor(() => expect(menu.byClass("bad")).toHaveLength(1));

    expect(menu.byClass("bad")[0].textContent).toBe("This file is not a save");
    expect(chosen).not.toHaveBeenCalled();
  });

  it("does nothing when the picker is cancelled", async () => {
    const { menu } = open([]);
    importSave.mockClear();
    vi.mocked(pickTextFile).mockResolvedValue(null);

    menu.button("Import save").fire("click");
    await Promise.resolve();

    expect(importSave).not.toHaveBeenCalled();
  });

  it("continues the newest save and closes, with focus on Continue", async () => {
    const { ui, menu, chosen } = open(SAVES);
    expect(menu.button("Continue").focused).toBe(1);

    menu.button("Continue").fire("click");
    await Promise.resolve();

    expect(chosen).toHaveBeenCalledWith("slot2");
    expect(ui.byClass("start-menu")).toEqual([]);
  });

  it("shows the Load list as one block per playthrough, the newest playthrough first", () => {
    const { menu, ui } = open([info("auto-a", 100), info("day-b", 300), info("auto-b", 200), info("slot1", 150, 0, "chaosHighway")]);
    menu.button("Load").fire("click");
    const groups = ui.byClass("save-run");
    expect(groups.map((group: FakeNode) => group.all((n: FakeNode) => n.attrs["data-slot"] !== undefined).map((n: FakeNode) => n.attrs["data-slot"]))).toEqual([["day-b", "auto-b"], ["slot1"], ["auto-a"]]);
  });

  it("turns Continue and Load off with no save, and puts focus on New game", async () => {
    const { menu, chosen } = open([]);
    const continueButton = menu.button("Continue");

    expect(continueButton.attrs["aria-disabled"]).toBe("true");
    expect(menu.button("Load").attrs["aria-disabled"]).toBe("true");
    expect(menu.byClass("start-save")).toEqual([]);
    expect(menu.button("New game").focused).toBe(1);
    continueButton.fire("click");
    await Promise.resolve();
    expect(chosen).not.toHaveBeenCalled();
  });

  it("opens the New game screen and stays open under it", () => {
    const { ui, menu, chosen } = open(SAVES);

    menu.button("New game").fire("click");

    expect(isNewGameOpen()).toBe(true);
    expect(ui.byClass("start-menu")).toHaveLength(1);
    expect(chosen).not.toHaveBeenCalled();
    ui.byClass("new-game")[0].button("Back").fire("click");
  });

  it("starts a new game in the same page, with no boot request and no reload", async () => {
    const { ui, menu, requests, actions, chosen } = open(SAVES);

    menu.button("New game").fire("click");
    ui.byClass("new-game")[0].button("Start").fire("click");
    await Promise.resolve();

    expect(chosen).toHaveBeenCalledWith(expect.objectContaining({ intro: true, new: expect.objectContaining({ mode: "roaming" }) }));
    expect(requests).toEqual([]);
    expect(actions.reload).not.toHaveBeenCalled();
    expect(ui.byClass("start-menu")).toEqual([]);
    expect(isNewGameOpen()).toBe(false);
  });

  it("shows no notice after a normal start", () => {
    const { menu } = open(SAVES);

    expect(menu.byClass("start-refusal")[0].children).toEqual([]);
  });

  it("shows one muted line after a start that did not finish, and drops it once the next press lands", () => {
    const { menu } = open(SAVES, { unfinished: 'left' });

    const notice = menu.byClass("start-refusal")[0];
    expect(notice.textContent).toBe("The last start did not finish. Try again.");
    expect(notice.byClass("bad")).toEqual([]);
    menu.fire("pointerdown");
    expect(menu.byClass("start-refusal")[0].textContent).toBe("The last start did not finish. Try again.");
    menu.fire("click");
    expect(menu.byClass("start-refusal")[0].children).toEqual([]);
  });

  it("shows the same line after a start that was hidden and never came back", () => {
    const { menu } = open(SAVES, { unfinished: "hidden" });

    expect(menu.byClass("start-refusal")[0].textContent).toBe("The last start did not finish. Try again.");
  });

  it("names the likely cause after a start the browser killed, and drops it on the next press", () => {
    const { menu } = open(SAVES, { unfinished: "killed" });

    expect(menu.byClass("start-refusal")[0].textContent).toBe("The browser closed the last start while it loaded, most often because the device ran out of memory. Close other tabs and apps, then try again. Road Machiners is made for computers and handhelds, not phones.");
    menu.fire("click");
    expect(menu.byClass("start-refusal")[0].children).toEqual([]);
  });

  it("names the save Continue resumes under the button", () => {
    const { menu } = open(SAVES);

    const caption = menu.byClass("start-save")[0];
    expect(caption.textContent).toBe(`Slot 2Roaming${resolve(clock(120).full, "en")}`);
    expect(menu.button("Continue").attrs["aria-describedby"]).toBe(caption.attrs.id);
  });

  it("marks a damaged newest save and still resumes it", async () => {
    const { menu, chosen } = open([info("auto", 900, null, null)]);

    expect(menu.byClass("start-save")[0].textContent).toContain("Old or damaged save");
    expect(menu.byClass("bad")).toHaveLength(1);
    menu.button("Continue").fire("click");
    await Promise.resolve();
    expect(chosen).toHaveBeenCalledWith("auto");
  });

  it("lists every save under Load and boots the picked one without a confirm", async () => {
    const { ui, menu, chosen } = open(SAVES);

    menu.button("Load").fire("click");
    const rows = ui.byClass("save-row");
    expect(rows.map((r) => r.attrs["data-slot"])).toEqual(["slot2", "auto"]);
    rows[1].fire("click");
    await Promise.resolve();

    expect(chosen).toHaveBeenCalledWith("auto");
    expect(ui.byClass("confirm-dialog")).toEqual([]);
    expect(ui.byClass("start-menu")).toEqual([]);
    expect(ui.byClass("save-panel")).toEqual([]);
  });

  it("closes the list on Escape and puts focus back on Load", () => {
    const { ui, menu } = open(SAVES);
    const load = menu.button("Load");

    load.fire("click");
    (window as unknown as FakeNode).fire("keydown", { code: "Escape" });

    expect(ui.byClass("save-panel")).toEqual([]);
    expect(ui.byClass("start-menu")).toHaveLength(1);
    expect(load.focused).toBe(1);
  });
});

describe("the in-game Save panel Import save", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reopens with the refusal under the buttons", async () => {
    const { ui } = open([]);
    vi.mocked(pickTextFile).mockResolvedValue("file text");
    importSave.mockResolvedValue({ refusal: t("save.importNoSlot") });
    const panel = new SavePanel({ list: () => [], manualSlots: () => [], save: vi.fn(), mode: () => "roaming" as const, reboot: vi.fn(), exportSave: vi.fn(), exportLog: vi.fn(), importSave });

    panel.openSave();
    ui.byClass("save-exports")[0].button("Import save").fire("click");
    await vi.waitFor(() => expect(ui.byClass("bad")).toHaveLength(1));

    expect(ui.byClass("bad")[0].textContent).toBe("All save slots are full");
    expect(ui.byClass("save-panel")).toHaveLength(1);
  });
});

describe("the in-game Load panel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function openLoad() {
    const { ui } = open([]);
    const win = window as unknown as FakeNode;
    const reboot = vi.fn();
    const panel = new SavePanel({ list: () => SAVES, manualSlots: () => [], save: vi.fn(), mode: () => "roaming" as const, reboot, exportSave: vi.fn(), exportLog: vi.fn(), importSave });
    panel.openLoad();
    const row = ui.byClass("save-row")[0];
    row.fire("click");
    return { ui, win, reboot, row, dialog: () => ui.byClass("confirm-dialog")[0] };
  }

  it("asks in the game's dialog and does not reboot on Cancel", async () => {
    const { ui, reboot, dialog } = openLoad();
    expect(dialog().textContent).toContain("Load this save?");
    dialog().button("Cancel").fire("click");
    await Promise.resolve();

    expect(reboot).not.toHaveBeenCalled();
    expect(ui.byClass("confirm-dialog")).toEqual([]);
    expect(ui.byClass("save-panel")).toHaveLength(1);
  });

  it("reboots into the picked save once on the yes button", async () => {
    const { reboot, dialog } = openLoad();
    dialog().button("Load save").fire("click");

    await vi.waitFor(() => expect(reboot).toHaveBeenCalledTimes(1));
    expect(reboot).toHaveBeenCalledWith("slot2");
  });

  it("closes only the dialog on Escape and keeps the list", async () => {
    const { ui, win, reboot } = openLoad();
    win.fire("keydown", { code: "Escape" });
    await Promise.resolve();

    expect(ui.byClass("confirm-dialog")).toEqual([]);
    expect(ui.byClass("save-panel")).toHaveLength(1);
    expect(reboot).not.toHaveBeenCalled();
  });

  describe("saving over another mode", () => {
    function savePanel(saves: SlotInfo[], mode: "roaming" | "chaosHighway") {
      const { ui } = open([]);
      const save = vi.fn();
      const panel = new SavePanel({ list: () => saves, manualSlots: () => ["slot1"], save, mode: () => mode, reboot: vi.fn(), exportSave: vi.fn(), exportLog: vi.fn(), importSave });
      panel.openSave();
      ui.byClass("save-row")[0].fire("click");
      return { ui, save, dialog: () => ui.byClass("confirm-dialog")[0] };
    }

    it("asks in the game's dialog, naming the slot and both modes, and keeps the slot on cancel", async () => {
      const { ui, save, dialog } = savePanel([info("slot1", 900, 120, "roaming")], "chaosHighway");
      const asked = dialog().textContent;
      expect(asked).toContain("Slot 1");
      expect(asked).toContain("Roaming");
      expect(asked).toContain("Chaos Highway");
      dialog().button("Cancel").fire("click");
      await Promise.resolve();
      expect(save).not.toHaveBeenCalled();
      expect(ui.byClass("confirm-dialog")).toEqual([]);
    });

    it("saves when the player confirms", async () => {
      const { save, dialog } = savePanel([info("slot1", 900, 120, "roaming")], "chaosHighway");
      dialog().button("Save").fire("click");
      await vi.waitFor(() => expect(save).toHaveBeenCalledWith("slot1"));
    });

    it("asks the other way round too", () => {
      const { save, dialog } = savePanel([info("slot1", 900, 120, "chaosHighway")], "roaming");
      expect(dialog()).toBeDefined();
      expect(save).not.toHaveBeenCalled();
    });

    it.each([
      ["an empty slot", []],
      ["a slot of the same mode", [info("slot1", 900, 120, "chaosHighway")]],
      ["a damaged slot", [{ slot: "slot1", savedAt: 900, turn: null, mode: null, run: null } as SlotInfo]],
    ])("saves at once over %s", async (_name, saves) => {
      const { ui, save } = savePanel(saves as SlotInfo[], "chaosHighway");
      await vi.waitFor(() => expect(save).toHaveBeenCalledWith("slot1"));
      expect(ui.byClass("confirm-dialog")).toEqual([]);
    });
  });
});
