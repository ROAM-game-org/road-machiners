type SettingStore = Pick<Storage, "getItem" | "setItem">;

export class ChoiceSetting<T extends string> {
  private current: T;
  private readonly subscribers = new Set<(value: T) => void>();

  constructor(
    private readonly key: string,
    private readonly values: readonly T[],
    private readonly fallback: T,
    private readonly storage: SettingStore | null,
  ) {
    if (!values.includes(fallback)) throw new Error(`The default ${fallback} is not one of ${values.join(", ")} for ${key}`);
    this.current = this.stored();
  }

  list(): readonly T[] {
    return this.values;
  }

  value(): T {
    return this.current;
  }

  stored(): T {
    const raw = this.storage?.getItem(this.key);
    return this.values.find((value) => value === raw) ?? this.fallback;
  }

  set(value: T): void {
    if (!this.values.includes(value)) throw new Error(`${this.key} takes ${this.values.join(", ")}, not ${String(value)}`);
    if (value === this.current) return;
    this.current = value;
    this.storage?.setItem(this.key, value);
    for (const fn of this.subscribers) fn(value);
  }

  subscribe(fn: (value: T) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}

export type ShadowQuality = "full" | "low" | "off";
export type Switch = "on" | "off";
export type Detail = "full" | "light";

export interface GraphicsSettings {
  shadows: ChoiceSetting<ShadowQuality>;
  antialias: ChoiceSetting<Switch>;
  dust: ChoiceSetting<Detail>;
  clouds: ChoiceSetting<Detail>;
  blur: ChoiceSetting<Switch>;
}

export function loadGraphicsSettings(storage: SettingStore | null, shadowDefault: ShadowQuality): GraphicsSettings {
  return {
    shadows: new ChoiceSetting<ShadowQuality>("roam.gfx.shadows", ["full", "low", "off"], shadowDefault, storage),
    antialias: new ChoiceSetting<Switch>("roam.gfx.antialias", ["on", "off"], "on", storage),
    dust: new ChoiceSetting<Detail>("roam.gfx.dust", ["full", "light"], "full", storage),
    clouds: new ChoiceSetting<Detail>("roam.gfx.clouds", ["full", "light"], "full", storage),
    blur: new ChoiceSetting<Switch>("roam.gfx.blur", ["on", "off"], "on", storage),
  };
}

let active = loadGraphicsSettings(null, "full");
let runningAntialias: Switch = "on";

export function installGraphicsSettings(storage: SettingStore, shadowDefault: ShadowQuality): GraphicsSettings {
  active = loadGraphicsSettings(storage, shadowDefault);
  runningAntialias = active.antialias.value();
  return active;
}

export function graphics(): GraphicsSettings {
  return active;
}

export function contextAntialias(): Switch {
  return runningAntialias;
}

export function antialiasPending(stored: Switch, running: Switch): boolean {
  return stored !== running;
}

export const SUN_SHADOW_SIZE: Record<ShadowQuality, number> = { full: 4096, low: 2048, off: 2048 };

export function sunShadowSize(quality: ShadowQuality, cap: number): number {
  return Math.min(SUN_SHADOW_SIZE[quality], cap);
}

export function spotShadowsOn(fit: boolean, quality: ShadowQuality, allowed: boolean): boolean {
  return allowed && fit && quality === "full";
}

export function frameSamples(antialias: Switch, onSamples: number, allowed: boolean): number {
  return allowed && antialias === "on" ? onSamples : 0;
}

export function scaledBudget(full: number, detail: Detail): number {
  return detail === "full" ? full : Math.max(1, Math.floor(full / 2));
}

export function densityScale(full: number, detail: Detail): number {
  return detail === "full" ? full : full / 2;
}
