import { defaultSetup } from '../sim/settings';
import { openQuest, QUESTS, setIntroStep } from "../sim/quests";
import { GAME_OPENED_QUESTS } from "../data/quests";
import { describe, expect, it } from "vitest";
import { playerVehicle } from "../sim/damage";
import { addVehicle, emptyWorld, chaosHighwayWorld, npcBrain, openingStopPoint, testDrive } from "../sim/testkit";
import { vehicleStats } from "../sim/stats";
import { refreshVision } from "../sim/vision";
import { cloneWorld, endTurn, newWorld, setMoveOrder } from "../sim/world";
import { startPose } from "../sim/start-pose";
import { startKit } from "../data/start";
import { CONDITION } from "../data/wear";
import { findSpot, gridOf, isMounted, MOUNT_CELLS, mountedParts, type Spot } from "../sim/grid";
import { moveItem } from "../sim/inventory";
import { startRepair } from "../sim/jobs";
import { takeAllLoot } from "../sim/locations";
import { OPENING_WRECK_ID } from "../sim/opening";
import { startSearch } from "../sim/search";
import type { World } from "../sim/types";
import { TEST_MAP } from "../test/map";
import { openingStep } from "../sim/opening";
import { addState } from "../sim/states";
import { clearTips, doneTips, readSeen, setTipsOff, tipsOff, tipKey, tipToShow, TipTurns, type TipId } from "./tips";
import { loadControlsSetting } from "./camera-setting";

describe("driving tips", () => {
  it("teaches WASD until the truck moves, then Space as pause, then the zones", () => {
    const w = emptyWorld();
    const me = playerVehicle(w);
    const seen = new Set<TipId>(["autoStop", "stop", "stopAt", "manual"]);
    expect(tipToShow(w, false, seen, null)).toBe("waypoint");
    expect(doneTips(w, new Set())).not.toContain("waypoint");

    me.speed = 2;
    expect(doneTips(w, new Set())).toContain("waypoint");
    seen.add("waypoint");
    expect(tipToShow(w, false, seen, null)).toBe("drive");

    seen.add("drive");
    expect(tipToShow(w, false, seen, null)).toBe("zones");
  });

  it("never shows the retired order tips and counts them as done", () => {
    const w = emptyWorld();
    const retired: TipId[] = ["autoStop", "stop", "stopAt", "manual"];
    expect(doneTips(w, new Set())).toEqual(expect.arrayContaining(retired));
    const seen = new Set<TipId>(["waypoint", "drive", "zones"]);
    expect(retired).not.toContain(tipToShow(w, true, seen, null));
  });

  it("reads a stored list that still names the retired tips", () => {
    const storage = new Map<string, string>();
    const store = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) } as unknown as Storage;
    store.setItem("roam.tips", JSON.stringify(["waypoint", "stop", "manual"]));
    expect([...readSeen(store)]).toEqual(["waypoint", "stop", "manual"]);
  });

  it("shows no tip to a player who cannot act", () => {
    const w = emptyWorld();
    w.player.state = "dead";
    expect(tipToShow(w, false, new Set(), null)).toBeNull();
  });

  it("shows no tip while a quest is on screen", () => {
    const w = emptyWorld();
    openQuest(w, QUESTS, GAME_OPENED_QUESTS.arrival, "start");
    expect(tipToShow(w, false, new Set(), null)).toBeNull();
  });
});

describe("horn tip", () => {
  it("shows once an NPC is in sight and keeps a shown tip in place", () => {
    const w = emptyWorld();
    const seen = new Set<TipId>(["waypoint", "drive", "stop", "stopAt", "manual", "zones"]);
    expect(tipToShow(w, false, seen, null)).toBeNull();

    const npc = addVehicle(w, "independent", "scout", [], { x: 32, y: 30 });
    npc.brain = npcBrain("scavenger", npc.pos, ["scavenger"]);
    refreshVision(w);
    expect(tipToShow(w, false, seen, null)).toBe("honk");

    const driving = new Set<TipId>();
    expect(tipToShow(w, false, driving, "waypoint")).toBe("waypoint");
  });

  it("ignores an NPC out of sight", () => {
    const w = emptyWorld();
    const npc = addVehicle(w, "independent", "scout", [], { x: 58, y: 58 });
    npc.brain = npcBrain("scavenger", npc.pos, ["scavenger"]);
    refreshVision(w);
    expect(tipToShow(w, false, new Set(["waypoint", "drive", "zones"]), null)).toBeNull();
  });
});

