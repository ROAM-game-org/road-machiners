import { CHASE_VIEW } from "../data/view";
export const CAMERA_KEY = "roam.camera";

export type CameraMode = "auto" | "centered";

type SettingStore = Pick<Storage, "getItem" | "setItem">;

export class CameraSetting {
  private current: CameraMode;
  private readonly subscribers = new Set<() => void>();

  constructor(private readonly storage: SettingStore | null) {
    this.current = storage?.getItem(CAMERA_KEY) === "centered" ? "centered" : "auto";
  }

  mode(): CameraMode {
    return this.current;
  }

  set(mode: CameraMode): void {
    if (mode === this.current) return;
    this.current = mode;
    this.storage?.setItem(CAMERA_KEY, mode);
    for (const fn of this.subscribers) fn();
  }

  toggle(): void {
    this.set(this.current === "auto" ? "centered" : "auto");
  }

  subscribe(fn: () => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}

let active = new CameraSetting(null);

export function loadCameraSetting(storage: SettingStore): CameraSetting {
  active = new CameraSetting(storage);
  return active;
}

export function cameraSetting(): CameraSetting {
  return active;
}

export const VIEW_KEY = "roam.view";

export type ViewMode = "isometric" | "third";

export class ViewSetting {
  private current: ViewMode;
  private readonly subscribers = new Set<() => void>();

  constructor(private readonly storage: SettingStore | null) {
    this.current = storage?.getItem(VIEW_KEY) === "third" ? "third" : "isometric";
  }

  mode(): ViewMode {
    return this.current;
  }

  set(mode: ViewMode): void {
    if (mode === this.current) return;
    this.current = mode;
    this.storage?.setItem(VIEW_KEY, mode);
    for (const fn of this.subscribers) fn();
  }

  toggle(): void {
    this.set(this.current === "isometric" ? "third" : "isometric");
  }

  subscribe(fn: () => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}

let activeView = new ViewSetting(null);

export function loadViewSetting(storage: SettingStore): ViewSetting {
  activeView = new ViewSetting(storage);
  return activeView;
}

export function viewSetting(): ViewSetting {
  return activeView;
}

export const CONTROLS_KEY = "roam.controls";

export type ControlsMode = "click" | "keys";

export class ControlsSetting {
  private current: ControlsMode;
  private readonly subscribers = new Set<() => void>();

  constructor(private readonly storage: SettingStore | null) {
    this.current = storage?.getItem(CONTROLS_KEY) === "keys" ? "keys" : "click";
  }

  mode(): ControlsMode {
    return this.current;
  }

  set(mode: ControlsMode): void {
    if (mode === this.current) return;
    this.current = mode;
    this.storage?.setItem(CONTROLS_KEY, mode);
    for (const fn of this.subscribers) fn();
  }

  subscribe(fn: () => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}

let activeControls = new ControlsSetting(null);

export function loadControlsSetting(storage: SettingStore): ControlsSetting {
  activeControls = new ControlsSetting(storage);
  return activeControls;
}

export function controlsSetting(): ControlsSetting {
  return activeControls;
}

export const FOV_KEY = "roam.fov";

export class FovSetting {
  private current: number;
  private readonly subscribers = new Set<() => void>();

  constructor(private readonly storage: SettingStore | null) {
    const stored = Number(storage?.getItem(FOV_KEY) ?? NaN);
    this.current = isFovStep(stored) ? stored : CHASE_VIEW.fov.defaultDeg;
  }

  degrees(): number {
    return this.current;
  }

  set(degrees: number): void {
    if (!isFovStep(degrees)) throw new Error(`Field of view ${degrees} is not a step from ${CHASE_VIEW.fov.minDeg} to ${CHASE_VIEW.fov.maxDeg}`);
    if (degrees === this.current) return;
    this.current = degrees;
    this.storage?.setItem(FOV_KEY, String(degrees));
    for (const fn of this.subscribers) fn();
  }

  subscribe(fn: () => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}

function isFovStep(degrees: number): boolean {
  const { minDeg, maxDeg, stepDeg } = CHASE_VIEW.fov;
  return Number.isInteger((degrees - minDeg) / stepDeg) && degrees >= minDeg && degrees <= maxDeg;
}

let activeFov = new FovSetting(null);

export function loadFovSetting(storage: SettingStore): FovSetting {
  activeFov = new FovSetting(storage);
  return activeFov;
}

export function fovSetting(): FovSetting {
  return activeFov;
}

export const RENDER_SCALE_KEY = "roam.renderScale";

export const RENDER_SCALES = [1, 0.75, 0.5] as const;

export type RenderScale = (typeof RENDER_SCALES)[number];

export class RenderScaleSetting {
  private current: RenderScale;
  private readonly subscribers = new Set<() => void>();

  constructor(private readonly storage: SettingStore | null) {
    const stored = Number(storage?.getItem(RENDER_SCALE_KEY));
    this.current = RENDER_SCALES.find((scale) => scale === stored) ?? 1;
  }

  scale(): RenderScale {
    return this.current;
  }

  pixelRatio(deviceRatio: number): number {
    return deviceRatio * this.current;
  }

  set(scale: RenderScale): void {
    if (scale === this.current) return;
    this.current = scale;
    this.storage?.setItem(RENDER_SCALE_KEY, String(scale));
    for (const fn of this.subscribers) fn();
  }

  subscribe(fn: () => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}

let activeScale = new RenderScaleSetting(null);

export function loadRenderScaleSetting(storage: SettingStore): RenderScaleSetting {
  activeScale = new RenderScaleSetting(storage);
  return activeScale;
}

export function renderScaleSetting(): RenderScaleSetting {
  return activeScale;
}

export function followRenderScale(target: { setPixelRatio(ratio: number): void }, deviceRatio: () => number, refit: () => void): () => void {
  const apply = () => target.setPixelRatio(activeScale.pixelRatio(deviceRatio()));
  const reapply = () => {
    apply();
    refit();
  };
  apply();
  activeScale.subscribe(reapply);
  return reapply;
}
