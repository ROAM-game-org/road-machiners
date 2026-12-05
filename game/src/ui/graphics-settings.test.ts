import { describe, expect, it } from "vitest";
import { DUST_LOOK, puffsPerCloud } from "../three/render/dust";
import { antialiasPending, densityScale, frameSamples, loadGraphicsSettings, scaledBudget, spotShadowsOn, sunShadowSize } from "./graphics-settings";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe("graphics settings", () => {
  it("default to today's look with empty storage", () => {
    const g = loadGraphicsSettings(memory(), "full");
    expect([g.shadows.value(), g.antialias.value(), g.dust.value(), g.clouds.value(), g.blur.value()]).toEqual(["full", "on", "full", "full", "on"]);
    expect(sunShadowSize("full")).toBe(4096);
    expect(spotShadowsOn(true, "full")).toBe(true);
    expect(frameSamples("on", 4)).toBe(4);
    expect(scaledBudget(DUST_LOOK.maxCards, "full")).toBe(800);
    expect(densityScale(0.5, "full")).toBe(0.5);
    expect(puffsPerCloud(1, "full")).toBe(DUST_LOOK.puffs);
  });

  it("falls back to the default on unknown stored values", () => {
    const g = loadGraphicsSettings(memory({ "roam.gfx.shadows": "ultra", "roam.gfx.dust": "" }), "full");
    expect(g.shadows.value()).toBe("full");
    expect(g.dust.value()).toBe("full");
  });

  it("refuses a value outside its list and keeps the old one", () => {
    const g = loadGraphicsSettings(memory(), "full");
    expect(() => g.shadows.set("ultra" as never)).toThrow();
    expect(g.shadows.value()).toBe("full");
  });

  it("saves a pick, tells subscribers and reloads it", () => {
    const store = memory();
    const g = loadGraphicsSettings(store, "full");
    const seen: string[] = [];
    g.shadows.subscribe((v) => seen.push(v));
    g.shadows.set("low");
    g.shadows.set("low");
    expect(seen).toEqual(["low"]);
    expect(loadGraphicsSettings(store, "full").shadows.value()).toBe("low");
  });

  it("starts shadows at the device's default, and a stored pick still wins", () => {
    expect(loadGraphicsSettings(memory(), "low").shadows.value()).toBe("low");
    expect(loadGraphicsSettings(memory({ "roam.gfx.shadows": "full" }), "low").shadows.value()).toBe("full");
  });

  it("lowers shadow work without removing every light", () => {
    expect(sunShadowSize("low")).toBe(2048);
    expect(spotShadowsOn(true, "low")).toBe(false);
    expect(spotShadowsOn(false, "full")).toBe(false);
  });

  it("keeps every dust cloud at least one card under Light", () => {
    expect(puffsPerCloud(DUST_LOOK.maxCards, "light")).toBeGreaterThanOrEqual(1);
    expect(puffsPerCloud(1, "light")).toBe(DUST_LOOK.puffs / 2);
    expect(puffsPerCloud(0, "light")).toBe(0);
    expect(densityScale(0.5, "light")).toBe(0.25);
    expect(frameSamples("off", 4)).toBe(0);
  });

  it("shows the restart caption only while the pick differs from the running context", () => {
    expect(antialiasPending("off", "on")).toBe(true);
    expect(antialiasPending("on", "on")).toBe(false);
  });
});
