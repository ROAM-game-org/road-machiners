import { describe, expect, it } from "vitest";
import { CAMERA_KEY, CONTROLS_KEY, CameraSetting, ControlsSetting, controlsSetting, loadControlsSetting, FOV_KEY, FovSetting, RENDER_SCALE_KEY, RenderScaleSetting, VIEW_KEY, ViewSetting, cameraSetting, followRenderScale, loadCameraSetting, loadRenderScaleSetting, loadViewSetting, renderScaleSetting, viewSetting } from "./camera-setting";

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

describe("camera setting", () => {
  it("is auto with nothing stored or with a value it does not know", () => {
    expect(new CameraSetting(store()).mode()).toBe("auto");
    expect(new CameraSetting(store({ [CAMERA_KEY]: "wide" })).mode()).toBe("auto");
    expect(new CameraSetting(store({ [CAMERA_KEY]: "auto" })).mode()).toBe("auto");
    expect(new CameraSetting(store({ [CAMERA_KEY]: "centered" })).mode()).toBe("centered");
  });

  it("stores the pick and tells subscribers until they leave", () => {
    const saved = store();
    const setting = new CameraSetting(saved);
    const seen: string[] = [];
    const leave = setting.subscribe(() => seen.push(setting.mode()));
    setting.set("centered");
    expect(saved.data.get(CAMERA_KEY)).toBe("centered");
    setting.set("centered");
    leave();
    setting.set("auto");
    expect(saved.data.get(CAMERA_KEY)).toBe("auto");
    expect(seen).toEqual(["centered"]);
  });

  it("flips between the two modes and stores each", () => {
    const saved = store();
    const setting = new CameraSetting(saved);
    setting.toggle();
    expect(setting.mode()).toBe("centered");
    expect(saved.data.get(CAMERA_KEY)).toBe("centered");
    setting.toggle();
    expect(setting.mode()).toBe("auto");
  });

  it("makes the loaded setting the one every screen reads", () => {
    const loaded = loadCameraSetting(store({ [CAMERA_KEY]: "centered" }));
    expect(cameraSetting()).toBe(loaded);
    expect(cameraSetting().mode()).toBe("centered");
  });
});

describe("view setting", () => {
  it("is isometric with nothing stored or with a value it does not know", () => {
    expect(new ViewSetting(store()).mode()).toBe("isometric");
    expect(new ViewSetting(store({ [VIEW_KEY]: "chase" })).mode()).toBe("isometric");
    expect(new ViewSetting(store({ [VIEW_KEY]: "third" })).mode()).toBe("third");
  });

  it("stores the pick and tells subscribers until they leave", () => {
    const saved = store();
    const setting = new ViewSetting(saved);
    const seen: string[] = [];
    const leave = setting.subscribe(() => seen.push(setting.mode()));
    setting.set("third");
    setting.set("third");
    leave();
    setting.set("isometric");
    expect(saved.data.get(VIEW_KEY)).toBe("isometric");
    expect(seen).toEqual(["third"]);
  });

  it("flips between the two views and stores each", () => {
    const saved = store();
    const setting = new ViewSetting(saved);
    setting.toggle();
    expect(setting.mode()).toBe("third");
    expect(saved.data.get(VIEW_KEY)).toBe("third");
    setting.toggle();
    expect(setting.mode()).toBe("isometric");
  });

  it("makes the loaded setting the one the camera reads", () => {
    const loaded = loadViewSetting(store({ [VIEW_KEY]: "third" }));
    expect(viewSetting()).toBe(loaded);
    expect(viewSetting().mode()).toBe("third");
  });
});

