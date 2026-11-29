import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeNode, stubDom, ui } from "./inventory-fake-dom";
import { startAutoRepair, startStrip } from "../sim/jobs";
import { makePart } from "../sim/factory";
import { addGoods, stowPart } from "../sim/inventory";
import { emptyWorld } from "../sim/testkit";
import type { World } from "../sim/types";
import { InventoryScreen } from "./inventory";

function jobButtons(world: World): FakeNode[] {
  stubDom();
  const screen = new InventoryScreen({ world: () => world, apply: () => {}, announce: () => {}, searchStock: () => {}, getTurnPhase: () => null } as never, () => {});
  screen.open();
  const root = ui.children[ui.children.length - 1] as FakeNode;
  return root.all((n) => n.className.split(" ").includes("job-row")).flatMap((r) => r.all((n) => n.tag === "button"));
}

describe("the job row of the inventory", () => {
  afterEach(() => {
    ui.children = [];
    vi.unstubAllGlobals();
  });

  it("has a Cancel key for a strip", () => {
    const w = emptyWorld();
    const spare = makePart(w, "mg", 0);
    stowPart(w, w.vehicles[0], spare);
    expect(jobButtons(startStrip(w, spare.id))).toHaveLength(1);
  });

  it("has no Cancel key without a job", () => {
    expect(jobButtons(emptyWorld())).toHaveLength(0);
  });

  it("has no Cancel key for an auto patch", () => {
    const w = emptyWorld();
    const cage = w.vehicles[0].items.find((it) => it.kind === "part" && it.part.hp > 1);
    if (cage?.kind === "part") cage.part.hp = 1;
    addGoods(w, w.vehicles[0], "parts", 20);
    startAutoRepair(w);
    expect(w.vehicles[0].job).toMatchObject({ auto: true });
    expect(jobButtons(w)).toHaveLength(0);
  });
});
