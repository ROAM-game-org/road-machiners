import { describe, expect, it } from "vitest";
import { partDef } from "../data/parts";
import { haulerOf, playerVehicle } from "../sim/damage";
import { canStowPart, stowPart } from "../sim/inventory";
import { makePart } from "../sim/factory";
import { chaosHighwayWorld, emptyWorld, parkInYard } from "../sim/testkit";
import { endTurn } from "../sim/world";
import { filteredStock, GARAGE_TABS, kindFilter, sellableParts, STOCK_FILTERS, stockCount, storageFilterAfter, storageOrder } from "./garage-tabs";
import { OUTPOST_TABS } from "./outpost";

function atOutpost() {
  const w = chaosHighwayWorld();
  parkInYard(w, 1);
  return endTurn(w, () => {});
}

describe("the garage tabs the outpost shares with the town", () => {
  it("offers every town garage tab, with the market first", () => {
    for (const tab of GARAGE_TABS) expect(OUTPOST_TABS).toContain(tab);
    expect(OUTPOST_TABS[0]).toBe("market");
  });

  it("filters a stock by kind and counts each kind", () => {
    const stock = atOutpost().chaosHighway!.outposts[1].stock;
    for (const f of STOCK_FILTERS) {
      const shown = filteredStock(stock, f);
      expect(stockCount(stock, f)).toBe(shown.length);
      if (f !== "all") expect(shown.every((p) => kindFilter(partDef(p.defId).kind) === f)).toBe(true);
    }
    expect(filteredStock(stock, "all")).toEqual(stock);
  });

  it("lists storage and only the shown truck's spares for sale", () => {
    const w = atOutpost();
    const hauler = haulerOf(w);
    const spare = w.chaosHighway!.outposts[1].stock.find((p) => canStowPart(hauler, p))!;
    stowPart(w, hauler, spare);

    expect(sellableParts(w, hauler).map((p) => p.id)).toEqual([spare.id]);
    expect(sellableParts(w, playerVehicle(w)).map((p) => p.id)).toEqual([]);
  });
});

describe("the garage storage order and filter", () => {
  const w = emptyWorld();
  const scrapA = makePart(w, "scrapPanels", 3);
  const gun = makePart(w, "mg", 0);
  const scrapB = makePart(w, "scrapPanels", 0);
  const engine = makePart(w, "stockEngine", 0);
  const scrapC = makePart(w, "scrapPanels", 1);
  const mixed = [scrapA, engine, gun, scrapB, scrapC];

  it("puts like parts together, weapons first and the best condition first", () => {
    expect(storageOrder(mixed).map((p) => p.id)).toEqual([gun.id, engine.id, scrapB.id, scrapC.id, scrapA.id]);
  });

  it("leaves the input array as it was", () => {
    const before = mixed.map((p) => p.id);
    storageOrder(mixed);
    expect(mixed.map((p) => p.id)).toEqual(before);
  });

  it("keeps the pick while its kind is stored and nothing outside it joined", () => {
    const seen = new Set(mixed.map((p) => p.id));
    expect(storageFilterAfter(mixed, "armor", seen)).toBe("armor");
    expect(storageFilterAfter(mixed, "all", seen)).toBe("all");
  });

  it("goes back to All when the kind has no part left", () => {
    expect(storageFilterAfter([gun], "armor", new Set([gun.id]))).toBe("all");
  });

  it("goes back to All when a part outside the pick joins", () => {
    const seen = new Set([scrapA.id, scrapB.id]);
    expect(storageFilterAfter([scrapA, scrapB, gun], "armor", seen)).toBe("all");
  });

  it("keeps the pick when the part that joins matches it", () => {
    const seen = new Set([scrapA.id, gun.id]);
    expect(storageFilterAfter([scrapA, gun, scrapB], "armor", seen)).toBe("armor");
  });
});