describe("render scale setting", () => {
  it("is full with nothing stored or with a value it does not know", () => {
    expect(new RenderScaleSetting(store()).scale()).toBe(1);
    expect(new RenderScaleSetting(store({ [RENDER_SCALE_KEY]: "0.6" })).scale()).toBe(1);
    expect(new RenderScaleSetting(store({ [RENDER_SCALE_KEY]: "half" })).scale()).toBe(1);
    expect(new RenderScaleSetting(store({ [RENDER_SCALE_KEY]: "0.75" })).scale()).toBe(0.75);
    expect(new RenderScaleSetting(store({ [RENDER_SCALE_KEY]: "0.5" })).scale()).toBe(0.5);
  });

  it("stores the pick and tells subscribers until they leave", () => {
    const saved = store();
    const setting = new RenderScaleSetting(saved);
    const seen: number[] = [];
    const leave = setting.subscribe(() => seen.push(setting.scale()));
    setting.set(0.75);
    expect(saved.data.get(RENDER_SCALE_KEY)).toBe("0.75");
    setting.set(0.75);
    leave();
    setting.set(0.5);
    expect(saved.data.get(RENDER_SCALE_KEY)).toBe("0.5");
    expect(seen).toEqual([0.75]);
  });

  it("gives the renderer a share of the screen pixel density", () => {
    const setting = new RenderScaleSetting(store());
    expect(setting.pixelRatio(2)).toBe(2);
    setting.set(0.75);
    expect(setting.pixelRatio(2)).toBe(1.5);
    setting.set(0.5);
    expect(setting.pixelRatio(2)).toBe(1);
    expect(setting.pixelRatio(1)).toBe(0.5);
  });

  it("keeps the loaded setting for the game to read", () => {
    const loaded = loadRenderScaleSetting(store({ [RENDER_SCALE_KEY]: "0.5" }));
    expect(renderScaleSetting()).toBe(loaded);
    expect(renderScaleSetting().scale()).toBe(0.5);
  });

  it("sets the renderer's ratio at once and again with a refit on each pick", () => {
    loadRenderScaleSetting(store());
    const ratios: number[] = [];
    let refits = 0;
    followRenderScale({ setPixelRatio: (r) => ratios.push(r) }, () => 2, () => refits++);
    renderScaleSetting().set(0.75);
    expect(ratios).toEqual([2, 1.5]);
    expect(refits).toBe(1);
  });
});

describe("field of view setting", () => {
  it("loads a stored step, falls back to the default for anything else, and saves and announces a new step", () => {
    expect(new FovSetting(store({ [FOV_KEY]: "45" })).degrees()).toBe(45);
    expect(new FovSetting(store({ [FOV_KEY]: "47" })).degrees()).toBe(35);
    expect(new FovSetting(store({ [FOV_KEY]: "90" })).degrees()).toBe(35);
    const saved = store();
    const setting = new FovSetting(saved);
    let heard = 0;
    setting.subscribe(() => heard++);
    setting.set(50);
    expect(saved.data.get(FOV_KEY)).toBe("50");
    expect(heard).toBe(1);
    expect(() => setting.set(52)).toThrow();
    expect(setting.degrees()).toBe(50);
  });
});

describe("controls setting", () => {
  it("is click with nothing stored or with a value it does not know", () => {
    expect(new ControlsSetting(store()).mode()).toBe("click");
    expect(new ControlsSetting(store({ [CONTROLS_KEY]: "stick" })).mode()).toBe("click");
    expect(new ControlsSetting(store({ [CONTROLS_KEY]: "keys" })).mode()).toBe("keys");
  });

  it("stores the pick and tells subscribers until they leave", () => {
    const saved = store();
    const setting = new ControlsSetting(saved);
    const seen: string[] = [];
    const leave = setting.subscribe(() => seen.push(setting.mode()));
    setting.set("keys");
    setting.set("keys");
    leave();
    setting.set("click");
    expect(saved.data.get(CONTROLS_KEY)).toBe("click");
    expect(seen).toEqual(["keys"]);
  });

  it("makes the loaded setting the one the game reads", () => {
    const loaded = loadControlsSetting(store({ [CONTROLS_KEY]: "keys" }));
    expect(controlsSetting()).toBe(loaded);
  });
});
