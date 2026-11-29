import { afterEach, describe, expect, it, vi } from "vitest";
import { resolve } from "../text/resolve";
import { t } from "../text/msg";
import { buildNote, controlsFor, entryEnabled, entryReason, type MenuEntry } from "./game-menu";
import { openWebGL } from "../three/webgl";
import { modeRulesOf } from "../sim/settings";

describe("entryEnabled", () => {
  const states = [
    { hasSave: false, expected: { mainMenu: true, save: true, unstuck: true, load: false, options: true, fullscreen: true, tips: true, help: true, report: true } },
    { hasSave: true, expected: { mainMenu: true, save: true, unstuck: true, load: true, options: true, fullscreen: true, tips: true, help: true, report: true } },
  ];
  for (const { hasSave, expected } of states) {
    it(`saved ${hasSave}: nothing is locked by a playing turn`, () => {
      for (const entry of Object.keys(expected) as MenuEntry[]) {
        expect(entryEnabled(entry, hasSave)).toBe(expected[entry]);
      }
    });
  }
});

describe("map key", () => {
  const rows = controlsFor(modeRulesOf("roaming")).flatMap((g) => g.controls);

  it("is M, and no help row names K or a mute key", () => {
    const map = rows.find((c) => resolve(c.does, "en") === "Map");
    expect(map?.keys).toEqual(["M"]);
    expect(rows.some((c) => c.keys.includes("K"))).toBe(false);
    expect(rows.some((c) => resolve(c.does, "en") === "Mute")).toBe(false);
  });
});

describe("entryReason", () => {
  it("names why Load is off", () => {
    expect(resolve(entryReason("load", false)!, "en")).toBe("No saves yet");
    expect(entryReason("load", true)).toBeNull();
  });
  it("gives Save no reason, so a turn that plays never greys it", () => {
    expect(entryReason("save", true)).toBeNull();
    expect(entryReason("help", false)).toBeNull();
  });
});

describe("Main menu", () => {
  it("replaces New game as the first entry, and is on unless saves are held", () => {
    expect(resolve(t("menu.mainMenu"), "en")).toBe("Main menu");
    expect(entryReason("mainMenu", false)).toBeNull();
    expect(resolve(entryReason("mainMenu", true, t("save.held"))!, "en")).toBe(resolve(t("save.held"), "en"));
  });
});

describe("the help rows of a mode", () => {
  const radioRows = (mode: "roaming" | "chaosHighway") =>
    controlsFor(modeRulesOf(mode)).flatMap((g) => g.controls).filter((c) => c.keys.some((k) => k === "T" || k === "H" || k === "9"));

  it("leave out the radio, reply and honk keys where there is no radio", () => {
    expect(radioRows("chaosHighway")).toEqual([]);
  });

  it("keep them in Roaming", () => {
    expect(radioRows("roaming")).toHaveLength(3);
  });
});

describe("the Esc help row", () => {
  const escRow = () => controlsFor(modeRulesOf("roaming"), "keys").flatMap((g) => g.controls).find((c) => c.keys.some((k) => k !== "" && typeof k !== "string" && resolve(k, "en") === "Esc"));

  it("sits in the key groups and says what Esc does in both languages", () => {
    expect(resolve(escRow()!.does, "en")).toBe("Close a screen or open the menu");
    expect(resolve(escRow()!.does, "ru")).toBe("Закрыть экран или открыть меню");
  });

  it("is absent from the touch help", () => {
    const rows = controlsFor(modeRulesOf("roaming"), "touch").flatMap((g) => g.controls);
    expect(rows.some((c) => c.keys.some((k) => k !== "" && typeof k !== "string" && resolve(k, "en") === "Esc"))).toBe(false);
  });
});

describe("the help of a touch screen", () => {
  it("holds the Touch group alone, with no key caps", () => {
    const groups = controlsFor(modeRulesOf("roaming"), "touch");
    expect(groups.map((g) => resolve(g.title, "en"))).toEqual(["Touch"]);
    const keys = groups.flatMap((g) => g.controls).flatMap((c) => c.keys).map((k) => (typeof k === "string" ? k : resolve(k, "en")));
    expect(keys).not.toContain("Space");
    expect(keys).toContain("Pinch");
  });

  it("keeps the key groups on a screen with a keyboard", () => {
    expect(controlsFor(modeRulesOf("roaming"), "keys").length).toBeGreaterThan(1);
  });
});

describe("the help while a gamepad drives", () => {
  const padKeys = () =>
    controlsFor(modeRulesOf("roaming"), "pad")
      .flatMap((g) => g.controls)
      .flatMap((c) => c.keys)
      .map((k) => (typeof k === "string" ? k : resolve(k, "en")));

  it("holds the Controller group alone, named by pad buttons and not keys", () => {
    expect(controlsFor(modeRulesOf("roaming"), "pad").map((g) => resolve(g.title, "en"))).toEqual(["Controller"]);
    expect(padKeys()).toEqual(expect.arrayContaining(["A", "B", "RT", "Left stick"]));
    expect(padKeys()).not.toContain("Space");
  });
});

describe("buildNote", () => {
  afterEach(() => vi.unstubAllGlobals());

  function drawOn(renderer: string) {
    const context = { RENDERER: 3, getExtension: () => null, getParameter: () => renderer };
    openWebGL({ getContext: () => context, addEventListener: () => {}, removeEventListener: () => {} } as unknown as HTMLCanvasElement, {});
  }

  it("names the browser host and the renderer", () => {
    vi.stubGlobal("window", {});
    drawOn("Test GPU");
    expect(resolve(buildNote(), "en")).toMatch(/, browser, drawing on Test GPU$/);
  });

  it("names the desktop host", () => {
    const calls = Object.fromEntries(["readAll", "put", "remove", "appendLog", "readLog"].map((name) => [name, () => {}]));
    vi.stubGlobal("window", { roamDesktop: { kind: "desktop", saves: calls } });
    drawOn("Test GPU");
    expect(resolve(buildNote(), "en")).toMatch(/, desktop app, drawing on Test GPU$/);
    expect(resolve(buildNote(), "ru")).toMatch(/десктопное приложение, отрисовка через Test GPU$/);
  });
});