describe("aim tip", () => {
  const driving = new Set<TipId>(["waypoint", "drive", "stop", "stopAt", "manual"]);

  function withRaider() {
    const w = emptyWorld();
    const npc = addVehicle(w, "scrapjaw", "scout", [], { x: 32, y: 30 });
    npc.brain = npcBrain("raider", npc.pos, ["raider"]);
    refreshVision(w);
    return { w, npc };
  }

  it("waits for a real fight, not for a hostile in sight", () => {
    const { w } = withRaider();
    expect(tipToShow(w, false, driving, null)).not.toBe("autoFire");
    expect(tipToShow(w, false, new Set([...driving, "autoFire"]), null)).not.toBe("aim");
  });

  it("explains auto fire at the first fight, then aiming at the next", () => {
    const { w, npc } = withRaider();
    addState(w, "combat", npc.id, w.player.vehicleId, { kind: "none" });
    expect(tipToShow(w, false, driving, null)).toBe("autoFire");
    expect(tipToShow(w, false, new Set([...driving, "autoFire"]), null)).toBe("aim");
  });

  it("stays away from a neutral", () => {
    const w = emptyWorld();
    const npc = addVehicle(w, "independent", "scout", [], { x: 32, y: 30 });
    npc.brain = npcBrain("trader", npc.pos, ["trader"]);
    refreshVision(w);
    expect(tipToShow(w, false, driving, null)).toBe("honk");
  });

  it("is done once a gun aims at a part", () => {
    const { w, npc } = withRaider();
    const me = playerVehicle(w);
    const gun = vehicleStats(w, me).weapons[0].part.id;
    me.weaponOrders[gun] = { targetId: npc.id, aim: "body" };
    expect(doneTips(w, new Set())).not.toContain("aim");
    me.weaponOrders[gun] = { targetId: npc.id, aim: "engine" };
    expect(doneTips(w, new Set())).toContain("aim");
  });
});

describe("farewell tip", () => {
  const allButFarewell: TipId[] = ["waypoint", "drive", "autoStop", "stop", "stopAt", "manual", "zones", "honk"];

  it("shows once the player drives well past where traders first show up", () => {
    const w = emptyWorld();
    const spawn = startPose().pos;
    playerVehicle(w).pos = { x: spawn.x + 60, y: spawn.y };
    expect(tipToShow(w, false, new Set(allButFarewell), null)).toBeNull();
    playerVehicle(w).pos = { x: spawn.x + 80, y: spawn.y };
    expect(tipToShow(w, false, new Set(allButFarewell), null)).toBe("farewell");
  });

  it("stays away from a start with the arrival story, which ends in a scene of its own", () => {
    const w = emptyWorld();
    const spawn = startPose().pos;
    playerVehicle(w).pos = { x: spawn.x + 80, y: spawn.y };
    setIntroStep(w, "drive");
    expect(tipToShow(w, false, new Set(allButFarewell), null)).toBeNull();
  });

  it("is still a known id in a stored list", () => {
    const storage = { getItem: () => JSON.stringify(["farewell"]), setItem: () => {}, removeItem: () => {} } as unknown as Storage;
    expect(readSeen(storage).has("farewell")).toBe(true);
  });

  it("waits for the horn tip", () => {
    const w = emptyWorld();
    const spawn = startPose().pos;
    playerVehicle(w).pos = { x: spawn.x + 80, y: spawn.y };
    expect(tipToShow(w, false, new Set(allButFarewell.filter((id) => id !== "honk")), null)).toBeNull();
  });
});

