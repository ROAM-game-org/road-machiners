import { afterEach, describe, expect, it, vi } from "vitest";
import { WORLD_SETTINGS } from "../data/modes";
import type { WorldSettings } from "../sim/types";
import { settingDescription, settingName } from "../text/names";
import type { BootRequest, NewRequest } from "../three/save-slots";
import { resolve } from "../text/resolve";
import { FakeNode } from "../test/fake-dom";
import { isConfirmOpen } from "./confirm-dialog";
import { isNewGameOpen, openNewGame } from "./new-game";
import { knobAngle } from "./sound";

function rowOf(screen: FakeNode, id: string): FakeNode {
  const found = screen.all((n) => n.attrs["data-setting"] === id)[0];
  if (!found) throw new Error(`No ${id} setting`);
  return found;
}

function knobOf(screen: FakeNode, id: string): FakeNode {
  const found = rowOf(screen, id).all((n) => n.attrs.role === "slider")[0];
  if (!found) throw new Error(`No ${id} knob`);
  return found;
}

function valueOf(screen: FakeNode, id: string): number {
  const readout = rowOf(screen, id).all((n) => n.className.includes("setting-value"))[0];
  return Number(readout.textContent.replace("%", "")) / 100;
}

async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r));
}

function start(screen: FakeNode): void {
  screen.button("Start").fire("click");
}

function spyStorage() {
  return { setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn(), getItem: vi.fn(() => null) };
}

let last: FakeNode | null = null;

function open(startHere?: (request: NewRequest) => void) {
  const ui = new FakeNode("div");
  const win = new FakeNode("window");
  const opener = new FakeNode("button");
  const local = spyStorage();
  const session = spyStorage();
  FakeNode.active = opener;
  vi.stubGlobal("document", { createElement: (t: string) => new FakeNode(t), createTextNode: (text: string) => Object.assign(new FakeNode("#text"), { children: [text] }), getElementById: () => ui, get activeElement() { return FakeNode.active; } });
  vi.stubGlobal("window", Object.assign(win, { localStorage: local, sessionStorage: session }));
  const requests: BootRequest[] = [];
  const actions = { requestBoot: (r: BootRequest) => requests.push(r), reload: vi.fn(), startHere };
  const onClose = vi.fn();
  openNewGame(actions, onClose);
  const screen = ui.all((n) => n.className.split(" ").includes("new-game"))[0];
  last = screen;
  const slide = (id: string, value: number) => {
    const steps = Math.round((value - valueOf(screen, id)) / WORLD_SETTINGS[id as keyof WorldSettings].step);
    for (let i = 0; i < Math.abs(steps); i++) knobOf(screen, id).fire("keydown", { code: steps > 0 ? "ArrowRight" : "ArrowLeft" });
  };
  const wroteStorage = () => [local, session].some((s) => s.setItem.mock.calls.length + s.removeItem.mock.calls.length + s.clear.mock.calls.length > 0);
  return { ui, win, screen, opener, actions, requests, onClose, slide, wroteStorage };
}

