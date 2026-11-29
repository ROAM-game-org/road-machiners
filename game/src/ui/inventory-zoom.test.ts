import { afterEach, describe, expect, it, vi } from "vitest";
import { REGION } from "../data/region";
import { playerVehicle } from "../sim/damage";
import { sitePads } from "../sim/sites";
import { addVehicle, emptyWorld } from "../sim/testkit";
import { FakeNode, stubDom, ui } from "./inventory-fake-dom";
import { InventoryView } from "./inventory";
import { gestureCancels } from "./inventory-zoom";

const bowl = REGION.towns.find((t) => t.id === "bowl")!;

type Inside = {
  selectedItem: string | null;
  press: unknown;
  tap: unknown;
  drag: unknown;
  cancelGestures: () => void;
};

describe("which touches cancel a press", () => {
  it("cancels at a second finger at any zoom", () => {
    expect(gestureCancels(2, false, false)).toBe(true);
    expect(gestureCancels(2, true, true)).toBe(true);
  });

  it("cancels a one-finger move only when magnified", () => {
    expect(gestureCancels(1, false, true)).toBe(false);
    expect(gestureCancels(1, true, true)).toBe(true);
    expect(gestureCancels(1, true, false)).toBe(false);
  });
});

describe("a second finger on the truck screen", () => {
  afterEach(() => {
    ui.children = [];
    vi.unstubAllGlobals();
  });

  it("ends the press, tap and drag of the first without touching the selection or the world", () => {
    stubDom();
    const w = emptyWorld(sitePads(bowl)[0]);
    addVehicle(w, "independent", "buggy", ["mg", "stockEngine"], sitePads(bowl)[0]);
    vi.stubGlobal("window", { addEventListener: () => {}, clearTimeout: () => {}, matchMedia: () => ({ matches: false, addEventListener: () => {} }), innerWidth: 1280, innerHeight: 720 });
    const before = JSON.stringify(w);
    const host = { world: () => w, apply: () => {}, announce: () => {}, searchStock: () => {}, menuOpen: () => false, getTurnPhase: () => null } as never;
    const view = new InventoryView(host, () => {}, true);
    view.render();
    const inside = view as unknown as Inside;
    const item = playerVehicle(w).items[0];
    inside.selectedItem = item.id;
    const ghost = new FakeNode("div");
    const removed = vi.spyOn(ghost, "remove");
    inside.press = { timer: 0, source: "grid", id: item.id, item, grab: { x: 0, y: 0 } };
    inside.tap = { pointerId: 1, x: 0, y: 0 };
    inside.drag = { source: "grid", id: item.id, item, grab: { x: 0, y: 0 }, ghost, start: { x: 0, y: 0 }, moved: true };
    inside.cancelGestures();
    expect(inside.press).toBeNull();
    expect(inside.tap).toBeNull();
    expect(inside.drag).toBeNull();
    expect(removed).toHaveBeenCalled();
    expect(inside.selectedItem).toBe(item.id);
    expect(JSON.stringify(w)).toBe(before);
  });
});