describe("zones tip", () => {
  const manual = (turn: number) => {
    const w = emptyWorld();
    playerVehicle(w).direct = true;
    w.turn = turn;
    return w;
  };

  it("ends after two turns played in manual mode while it showed", () => {
    const turns = new TipTurns();
    expect(turns.count(manual(5), "zones")).toBeNull();
    expect(turns.count(manual(6), "zones")).toBeNull();
    expect(turns.count(manual(7), "zones")).toBe("zones");
  });

  it("counts turns played in route mode too, but none while the tip is hidden", () => {
    const turns = new TipTurns();
    turns.count(manual(1), "zones");
    const route = manual(2);
    playerVehicle(route).direct = false;
    expect(turns.count(route, "zones")).toBeNull();
    expect(turns.count(manual(3), null)).toBeNull();
    expect(turns.count(manual(4), "zones")).toBe("zones");
  });

  it("shows once the pause tip is seen", () => {
    const w = emptyWorld();
    expect(tipToShow(w, false, new Set<TipId>(["waypoint"]), null)).toBe("drive");
    expect(tipToShow(w, false, new Set<TipId>(["waypoint", "drive"]), null)).toBe("zones");
  });

  it("counts nothing for a tip that has no turn count", () => {
    const turns = new TipTurns();
    turns.count(manual(1), "manual");
    expect(turns.count(manual(9), "manual")).toBeNull();
  });
});

describe("opening tips", () => {
  let template: World | undefined;
  const opening = (): World => cloneWorld((template ??= newWorld(1, startKit("standard"), TEST_MAP, defaultSetup("roaming"), false)));

  const turns = (w: World, n: number): World => {
    let next = w;
    for (let i = 0; i < n; i++) next = endTurn(next, testDrive);
    return next;
  };
  const untilIdle = (w: World): World => {
    let next = w;
    for (let i = 0; i < 10 && playerVehicle(next).job; i++) next = turns(next, 1);
    return next;
  };
  const refresh = (w: World, seen: Set<TipId>): TipId | null => {
    for (const id of doneTips(w, seen)) seen.add(id);
    return tipToShow(w, false, seen, null);
  };
  const parked = (w: World): World => {
    const me = playerVehicle(w);
    me.pos = openingStopPoint(w);
    me.speed = 0;
    me.order = null;
    return w;
  };
  const engineId = (w: World): string => mountedParts(playerVehicle(w)).find((p) => p.defId === "stockEngine")!.id;
  const cage = (w: World) => playerVehicle(w).items.find((it) => it.kind === "part" && it.part.defId === "cage")!;
  const cageSpot = (w: World, mount: boolean): Spot => {
    const me = playerVehicle(w);
    const item = cage(w);
    const others = me.items.filter((it) => it !== item);
    const spot = mount ? findSpot(gridOf(me), others, item, MOUNT_CELLS.armor, null) : findSpot(gridOf(me), others, item, null, MOUNT_CELLS.armor);
    if (!spot) throw new Error("No spot for the cage");
    return spot;
  };
  const looted = (): World => takeAllLoot(untilIdle(startSearch(parked(opening()), OPENING_WRECK_ID)), OPENING_WRECK_ID);

  it("walks a new player from the wreck through search, loot, patch and the cage, then hands over to the driving tips", () => {
    const seen = new Set<TipId>();
    let w = opening();
    expect(refresh(w, seen)).toBe("wreck");

    w = setMoveOrder(w, { kind: "stopAt", dest: openingStopPoint(w) });
    expect(refresh(w, seen)).toBe("wreck");
    expect(seen.has("waypoint") || seen.has("stopAt")).toBe(false);

    w = parked(w);
    expect(refresh(w, seen)).toBe("search");
    expect(seen.has("wreck")).toBe(true);

    w = startSearch(w, OPENING_WRECK_ID);
    expect(refresh(w, seen)).toBe("search");
    w = untilIdle(w);
    expect(refresh(w, seen)).toBe("loot");

    w = takeAllLoot(w, OPENING_WRECK_ID);
    expect(refresh(w, seen)).toBe("patch");

    w = untilIdle(startRepair(w, engineId(w)));
    expect(refresh(w, seen)).toBe("install");

    w = untilIdle(moveItem(w, cage(w).id, cageSpot(w, true)));
    expect(openingStep(w)).toBeNull();
    expect(refresh(w, seen)).toBe("waypoint");
    expect([...seen]).toEqual(["wreck", "search", "loot", "patch", "install", "autoStop", "stop", "stopAt", "manual"]);
  });

  it("drops the patch step once the engine is junk, as no patch fixes it", () => {
    const w = looted();
    const engine = mountedParts(playerVehicle(w)).find((p) => p.id === engineId(w))!;
    engine.wear = CONDITION.maxWear + 1;
    engine.hp = 0;
    expect(refresh(w, new Set<TipId>())).not.toBe("patch");
  });

  it("skips a step the player closes and lets the driving tips show", () => {
    const w = opening();
    expect(tipToShow(w, false, new Set(), null)).toBe("wreck");
    expect(tipToShow(w, false, new Set<TipId>(["wreck"]), null)).toBe("waypoint");
  });

  it("keeps the step through a wrong pick: the cab patched first, the cage stowed in cargo", () => {
    const seen = new Set<TipId>();
    let w = looted();
    expect(refresh(w, seen)).toBe("patch");
    const cab = mountedParts(playerVehicle(w)).find((p) => p.defId === "cabBroad")!;
    w = untilIdle(startRepair(w, cab.id));
    expect(refresh(w, seen)).toBe("patch");

    w = untilIdle(startRepair(w, engineId(w)));
    w = untilIdle(moveItem(w, cage(w).id, cageSpot(w, false)));
    expect(isMounted(playerVehicle(w).chassisId, cage(w))).toBe(false);
    expect(refresh(w, seen)).toBe("install");
  });

  it("goes moot when an NPC empties the wreck first", () => {
    const w = opening();
    const stock = w.salvage.find((s) => s.id === OPENING_WRECK_ID)!;
    stock.goods = { scrap: 0, parts: 0 };
    stock.parts = [];
    expect(openingStep(w)).toBeNull();
    expect(tipToShow(w, false, new Set(), null)).toBe("waypoint");
  });

  it("skips the patch step once no parts are left to patch with", () => {
    let w = looted();
    const me = playerVehicle(w);
    me.items = me.items.filter((it) => !(it.kind === "good" && it.good === "parts"));
    expect(openingStep(w)).toBe("install");
    w = untilIdle(moveItem(w, cage(w).id, cageSpot(w, true)));
    expect(openingStep(w)).toBeNull();
  });

  it("has no opening step in a game without the opening wreck, like an old save", () => {
    expect(openingStep(emptyWorld())).toBeNull();
  });
});