describe("the New game screen", () => {
  afterEach(() => {
    if (isNewGameOpen()) last?.button("Back").fire("click");
    vi.unstubAllGlobals();
  });

  it("shows the title, a selected Roaming card with its description, World Settings, Back and Start, with focus on Start", () => {
    const { screen } = open();
    const roaming = screen.all((n) => n.attrs["data-mode"] === "roaming")[0];

    expect(screen.textContent).toContain("New game");
    expect(roaming.attrs["aria-checked"]).toBe("true");
    expect(roaming.textContent).toContain("The open wasteland");
    expect(screen.button("World settings")).toBeDefined();
    expect(screen.button("Back")).toBeDefined();
    expect(screen.button("Start").focused).toBe(1);
  });

  it("expands World Settings inline with a row per setting at its default and bounds", () => {
    const { screen } = open();
    const section = screen.all((n) => n.className === "world-settings")[0];
    expect(section.hidden).toBe(true);
    screen.button("World settings").fire("click");

    expect(section.hidden).toBe(false);
    expect(screen.all((n) => n.attrs["data-setting"] === "enemyGearGrowth")).toEqual([]);
    screen.all((n) => n.attrs["data-mode"] === "chaosHighway")[0].fire("click");
    for (const [id, def] of Object.entries(WORLD_SETTINGS)) {
      const row = rowOf(screen, id);
      expect(valueOf(screen, id)).toBeCloseTo(def.default);
      expect(row.all((n) => n.className === "knob-label")[0].textContent).toBe(resolve(settingName(id as keyof WorldSettings), "en"));
      expect(row.all((n) => n.className.includes("setting-value"))[0].textContent).toBe("100%");
      expect(row.all((n) => n.className === "knob-cell")[0].attrs.title).toBe(resolve(settingDescription(id as keyof WorldSettings), "en"));
      expect(row.all((n) => n.className === "knob-default")[0].attrs.style).toBe(`--knob-angle: ${knobAngle((def.default - def.min) / (def.max - def.min))}deg`);
    }
  });

  it("writes nothing and calls no command when opened and closed with Back, and gives focus back", () => {
    const { screen, ui, requests, actions, wroteStorage, onClose, opener } = open();
    screen.button("Back").fire("click");

    expect(requests).toEqual([]);
    expect(actions.reload).not.toHaveBeenCalled();
    expect(wroteStorage()).toBe(false);
    expect(ui.children).toEqual([]);
    expect(isNewGameOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(opener.focused).toBe(1);
  });

  it("leaves nothing after a changed slider and Back", () => {
    const { screen, slide, requests, wroteStorage } = open();
    slide("damage", 1.5);
    expect(screen.all((n) => n.attrs["data-setting"] === "damage")[0].textContent).toContain("150%");
    screen.button("Back").fire("click");

    expect(requests).toEqual([]);
    expect(wroteStorage()).toBe(false);
  });

  it("closes on Escape and writes nothing", () => {
    const { win, requests, onClose } = open();
    win.fire("keydown", { code: "Escape" });

    expect(isNewGameOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([]);
  });

  it("keeps the keys typed in the screen out of the game", () => {
    const { screen } = open();
    const stop = vi.fn();
    screen.fire("keydown", { code: "KeyC", stopPropagation: stop });

    expect(stop).toHaveBeenCalled();
  });

  it("restores every default on Reset to defaults", async () => {
    const { ui, screen, slide, requests } = open();
    slide("damage", 2);
    slide("fuelUse", 0.5);
    screen.button("Reset to defaults").fire("click");
    start(screen);

    expect(requests).toEqual([{ new: { mode: "roaming", settings: { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 } }, intro: true }]);
  });

  it("starts without the intro when the Skip the intro switch is on", async () => {
    const { ui, screen, requests } = open();
    expect(screen.button("Skip the intro").attrs["aria-checked"]).toBe("false");
    screen.button("Skip the intro").fire("click");
    expect(screen.button("Skip the intro").attrs["aria-checked"]).toBe("true");
    start(screen);

    expect(requests).toEqual([{ new: { mode: "roaming", settings: { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 } }, intro: false }]);
  });

  it("leaves exactly one request with the picked values and reloads on a confirmed Start", async () => {
    const { ui, screen, slide, requests, actions } = open();
    slide("damage", 1.5);
    slide("fuelUse", 2);
    start(screen);

    expect(requests).toEqual([{ new: { mode: "roaming", settings: { damage: 1.5, fuelUse: 2, supplyUse: 1, enemyGearGrowth: 1 } }, intro: true }]);
    expect(actions.reload).toHaveBeenCalledTimes(1);
  });

  it("starts at once with no confirm, whatever saves exist", () => {
    const { ui, screen, requests, actions, wroteStorage } = open();
    screen.button("Start").fire("click");

    expect(isConfirmOpen()).toBe(false);
    expect(ui.withClass("confirm-dialog")).toBeNull();
    expect(requests).toEqual([{ new: { mode: "roaming", settings: { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 1 } }, intro: true }]);
    expect(actions.reload).toHaveBeenCalledTimes(1);
    expect(wroteStorage()).toBe(false);
  });

  it("starts a Chaos Highway run with the picked enemy gear growth", async () => {
    const { ui, screen, slide, requests } = open();
    screen.all((n) => n.attrs["data-mode"] === "chaosHighway")[0].fire("click");
    slide("enemyGearGrowth", 0.5);
    start(screen);

    expect(requests).toEqual([{ new: { mode: "chaosHighway", settings: { damage: 1, fuelUse: 1, supplyUse: 1, enemyGearGrowth: 0.5 } }, intro: true }]);
  });

  it("turns a knob one step of its setting per key and stops at the ends", () => {
    const { screen } = open();
    const def = WORLD_SETTINGS.supplyUse;
    knobOf(screen, "supplyUse").fire("keydown", { code: "ArrowRight" });
    expect(valueOf(screen, "supplyUse")).toBeCloseTo(def.default + def.step);
    for (let i = 0; i < 100; i++) knobOf(screen, "supplyUse").fire("keydown", { code: "ArrowLeft" });
    expect(valueOf(screen, "supplyUse")).toBeCloseTo(def.min);
  });

  it("hands the request to startHere and neither requests a boot nor reloads", () => {
    const startHere = vi.fn();
    const { screen, requests, actions, onClose } = open(startHere);

    screen.button("Start").fire("click");

    expect(startHere).toHaveBeenCalledWith({ new: expect.objectContaining({ mode: "roaming" }), intro: true });
    expect(requests).toEqual([]);
    expect(actions.reload).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
