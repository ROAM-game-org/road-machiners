import { describe, expect, it } from "vitest";
import { appliedSize, fitsLayer, LAYER_MIN, loadUiSize, UI_SIZE_KEY, UI_SIZES, UiSize, type LayerBox } from "./ui-size";

const HANDHELD = { width: 1280, height: 720 };
const SMALL = { width: 800, height: 700 };
const BIG = { width: 3840, height: 2160 };

function layer(): LayerBox {
  return { style: { width: "", height: "", transform: "", transformOrigin: "" } };
}

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

function root() {
  const props = new Map<string, string>();
  return { style: { setProperty: (n: string, v: string) => void props.set(n, v) }, props };
}

describe("fitting steps", () => {
  it("offers the steps that keep a 1280x720 window at 1024x600 or more", () => {
    expect(UI_SIZES.filter((s) => fitsLayer(s, HANDHELD))).toEqual([0.8, 0.9, 1, 1.15]);
  });
  it("offers every step on a 4K screen", () => {
    expect(UI_SIZES.filter((s) => fitsLayer(s, BIG))).toEqual([...UI_SIZES]);
  });
  it("applies the largest fitting step at most the pick", () => {
    expect(appliedSize(1.3, HANDHELD)).toBe(1.15);
    expect(appliedSize(0.9, HANDHELD)).toBe(0.9);
    expect(appliedSize(1.3, BIG)).toBe(1.3);
  });
  it("scales a window narrower than the layer down to the layer width", () => {
    const size = appliedSize(1, SMALL);
    expect(size).toBeCloseTo(800 / LAYER_MIN.width);
    expect(SMALL.height / size).toBeGreaterThanOrEqual(LAYER_MIN.height);
  });
  it("scales a short window down to the layer height", () => {
    expect(appliedSize(1, { width: 1280, height: 480 })).toBeCloseTo(480 / LAYER_MIN.height);
  });
  it("throws on a pick that is no step", () => {
    expect(() => appliedSize(1.1, BIG)).toThrow();
  });
  it("throws on a non-finite or non-positive size", () => {
    expect(() => fitsLayer(Number.NaN, BIG)).toThrow();
    expect(() => fitsLayer(0, BIG)).toThrow();
    expect(() => fitsLayer(-1, BIG)).toThrow();
  });
});

describe("UiSize", () => {
  it("writes no style at 100%", () => {
    const box = layer();
    new UiSize(null, [box], root(), BIG, 1);
    expect(box.style).toEqual({ width: "", height: "", transform: "", transformOrigin: "" });
  });
  it("sizes the layer box by the layer units and scales it at 130%", () => {
    const box = layer();
    const scale = root();
    new UiSize(null, [box], scale, BIG, 1.3);
    expect(box.style.transform).toBe("scale(1.3)");
    expect(box.style.transformOrigin).toBe("0 0");
    expect(box.style.width).toBe("var(--layer-w)");
    expect(box.style.height).toBe("var(--layer-h)");
    expect(scale.props.get("--ui-scale")).toBe("1.3");
  });
  it("clears the style when the size returns to 100%", () => {
    const box = layer();
    const size = new UiSize(null, [box], root(), BIG, 0.8);
    size.set(1);
    expect(box.style.transform).toBe("");
    expect(box.style.width).toBe("");
  });
  it("keeps the stored pick while a window makes it too big", () => {
    const saved = store();
    const size = new UiSize(saved, [layer()], root(), BIG, 1);
    size.set(1.3);
    size.refit(HANDHELD);
    expect(size.applied()).toBe(1.15);
    expect(size.pick()).toBe(1.3);
    expect(saved.data.get(UI_SIZE_KEY)).toBe("1.3");
    size.refit(BIG);
    expect(size.applied()).toBe(1.3);
  });
  it("keeps the last good layer on a zero or non-finite window", () => {
    const size = new UiSize(null, [layer()], root(), BIG, 1.3);
    size.refit({ width: 0, height: 0 });
    size.refit({ width: Number.NaN, height: 300 });
    expect(size.applied()).toBe(1.3);
    expect(size.layerSize().width).toBeCloseTo(BIG.width / 1.3);
  });
  it("converts pixels, points and rects to layer pixels", () => {
    const small = new UiSize(null, [], null, BIG, 0.8);
    const big = new UiSize(null, [], null, BIG, 1.3);
    expect(small.toLayer(80)).toBeCloseTo(100);
    expect(big.toLayer(130)).toBeCloseTo(100);
    expect(big.layerPoint(130, 260)).toEqual({ x: 100, y: 200 });
    const rect = { getBoundingClientRect: () => ({ left: 13, top: 26, right: 39, bottom: 52, width: 26, height: 26 }) };
    expect(big.layerRect(rect)).toEqual({ left: 10, top: 20, right: 30, bottom: 40, width: 20, height: 20 });
  });
  it("notifies subscribers on a pick and stops after unsubscribe", () => {
    const size = new UiSize(null, [], null, BIG, 1);
    let calls = 0;
    const off = size.subscribe(() => calls++);
    size.set(1.15);
    off();
    size.set(1);
    expect(calls).toBe(1);
  });
});

describe("loadUiSize", () => {
  it("loads 100% for a missing or unknown stored value", () => {
    expect(loadUiSize(store(), "", false, [], root(), BIG).pick()).toBe(1);
    expect(loadUiSize(store({ [UI_SIZE_KEY]: "7" }), "", false, [], root(), BIG).pick()).toBe(1);
  });
  it("loads the stored pick", () => {
    expect(loadUiSize(store({ [UI_SIZE_KEY]: "0.8" }), "", false, [], root(), BIG).pick()).toBe(0.8);
  });
  it("takes ?ui-size in dev for the visit without storing it", () => {
    const saved = store();
    expect(loadUiSize(saved, "?ui-size=130", true, [], root(), BIG).pick()).toBe(1.3);
    expect(saved.data.size).toBe(0);
    expect(loadUiSize(saved, "?ui-size=130", false, [], root(), BIG).pick()).toBe(1);
  });
});