describe("tips in a Chaos Highway run", () => {
  it("runs no opening and offers no horn", () => {
    const w = chaosHighwayWorld(3);
    addVehicle(w, "scrapjaw", "wagon", ["mg"], { x: playerVehicle(w).pos.x + 4, y: playerVehicle(w).pos.y }).brain = npcBrain("buggy", playerVehicle(w).pos, ["raider"]);
    refreshVision(w);
    const seen = new Set<TipId>(["waypoint", "drive", "autoStop", "stop", "stopAt", "manual", "zones", "aim"]);

    expect(openingStep(w)).toBeNull();
    expect(tipToShow(w, false, seen, null)).not.toBe("honk");
  });
});

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  } as Storage;
}

describe("tips switch", () => {
  it("reads absent as on and 1 as off, and throws on anything else", () => {
    const s = memoryStorage();
    expect(tipsOff(s)).toBe(false);
    s.setItem("roam.tipsOff", "1");
    expect(tipsOff(s)).toBe(true);
    s.setItem("roam.tipsOff", "yes");
    expect(() => tipsOff(s)).toThrow();
  });

  it("round-trips through storage", () => {
    const s = memoryStorage();
    setTipsOff(s, true);
    expect(tipsOff(s)).toBe(true);
    setTipsOff(s, false);
    expect(s.getItem("roam.tipsOff")).toBeNull();
  });

  it("clears with the seen tips for a new game", () => {
    const s = memoryStorage();
    s.setItem("roam.tips", "[]");
    setTipsOff(s, true);
    clearTips(s);
    expect([s.getItem("roam.tips"), s.getItem("roam.tipsOff")]).toEqual([null, null]);
  });
});

describe("tip text", () => {
  it("teaches a click to drive in click controls and WASD in key controls, and leaves other tips alone", () => {
    const stored = new Map<string, string>();
    const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
    const controls = loadControlsSetting(storage);
    expect(tipKey("wreck")).toBe("hint.click.wreck");
    expect(tipKey("waypoint")).toBe("hint.click.waypoint");
    expect(tipKey("search")).toBe("hint.search");
    controls.set("keys");
    expect(tipKey("wreck")).toBe("hint.wreck");
    controls.set("click");
  });
});
