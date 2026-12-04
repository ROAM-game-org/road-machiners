import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../text/msg";
import { resolve } from "../text/resolve";
import { inputModeOf, keyCap, keyLabel, setPadMode, watchInputMode } from "./input-mode";
import type { UiSize } from "./ui-size";

const layer = (width: number, height: number) => ({ width, height });

describe("input mode", () => {
  it("is none on a desktop window", () => {
    expect(inputModeOf(false, layer(1280, 720))).toEqual({ touch: false, compact: false });
  });
  it("is touch on a handheld touchscreen", () => {
    expect(inputModeOf(true, layer(1280, 720))).toEqual({ touch: true, compact: false });
  });
  it("is compact up to 1100 wide", () => {
    expect(inputModeOf(false, layer(1067, 600))).toMatchObject({ compact: true });
    expect(inputModeOf(false, layer(1100, 600))).toMatchObject({ compact: true });
    expect(inputModeOf(false, layer(1101, 600))).toMatchObject({ compact: false });
  });
});

describe("key label", () => {
  afterEach(() => vi.unstubAllGlobals());

  function watch(coarse: boolean): void {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: coarse, addEventListener: () => {} }) });
    const size = { layerSize: () => layer(1280, 720), subscribe: () => () => {} } as unknown as UiSize;
    watchInputMode([{ classList: { toggle: () => {} } } as unknown as HTMLElement], size);
  }

  it("is the plain text under touch", () => {
    watch(true);
    expect(resolve(keyLabel(t("menu.close"), "C"), "en")).toBe("Close");
  });

  it("adds the key cap with a mouse", () => {
    watch(false);
    expect(resolve(keyLabel(t("menu.close"), "C"), "en")).toBe("Close [C]");
  });

  describe("while a gamepad drives", () => {
    function watchPad(): void {
      watch(false);
      vi.stubGlobal("document", { documentElement: { classList: { toggle: () => {} } } });
      setPadMode(true);
    }

    afterEach(() => setPadMode(false));

    it("names the pad button for a key the pad has", () => {
      watchPad();
      expect(resolve(keyLabel(t("menu.close"), "Esc"), "en")).toBe("Close [B]");
      expect(resolve(keyLabel(t("menu.close"), "Space"), "en")).toBe("Close [A]");
    });

    it("drops the cap of a key no pad button sends", () => {
      watchPad();
      expect(resolve(keyLabel(t("menu.close"), "C"), "en")).toBe("Close");
      expect(keyCap("C")).toBeNull();
    });

    it("goes back to key caps once the pad lets go", () => {
      watchPad();
      setPadMode(false);
      expect(resolve(keyLabel(t("menu.close"), "Esc"), "en")).toBe("Close [Esc]");
    });
  });
});
