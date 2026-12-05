import { beforeAll, describe, expect, it, vi } from "vitest";
import { CONFIG } from "../config";
import { RULES } from "../data/rules";
import { buildDrive, captureDrive, freeDrive, initPhysics, restFrame, TURN_STEPS, type Drive, type DriveSnapshot } from "../phys/drive";
import { PHYSICS } from "../data/physics";
import { physicsMove, type PreparedTurn, type Tail } from "../phys/turn";
import { addVehicle, emptyWorld, npcBrain } from "../sim/testkit";
import { dist } from "../sim/vec";
import { playerVehicle } from "../sim/damage";
import type { GameEvent, Vehicle, World } from "../sim/types";
import { endTurn, setMoveOrder } from "../sim/world";
import { addRopeFrames, canTravel, Creep, MOVE_MS, nextSightSample, overshoots, threatsIn, Travel, TurnPreparation, type Playback, committedWorld } from "./travel";
import type { SimJob, SimWorker } from "./shared-sim-worker";
import { headingQuat, restFrames, restWheels, type VehicleFrame } from "../phys/frames";
import { addState, declareFeud } from "../sim/states";
import { standardWorld } from "../test/world-cache";
import { leaveQuest, QUESTS, startQuest } from "../sim/quests";
import { GAME_OPENED_QUESTS } from "../data/quests";
import { perfSnapshot, resetPerf } from "../perf";

const reported = vi.hoisted(() => [] as unknown[]);
vi.mock("./crash", async (original) => ({ ...(await original<typeof import("./crash")>()), reportError: (error: unknown) => void reported.push(error) }));

const TAIL = 11;
const NO_DRIVE = {} as DriveSnapshot;

function makeSafeWorld() {
  const world = standardWorld(1337);
  world.vehicles = [playerVehicle(world)];
  world.events = [];
  return world;
}

describe("turn advancement", () => {
  it("fails loudly when a turn ends a full turn late", () => {
    const travel = new Travel(250, TAIL);
    expect(() => travel.finishClock(MOVE_MS * 2, MOVE_MS)).toThrow(/full turn/);
    travel.finishClock(MOVE_MS * 1.5, MOVE_MS);
    expect(travel.getRemainder(true)).toBeCloseTo(MOVE_MS * 0.5, 6);
  });

  it("keeps planning paused until Space starts waypoint travel", () => {
    const travel = new Travel(250, TAIL);
    travel.update(true, true);
    expect(travel.shouldAdvance(0)).toBe(false);
    expect(travel.press(0, false, true)).toBe(true);
    travel.release();
    expect(travel.shouldAdvance(1000)).toBe(true);
  });

  it("the turn button stops waypoint travel and reports it", () => {
    const world = makeSafeWorld();
    const travel = new Travel(250, TAIL);
    expect(travel.stopAuto(world)).toBe(false);
    travel.press(0, false, true);
    travel.release();
    expect(travel.isAuto(world)).toBe(true);
    expect(travel.stopAuto(world)).toBe(true);
    expect(travel.shouldAdvance(1000)).toBe(false);
  });

  it("Space pauses travel without scheduling an extra turn", () => {
    const travel = new Travel(250, TAIL);
    travel.press(0, false, true);
    travel.release();
    expect(travel.press(100, true, true)).toBe(false);
    travel.release();
    expect(travel.shouldAdvance(1000)).toBe(false);
  });

  it("a tap without safe waypoint travel advances exactly one turn", () => {
    const travel = new Travel(250, TAIL);
    expect(travel.press(0, false, false)).toBe(true);
    expect(travel.press(10, false, false)).toBe(false);
    travel.release();
    expect(travel.shouldAdvance(1000)).toBe(false);
  });

  it("holding Space advances faster, even in combat, until release", () => {
    const travel = new Travel(250, TAIL);
    travel.press(0, false, false);
    expect(travel.isFast(249)).toBe(false);
    expect(travel.isFast(250)).toBe(true);
    travel.update(false, false);
    expect(travel.shouldAdvance(250)).toBe(true);
    travel.release();
    expect(travel.isFast(251)).toBe(false);
    expect(travel.shouldAdvance(251)).toBe(false);
  });

  it.each(["danger", "arrival"])(
    "%s cancels automatic travel until Space is pressed again",
    (reason) => {
      const travel = new Travel(250, TAIL);
      travel.press(0, false, true);
      travel.release();
      travel.update(reason !== "danger", reason !== "arrival");
      expect(travel.shouldAdvance(0)).toBe(false);
      expect(travel.shouldAdvance(1)).toBe(false);
      travel.press(2, false, true);
      travel.release();
      expect(travel.shouldAdvance(2)).toBe(true);
    },
  );

  it("focus loss or a panel clears held input and automatic travel", () => {
    const travel = new Travel(250, TAIL);
    travel.press(0, false, true);
    travel.pause();
    expect(travel.isFast(1000)).toBe(false);
    expect(travel.shouldAdvance(1000)).toBe(false);
  });
});

describe("the felt turn wait", () => {
  const ready = {} as PreparedTurn;
  const withTurns = (take: () => PreparedTurn | null) => {
    const travel = new Travel(250, TAIL);
    Object.assign(travel, { turns: { prepare: vi.fn(), take, isReady: () => false, keptSpeed: () => Infinity } });
    return travel;
  };
  const waits = () => perfSnapshot()["turn-wait"];

  it("records no wait for a turn that was ready when End turn asked for it", () => {
    resetPerf();
    const world = emptyWorld();
    const travel = withTurns(() => ready);
    travel.request(world, NO_DRIVE);
    expect(travel.takeReady(world, NO_DRIVE, 1000)).toBe(ready);
    expect(waits()).toMatchObject({ last: 0, calls: 1 });
  });

  it("records the time from End turn to the turn that began", () => {
    resetPerf();
    const world = emptyWorld();
    let answer: PreparedTurn | null = null;
    const travel = withTurns(() => answer);
    travel.request(world, NO_DRIVE);
    expect(travel.takeReady(world, NO_DRIVE, 1000)).toBeNull();
    expect(travel.takeReady(world, NO_DRIVE, 1200)).toBeNull();
    answer = ready;
    expect(travel.takeReady(world, NO_DRIVE, 1400)).toBe(ready);
    expect(waits()).toMatchObject({ last: 400, calls: 1 });
  });

  it("tells the listener how long the turn took to begin", () => {
    const world = emptyWorld();
    let answer: PreparedTurn | null = null;
    const travel = withTurns(() => answer);
    const heard: number[][] = [];
    travel.onTurnWait = (ms, now) => heard.push([ms, now]);
    travel.request(world, NO_DRIVE);
    travel.takeReady(world, NO_DRIVE, 1000);
    answer = ready;
    travel.takeReady(world, NO_DRIVE, 1400);
    expect(heard).toEqual([[400, 1400]]);
  });

  it("starts the wait again after a pause", () => {
    resetPerf();
    const world = emptyWorld();
    let answer: PreparedTurn | null = null;
    const travel = withTurns(() => answer);
    travel.request(world, NO_DRIVE);
    travel.takeReady(world, NO_DRIVE, 0);
    travel.pause();
    expect(waits()).toBeUndefined();
    travel.request(world, NO_DRIVE);
    travel.takeReady(world, NO_DRIVE, 5000);
    answer = ready;
    travel.takeReady(world, NO_DRIVE, 5100);
    expect(waits()).toMatchObject({ last: 100, calls: 1 });
  });
});

describe("picked travel speed", () => {
  const LAST = CONFIG.travelSpeeds.length - 1;

  function travelling(index: number) {
    const travel = new Travel(250, TAIL);
    travel.setSpeedIndex(index);
    travel.update(true, true);
    travel.press(0, false, true);
    travel.release();
    return travel;
  }

  it("starts at the first speed", () => {
    expect(new Travel(250, TAIL).getSpeedIndex()).toBe(0);
  });

  it("plays the picked speed while waypoint travel runs", () => {
    const travel = travelling(2);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[2]);
  });

  it("plays the pick when no travel runs", () => {
    const travel = new Travel(250, TAIL);
    travel.setSpeedIndex(LAST);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[LAST]);
  });

  it("plays only listed speeds, picked", () => {
    for (let i = 0; i <= LAST; i++) expect(CONFIG.travelSpeeds).toContain(travelling(i).getSpeed());
  });

  it("keeps the pick over a pause and plays it again on the next start", () => {
    const travel = travelling(LAST);
    travel.pause();
    expect(travel.getSpeedIndex()).toBe(LAST);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[LAST]);
    travel.update(true, true);
    travel.press(5000, false, true);
    travel.release();
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[LAST]);
  });

  it("keeps the pick when travel stops on its own", () => {
    const travel = travelling(LAST);
    travel.update(false, true);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[LAST]);
  });

  function towedWorld() {
    const world = makeSafeWorld();
    const me = playerVehicle(world);
    world.vehicles.push({ ...me, id: "tower", pos: { x: me.pos.x + 3, y: me.pos.y } });
    addState(world, "tow", "tower", me.id, { kind: "tow", site: "bowl", fee: 0, waived: 0, hitched: true });
    return world;
  }

  function oddJobsWorld() {
    const world = makeSafeWorld();
    playerVehicle(world).job = { kind: "oddJobs", turnsLeft: 10, total: 10 };
    return world;
  }

  function beaconWorld() {
    const world = makeSafeWorld();
    world.player.beacon = true;
    return world;
  }

  function knockedOutWorld() {
    const world = makeSafeWorld();
    world.player.state = "knockedOut";
    return world;
  }

  const runs: [string, () => World][] = [
    ["an idle world", makeSafeWorld],
    ["an odd jobs shift", oddJobsWorld],
    ["a beacon wait", beaconWorld],
    ["a knocked-out run", knockedOutWorld],
    ["a towed run", towedWorld],
  ];

  describe.each(runs)("during %s", (_name, build) => {
    it.each(CONFIG.travelSpeeds.map((_, i) => i))("plays pick %i", (index) => {
      const travel = new Travel(250, TAIL);
      travel.setSpeedIndex(index);
      const world = build();
      expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[index]);
      let pace = 1;
      for (let i = 0; i < 80; i++) pace = travel.paceSpeed(world, 1000, 35, 4);
      expect(pace).toBe(CONFIG.travelSpeeds[index]);
    });
  });

  it("steps one speed at a time and stops at both ends", () => {
    const travel = new Travel(250, TAIL);
    travel.stepSpeed(-1);
    expect(travel.getSpeedIndex()).toBe(0);
    for (let i = 1; i <= LAST; i++) {
      travel.stepSpeed(1);
      expect(travel.getSpeedIndex()).toBe(i);
    }
    travel.stepSpeed(1);
    expect(travel.getSpeedIndex()).toBe(LAST);
    travel.stepSpeed(-1);
    expect(travel.getSpeedIndex()).toBe(LAST - 1);
  });

  it("plays a stepped speed from the next frame of a running automatic turn", () => {
    const travel = travelling(0);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[0]);
    travel.stepSpeed(1);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[1]);
    travel.stepSpeed(1);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[2]);
    travel.stepSpeed(-1);
    expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[1]);
  });

  describe("with a measured worker", () => {
    const withWorker = (workerMs: number, index = LAST) => {
      const travel = travelling(index);
      Object.assign(travel, { turns: { prepare: vi.fn(), take: () => null, isReady: () => true, keptSpeed: () => MOVE_MS / workerMs } });
      return travel;
    };
    const settle = (travel: Travel) => {
      const world = makeSafeWorld();
      let speed = 1;
      for (let i = 0; i < 40; i++) speed = travel.paceSpeed(world, 1000, 35, 4);
      return speed;
    };

    it("plays and shows 2 at the pick of 8 when the worker needs 400 ms a turn", () => {
      const travel = withWorker(400);
      expect(settle(travel)).toBe(2);
      expect(travel.getSpeed()).toBe(2);
    });

    it("plays and shows 8 at the pick of 8 when the worker needs 100 ms a turn", () => {
      const travel = withWorker(100);
      expect(settle(travel)).toBe(8);
      expect(travel.getSpeed()).toBe(8);
    });

    it("never plays above the pick", () => {
      const travel = withWorker(10, 1);
      expect(settle(travel)).toBe(CONFIG.travelSpeeds[1]);
      expect(travel.getSpeed()).toBe(CONFIG.travelSpeeds[1]);
    });

    it("plays 1 when the worker cannot keep up with any step", () => {
      const travel = withWorker(5000);
      expect(settle(travel)).toBe(1);
      expect(travel.getSpeed()).toBe(1);
    });

    it("eases down to a lower kept step without a jump", () => {
      const travel = withWorker(100);
      expect(settle(travel)).toBe(8);
      Object.assign(travel, { turns: { prepare: vi.fn(), take: () => null, isReady: () => true, keptSpeed: () => MOVE_MS / 400 } });
      const world = makeSafeWorld();
      const first = travel.paceSpeed(world, 1000, 35, 4);
      expect(first).toBeCloseTo(7.7);
      expect(travel.getSpeed()).toBe(2);
    });
  });

  describe("turn preparation timing", () => {
    it("keeps up with any step before a turn was measured", () => {
      expect(new TurnPreparation(TAIL).keptSpeed()).toBe(Infinity);
    });
  });

  describe("turn worker failures", () => {
    it("reports a failure nobody waits for with the worker's message and frames", () => {
      const jobs: SimJob[] = [];
      const turns = new TurnPreparation(TAIL, { submit: (job: SimJob) => void jobs.push(job) } as unknown as SimWorker);
      const drive = {} as DriveSnapshot;
      turns.prepare(makeSafeWorld(), drive);
      turns.prepare(makeSafeWorld(), drive);
      reported.length = 0;
      jobs[0].fail("Error: no route\nrun@worker.js:1:2");
      const [error] = reported as Error[];
      expect(error.message).toBe("no route");
      expect(error.stack).toContain("run@worker.js:1:2");
    });
  });

  it("throws on a speed that does not exist", () => {
    const travel = new Travel(250, TAIL);
    expect(() => travel.setSpeedIndex(CONFIG.travelSpeeds.length)).toThrow();
    expect(() => travel.setSpeedIndex(-1)).toThrow();
  });
});

describe("turns that run on their own", () => {
  it("a turn press stops them, and the next press restarts them", () => {
    const world = makeSafeWorld();
    world.player.state = "knockedOut";
    const travel = new Travel(250, TAIL);
    expect(travel.autoAllowed(world)).toBe(true);
    travel.pressTurn(false, world);
    travel.release();
    expect(travel.autoAllowed(world)).toBe(false);
    travel.pressTurn(false, world);
    expect(travel.autoAllowed(world)).toBe(true);
    travel.release();
    expect(travel.autoAllowed(world)).toBe(true);
  });

  it("a press with a drive-through order starts travel, and a press while playing stops it", () => {
    const world = setMoveOrder(makeSafeWorld(), { kind: "through", dest: { x: 40, y: 30 } });
    const travel = new Travel(250, TAIL);
    expect(travel.pressTurn(false, world).step).toBe(true);
    expect(travel.isAuto(world)).toBe(true);
    travel.release();
    expect(travel.pressTurn(true, world).step).toBe(false);
    expect(travel.isAuto(world)).toBe(false);
  });

  it("holding a press fast-forwards until release", () => {
    const world = setMoveOrder(makeSafeWorld(), { kind: "through", dest: { x: 40, y: 30 } });
    const travel = new Travel(250, TAIL);
    travel.pressTurn(false, world);
    expect(travel.isFast(performance.now() + 250)).toBe(true);
    travel.release();
    expect(travel.isFast(performance.now() + 250)).toBe(false);
  });

  it("stopAuto ends them for abandon", () => {
    const world = makeSafeWorld();
    world.player.state = "knockedOut";
    const travel = new Travel(250, TAIL);
    expect(travel.isAuto(world)).toBe(true);
    expect(travel.stopAuto(world)).toBe(true);
    expect(travel.isAuto(world)).toBe(false);
    expect(travel.stopAuto(world)).toBe(false);
  });

  it("keeps running a knocked-out player's turns while a drag pulls the truck into the drain", () => {
    const world = makeSafeWorld();
    world.player.state = "knockedOut";
    world.events = [{ t: "info", note: { id: "hazard" } }];
    const travel = new Travel(250, TAIL);

    travel.updateWorld(world, false);

    expect(travel.autoAllowed(world)).toBe(true);
  });

  it("a stop ends with the stranded spell", () => {
    const world = makeSafeWorld();
    world.player.state = "knockedOut";
    const travel = new Travel(250, TAIL);
    travel.pressTurn(false, world);
    travel.release();
    world.player.state = "active";
    expect(travel.autoAllowed(world)).toBe(false);
    world.player.state = "knockedOut";
    expect(travel.autoAllowed(world)).toBe(true);
  });
});

describe("waypoint travel with physics", () => {
  beforeAll(initPhysics);

  it("one Space press advances to the waypoint and stops scheduling on arrival", () => {
    const dest = { x: 38, y: 31 };
    let world = setMoveOrder(emptyWorld(), { kind: "stopAt", dest });
    let drive = buildDrive(world);
    const travel = new Travel(250, TAIL);
    travel.press(0, false, true);
    travel.release();
    let turns = 0;
    try {
      for (; turns < 8; turns++) {
        travel.update(canTravel(world), playerVehicle(world).order !== null);
        if (!travel.shouldAdvance(0)) break;
        let next: Drive | null = null;
        world = endTurn(
          world,
          physicsMove(drive, (result) => {
            next = result.next;
          }),
        );
        if (!next) throw new Error("Missing physics result");
        freeDrive(drive);
        drive = next;
      }
      expect(turns).toBeGreaterThan(1);
      expect(playerVehicle(world).order).toBeNull();
      expect(dist(playerVehicle(world).pos, dest)).toBeLessThan(
        RULES.arriveRadius + 0.3,
      );
      expect(playerVehicle(world).speed).toBeLessThan(0.05);
      expect(travel.shouldAdvance(0)).toBe(false);
    } finally {
      freeDrive(drive);
    }
  });
});

describe("drive-through overshoot", () => {
  function passing(to: { x: number; y: number }) {
    const world = setMoveOrder(makeSafeWorld(), { kind: "through", dest: { x: 40, y: 30 } });
    const next = structuredClone({ events: world.events, vehicles: world.vehicles });
    playerVehicle(world).pos = { x: 36, y: 30 };
    next.vehicles[0].pos = to;
    next.events.push({ t: "arrived", vehicle: next.vehicles[0].id });
    return { world, next };
  }

  it("stops travel before a turn that ends farther past the point than the truck is now", () => {
    const { world, next } = passing({ x: 45, y: 30 });
    expect(overshoots(world, next)).toBe(true);
  });

  it("plays a passing turn that ends nearer the point", () => {
    const { world, next } = passing({ x: 41, y: 30 });
    expect(overshoots(world, next)).toBe(false);
  });

  it("plays a turn that does not pass the point", () => {
    const { world, next } = passing({ x: 45, y: 30 });
    next.events = [];
    expect(overshoots(world, next)).toBe(false);
  });
});

describe("automatic travel safety", () => {
  it("permits safe travel", () => {
    expect(canTravel(makeSafeWorld())).toBe(true);
  });

  it("does not stop for a hostile in sight while no fight is on", () => {
    const world = makeSafeWorld();
    const enemy = structuredClone(playerVehicle(world));
    enemy.id = "enemy";
    enemy.faction = "scrapjaw";
    world.vehicles.push(enemy);
    expect(canTravel(world)).toBe(true);
  });

  it("finds the threats of a world once and finds them again for the next world", () => {
    const world = makeSafeWorld();
    const me = playerVehicle(world);
    const raider = addVehicle(world, "scrapjaw", "buggy", [], { x: me.pos.x + 5, y: me.pos.y });
    const calm = addVehicle(world, "scrapjaw", "buggy", [], { x: me.pos.x - 5, y: me.pos.y });
    for (const v of [raider, calm]) v.brain = npcBrain("raider", v.pos, []);
    declareFeud(world, raider, me.id);
    expect(threatsIn(world)).toEqual([raider]);
    expect(threatsIn(world)).toBe(threatsIn(world));
    expect(threatsIn({ ...world, vehicles: [me] })).toEqual([]);
  });

  it("stops while the player is in combat, seen hostile or not", () => {
    const world = makeSafeWorld();
    addState(world, "combat", "enemy", world.player.vehicleId, { kind: "none" });
    expect(canTravel(world)).toBe(false);
  });

  it("cancels automatic travel once when a hostile comes into sight, and Space starts it again", () => {
    const start = makeSafeWorld();
    const world = setMoveOrder(start, { kind: "stopAt", dest: { x: playerVehicle(start).pos.x + 20, y: playerVehicle(start).pos.y } });
    const travel = new Travel(250, TAIL);
    travel.press(0, false, true);
    travel.release();
    expect(travel.isAuto(world)).toBe(true);
    travel.updateWorld(world, true);
    expect(travel.isAuto(world)).toBe(false);
    travel.pressTurn(false, world);
    travel.release();
    travel.updateWorld(world, false);
    expect(travel.isAuto(world)).toBe(true);
  });

  it("cancels automatic travel on a stopping event, and one Space press starts it again", () => {
    const start = makeSafeWorld();
    const moving = setMoveOrder(start, { kind: "stopAt", dest: { x: playerVehicle(start).pos.x + 20, y: playerVehicle(start).pos.y } });
    const world = { ...moving, events: [{ t: "weather" as const, event: { id: "wx1", kind: "heatwave" as const, turnsLeft: 30 }, outcome: "started" as const }] };
    const travel = new Travel(250, TAIL);
    travel.press(0, false, true);
    travel.release();
    travel.updateWorld(world, false);
    expect(travel.isAuto(world)).toBe(false);
    travel.pressTurn(false, world);
    travel.release();
    expect(travel.isAuto(world)).toBe(true);
  });

  it("keeps fast automatic travel going when a new truck shows in far sight", () => {
    const start = makeSafeWorld();
    const world = setMoveOrder(start, { kind: "stopAt", dest: { x: playerVehicle(start).pos.x + 60, y: playerVehicle(start).pos.y } });
    const spotted = { ...world, turn: world.turn + 1, player: { ...world.player, contacts: [{ vehicleId: "stranger", center: { x: 0, y: 0 }, radius: 10, sources: ["far" as const], loudness: null }] } };
    const travel = new Travel(250, TAIL);
    travel.setSpeedIndex(CONFIG.travelSpeeds.length - 1);
    travel.press(0, false, true);
    travel.release();
    travel.updateWorld(world, false);
    travel.updateWorld(spotted, false);
    expect(travel.isAuto(spotted)).toBe(true);
  });

  it("ignores a bump that did no damage but stops for a crash into a truck", () => {
    const world = makeSafeWorld();
    const id = world.player.vehicleId;
    const other = { ...playerVehicle(world), id: "other" };
    world.vehicles.push(other);
    world.events = [{ t: "collision", a: id, b: "rock", impact: 3, hitsA: [], hitsB: [] }];
    expect(canTravel(world)).toBe(true);
    world.events = [{ t: "collision", a: id, b: "other", impact: 3, hitsA: [], hitsB: [] }];
    expect(canTravel(world)).toBe(false);
    world.events = [{ t: "collision", a: "other", b: id, impact: 3, hitsA: [], hitsB: [] }];
    expect(canTravel(world)).toBe(false);
  });

  it("stops automatic travel in the turn the truck enters the reactor's drain, and again at its core", () => {
    for (const id of ["hazard", "core"] as const) {
      const world = makeSafeWorld();
      world.events = [{ t: "info", note: { id } }];
      expect(canTravel(world)).toBe(false);
    }
  });

  it.each([
    { t: "info", note: { id: "engineHot" } },
    { t: "info", note: { id: "engineOverheat", hp: 2 } },
    { t: "info", note: { id: "overdriveCutOut" } },
    { t: "supply", what: "supplies", note: { id: "outOfSupplies", health: 3 } },
    { t: "supply", what: "fuel", note: { id: "noRoomFuel", fuel: 4 } },
  ] satisfies GameEvent[])("stops automatic travel on the player's %j", (event) => {
    const world = makeSafeWorld();
    world.events = [event];
    expect(canTravel(world)).toBe(false);
  });

  it("does not stop for what a player command leaves behind", () => {
    const world = makeSafeWorld();
    world.events = [{ t: "supply", what: "supplies", note: { id: "engineDoused", supplies: 1 } }];
    expect(canTravel(world)).toBe(true);
  });

  it("stops for a crash into the ground that damaged a part, not for a bump that did none", () => {
    const world = makeSafeWorld();
    const id = world.player.vehicleId;
    world.events = [{ t: "collision", a: id, b: "ground", impact: 3, hitsA: [{ part: "p", damage: 0 }], hitsB: [] }];
    expect(canTravel(world)).toBe(true);
    world.events = [{ t: "collision", a: id, b: "ground", impact: 3, hitsA: [{ part: "p", damage: 2 }], hitsB: [] }];
    expect(canTravel(world)).toBe(false);
  });

  it("does not stop for a breakable prop smashed this turn", () => {
    const world = makeSafeWorld();
    const id = world.player.vehicleId;
    const fence = { id: "fence", kind: "landmark", look: "fence", pos: { x: 0, y: 0 }, r: 1 } as unknown as World["obstacles"][number];
    world.broken = [{ obstacle: fence, turn: world.turn }];
    world.events = [{ t: "collision", a: id, b: "fence", impact: 4, hitsA: [{ part: "p", damage: 2 }], hitsB: [] }];
    expect(canTravel(world)).toBe(true);
  });

  it("stops for cargo spilled and a torn line on the player's truck", () => {
    const world = makeSafeWorld();
    const id = world.player.vehicleId;
    world.events = [{ t: "cargoSpilled", vehicle: id, part: "rack", pile: null, units: 2 }];
    expect(canTravel(world)).toBe(false);
    world.events = [{ t: "cargoSpilled", vehicle: "other", part: "rack", pile: null, units: 2 }];
    expect(canTravel(world)).toBe(true);
  });

  it("lets go of a held Space at the drain's edge, so the next turn needs a fresh press", () => {
    const world = makeSafeWorld();
    const travel = new Travel(250, TAIL);
    travel.press(0, false, true);
    expect(travel.isFast(1000)).toBe(true);
    world.events = [{ t: "info", note: { id: "hazard" } }];

    travel.updateWorld(world, false);

    expect(travel.isFast(2000)).toBe(false);
    expect(travel.shouldAdvance(2000)).toBe(false);
  });

  it("keeps direct driving manual", () => {
    const world = makeSafeWorld();
    playerVehicle(world).direct = true;
    expect(canTravel(world)).toBe(false);
  });

  it("travels on an empty tank at a crawl", () => {
    const world = makeSafeWorld();
    world.player.fuel = 0;
    expect(canTravel(world)).toBe(true);
  });

  it.each([
    "shot",
    "breakdown",
    "partDisabled",
    "knockout",
    "death",
  ])("stops after player %s", (kind) => {
    const world = makeSafeWorld();
    const id = world.player.vehicleId;
    const events: Record<string, GameEvent> = {
      shot: {
        t: "shot",
        shooter: "enemy",
        target: id,
        weapon: "gun",
        aim: "body",
        chance: 1,
        damageChance: 1,
        side: "front",
        rounds: [],
      },
      breakdown: { t: "breakdown", vehicle: id, part: "engine" },
      partDisabled: { t: "partDisabled", vehicle: id, part: "engine" },
      knockout: { t: "knockout", crash: false },
      death: { t: "death", cause: "injury" },
    };
    world.events = [events[kind]];
    expect(canTravel(world)).toBe(false);
  });
});

describe("rope frames", () => {
  it("frames a truck let off the rope at the end of the turn along its trail", () => {
    const before = makeSafeWorld();
    const me = playerVehicle(before);
    const tower = { ...me, id: "tower", pos: { x: me.pos.x + 3, y: me.pos.y } };
    before.vehicles.push(tower);
    addState(before, "tow", tower.id, me.id, { kind: "tow", site: "bowl", fee: 0, waived: 0, hitched: true });
    const after = structuredClone(before);
    after.states = [];
    playerVehicle(after).trail = [{ ...me.pos, heading: 0 }, { x: me.pos.x + 1, y: me.pos.y, heading: 0 }];
    const frames: Parameters<typeof addRopeFrames>[2] = {};

    addRopeFrames(before, after, frames, {});

    expect(frames[me.id]?.length).toBeGreaterThan(0);
    expect(frames[tower.id]).toBeUndefined();
  });
});

describe("rope frames carry wheel spin", () => {
  it("continues a towed truck's wheels from the last shown frame", () => {
    const before = makeSafeWorld();
    const me = playerVehicle(before);
    const tower = { ...me, id: "tower", pos: { x: me.pos.x + 3, y: me.pos.y } };
    before.vehicles.push(tower);
    addState(before, "tow", tower.id, me.id, { kind: "tow", site: "bowl", fee: 0, waived: 0, hitched: true });
    const after = structuredClone(before);
    playerVehicle(after).trail = [{ ...me.pos, heading: 0 }, { x: me.pos.x + 1, y: me.pos.y, heading: 0 }];
    const shown = restFrame(before, me);
    shown.wheels = shown.wheels.map((wheel) => ({ ...wheel, spin: 5 }));
    const frames: Parameters<typeof addRopeFrames>[2] = {};

    addRopeFrames(before, after, frames, { [me.id]: shown });

    for (const wheel of frames[me.id][0].wheels) expect(wheel.spin).toBeGreaterThan(5);
    expect(Math.abs(frames[me.id][0].wheels[2].spin - 5)).toBeLessThan(0.2);
  });
});

describe("rope frames for a truck that jumped", () => {
  it("stands a truck let off the rope with no trail at its new pose", () => {
    const before = makeSafeWorld();
    const me = playerVehicle(before);
    const tower = { ...me, id: "tower", pos: { x: me.pos.x + 3, y: me.pos.y } };
    before.vehicles.push(tower);
    addState(before, "tow", tower.id, me.id, { kind: "tow", site: "bowl", fee: 0, waived: 0, hitched: true });
    const after = structuredClone(before);
    after.states = [];
    playerVehicle(after).trail = [];
    const frames: Parameters<typeof addRopeFrames>[2] = {};

    addRopeFrames(before, after, frames, {});

    expect(frames[me.id]).toHaveLength(TURN_STEPS);
    expect(frames[me.id]?.[0].pos.x).toBeCloseTo(me.pos.x * PHYSICS.metersPerTile, 5);
  });
});

describe("turns on a tow rope", () => {
  function towedWorld() {
    const world = makeSafeWorld();
    const me = playerVehicle(world);
    world.vehicles.push({ ...me, id: "tower", pos: { x: me.pos.x + 3, y: me.pos.y } });
    addState(world, "tow", "tower", me.id, { kind: "tow", site: "bowl", fee: 0, waived: 0, hitched: true });
    return world;
  }

  function travelWithPrepared() {
    const prepare = vi.fn();
    const travel = new Travel(250, TAIL);
    const computing = { now: false };
    Object.assign(travel, { turns: { prepare, take: () => null, computing: () => computing.now } });
    return { travel, prepare, computing };
  }

  const playback = { result: { next: {} } } as unknown as Parameters<Travel["prepareNext"]>[1];

  function fightWorld(): World {
    const world = makeSafeWorld();
    addState(world, "combat", "enemy", world.player.vehicleId, { kind: "none" });
    return world;
  }

  it("prepare the fight turn once the player's plan has settled", () => {
    const { travel, prepare } = travelWithPrepared();
    const world = fightWorld();
    travel.prepareNext(world, null, 1000, NO_DRIVE);
    travel.prepareNext(world, null, 1000 + CONFIG.fightPlanSettleMs - 1, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
    travel.prepareNext(world, null, 1000 + CONFIG.fightPlanSettleMs, NO_DRIVE);
    expect(prepare).toHaveBeenCalledWith(world, NO_DRIVE);
  });

  it("wait again when the player changes the fight plan", () => {
    const { travel, prepare } = travelWithPrepared();
    const world = fightWorld();
    const changed = { ...world };
    travel.prepareNext(world, null, 1000, NO_DRIVE);
    travel.prepareNext(changed, null, 1000 + CONFIG.fightPlanSettleMs, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
    travel.prepareNext(changed, null, 1000 + 2 * CONFIG.fightPlanSettleMs, NO_DRIVE);
    expect(prepare).toHaveBeenCalledWith(changed, NO_DRIVE);
  });

  it("leave the worker to finish before it prepares another fight turn", () => {
    const { travel, prepare, computing } = travelWithPrepared();
    const world = fightWorld();
    computing.now = true;
    travel.prepareNext(world, null, 1000, NO_DRIVE);
    travel.prepareNext(world, null, 1000 + CONFIG.fightPlanSettleMs, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
    computing.now = false;
    travel.prepareNext(world, null, 1001 + CONFIG.fightPlanSettleMs, NO_DRIVE);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("prepare no fight turn while the player drives by hand", () => {
    const { travel, prepare } = travelWithPrepared();
    const world = fightWorld();
    playerVehicle(world).direct = true;
    travel.prepareNext(world, null, 1000, NO_DRIVE);
    travel.prepareNext(world, null, 1000 + CONFIG.fightPlanSettleMs, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("prepare the next turn during playback with no key held", () => {
    const { travel, prepare } = travelWithPrepared();
    travel.prepareNext(towedWorld(), playback, 0, NO_DRIVE);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("wait for the player once Space stops them", () => {
    const { travel, prepare } = travelWithPrepared();
    const world = towedWorld();
    travel.stopAuto(world);
    travel.prepareNext(world, playback, 0, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("prepare the turn a Space press would start while the player waits with a route", () => {
    const { travel, prepare } = travelWithPrepared();
    const start = makeSafeWorld();
    const world = setMoveOrder(start, { kind: "through", dest: { x: playerVehicle(start).pos.x + 60, y: playerVehicle(start).pos.y } });
    const drive = {} as DriveSnapshot;
    travel.setSpeedIndex(CONFIG.travelSpeeds.length - 1);
    travel.prepareNext(world, null, 0, drive);
    expect(prepare).toHaveBeenCalledWith(world, drive);
    prepare.mockClear();
    travel.request(world, drive);
    prepare.mockClear();
    travel.prepareNext(world, null, 0, drive);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("prepare nothing ahead with no route and no fight", () => {
    const { travel, prepare } = travelWithPrepared();
    travel.prepareNext(makeSafeWorld(), null, 0, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("asks for the turn when Space starts travel at a high pick", () => {
    const { travel, prepare } = travelWithPrepared();
    const start = makeSafeWorld();
    const world = setMoveOrder(start, { kind: "through", dest: { x: playerVehicle(start).pos.x + 60, y: playerVehicle(start).pos.y } });
    const drive = {} as DriveSnapshot;
    travel.setSpeedIndex(CONFIG.travelSpeeds.length - 1);
    expect(travel.pressTurn(false, world).step).toBe(true);
    travel.request(world, drive);
    expect(prepare).toHaveBeenCalledWith(world, drive);
  });

  it("do not prepare ahead for a truck that is not towed", () => {
    const { travel, prepare } = travelWithPrepared();
    travel.prepareNext(makeSafeWorld(), playback, 0, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe("every turn that runs on its own", () => {
  const ready = { world: {}, result: { frames: {}, next: {} } } as never;

  function stranded(kind: "knockedOut" | "towed" | "beacon") {
    const world = makeSafeWorld();
    const me = playerVehicle(world);
    if (kind === "knockedOut") world.player.state = "knockedOut";
    if (kind === "beacon") world.player.beacon = true;
    if (kind === "towed") {
      world.vehicles.push({ ...me, id: "tower", pos: { x: me.pos.x + 3, y: me.pos.y } });
      addState(world, "tow", "tower", me.id, { kind: "tow", site: "bowl", fee: 0, waived: 0, hitched: true });
    }
    return world;
  }

  function travelWithTurns(take: () => unknown = () => null) {
    const prepare = vi.fn();
    const travel = new Travel(250, TAIL);
    const turns = { prepare, take, isReady: () => true, keptSpeed: () => Infinity };
    Object.assign(travel, { turns });
    return { travel, prepare, turns };
  }

  const playback = { result: { next: {} } } as unknown as Parameters<Travel["prepareNext"]>[1];
  const drive = {} as DriveSnapshot;
  const kinds = ["knockedOut", "towed", "beacon"] as const;

  it.each(kinds)("prepares the next turn during playback while %s", (kind) => {
    const { travel, prepare } = travelWithTurns();
    travel.prepareNext(stranded(kind), playback, 0, NO_DRIVE);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it.each(kinds)("begins the prepared turn with no key held while %s", (kind) => {
    const { travel } = travelWithTurns(() => ready);
    expect(travel.takeReady(stranded(kind), drive, 0)).toBe(ready);
  });

  it.each(kinds)("waits once stopped while %s", (kind) => {
    const { travel, prepare } = travelWithTurns(() => ready);
    const world = stranded(kind);
    travel.stopAuto(world);
    travel.prepareNext(world, playback, 0, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
    expect(travel.takeReady(world, drive, 0)).toBeNull();
  });

  it("begins nothing while held back by a panel", () => {
    const { travel } = travelWithTurns(() => ready);
    expect(travel.takeReady(stranded("knockedOut"), drive, 0, true)).toBeNull();
    expect(travel.takeReady(stranded("knockedOut"), drive, 0, false)).toBe(ready);
  });

  it("carries the overshoot of a finished turn into the next one", () => {
    const { travel } = travelWithTurns(() => ready);
    const world = stranded("knockedOut");
    travel.finishClock(40, 30);
    expect(travel.takeReady(world, drive, 1040)).toBe(ready);
    expect(travel.getRemainder(true)).toBe(10);
  });

  describe("with Space", () => {
    beforeAll(initPhysics);
    const at = (t: number) => vi.spyOn(performance, "now").mockReturnValue(t);

    it("makes a tap on a running run halt it, with no turn begun while undecided", () => {
      const { travel } = travelWithTurns(() => ready);
      const world = stranded("knockedOut");
      at(1000);
      travel.pressTurn(true, world);
      expect(travel.takeReady(world, drive, 1100)).toBeNull();
      travel.release(1100);
      expect(travel.autoAllowed(world)).toBe(false);
      expect(travel.takeReady(world, drive, 1200)).toBeNull();
    });

    it("makes a tap on a halted run resume it", () => {
      const { travel } = travelWithTurns(() => ready);
      const world = stranded("towed");
      travel.stopAuto(world);
      at(1000);
      travel.pressTurn(true, world);
      expect(travel.autoAllowed(world)).toBe(true);
      travel.release(1100);
      expect(travel.autoAllowed(world)).toBe(true);
      expect(travel.takeReady(world, drive, 1200)).toBe(ready);
    });

    it("makes a hold on a running run fast-forward it without halting", () => {
      const { travel } = travelWithTurns(() => ready);
      const world = stranded("beacon");
      at(1000);
      travel.pressTurn(true, world);
      expect(travel.isFast(1250)).toBe(true);
      expect(travel.paceSpeed(world, 1250, 350, 4)).toBe(4);
      expect(travel.takeReady(world, drive, 1250)).toBe(ready);
      travel.release(1500);
      expect(travel.autoAllowed(world)).toBe(true);
      expect(travel.paceSpeed(world, 1500, 350, 4)).toBe(1);
    });

    describe("pace", () => {
      const held = () => {
        const made = travelWithTurns(() => ready);
        const world = stranded("towed");
        at(1000);
        made.travel.pressTurn(true, world);
        at(1300);
        return { ...made, world };
      };

      it("stays at normal speed while the next turn is not prepared", () => {
        const { travel, turns, world } = held();
        turns.isReady = () => false;
        for (let i = 0; i < 20; i++) expect(travel.paceSpeed(world, 1300, 16, 4)).toBe(1);
      });

      it("eases up to the fast speed once the next turn is prepared", () => {
        const { travel, world } = held();
        const first = travel.paceSpeed(world, 1300, 35, 4);
        expect(first).toBeCloseTo(1.3);
        let speed = first;
        for (let i = 0; i < 10; i++) speed = travel.paceSpeed(world, 1300, 35, 4);
        expect(speed).toBeCloseTo(4);
      });

      it("eases down without a jump when the next turn is late", () => {
        const { travel, turns, world } = held();
        for (let i = 0; i < 20; i++) travel.paceSpeed(world, 1300, 35, 4);
        turns.isReady = () => false;
        expect(travel.paceSpeed(world, 1300, 35, 4)).toBeCloseTo(3.7);
        for (let i = 0; i < 20; i++) travel.paceSpeed(world, 1300, 35, 4);
        expect(travel.paceSpeed(world, 1300, 35, 4)).toBe(1);
      });

      it("goes fast when no turn follows", () => {
        const { travel, turns } = held();
        turns.isReady = () => false;
        const single = stranded("towed");
        vi.spyOn(travel, "continues").mockReturnValue(false);
        for (let i = 0; i < 20; i++) travel.paceSpeed(single, 1300, 35, 4);
        expect(travel.paceSpeed(single, 1300, 35, 4)).toBe(4);
      });

      it("eases back to normal speed after release", () => {
        const { travel, world } = held();
        for (let i = 0; i < 20; i++) travel.paceSpeed(world, 1300, 35, 4);
        travel.release(1400);
        at(1400);
        expect(travel.paceSpeed(world, 1400, 35, 4)).toBeCloseTo(3.7);
      });

      it("rejects a negative frame time", () => {
        const { travel, world } = held();
        expect(() => travel.paceSpeed(world, 1300, -1, 4)).toThrow();
      });
    });

    it("makes a hold on a halted run resume and fast-forward it", () => {
      const { travel } = travelWithTurns(() => ready);
      const world = stranded("knockedOut");
      travel.stopAuto(world);
      at(1000);
      travel.pressTurn(true, world);
      expect(travel.autoAllowed(world)).toBe(true);
      expect(travel.isFast(1300)).toBe(true);
      travel.release(1600);
      expect(travel.autoAllowed(world)).toBe(true);
      expect(travel.isFast(1600)).toBe(false);
    });

    it.each(["wake", "call", "dead"])("lets a held press end with the run on %s", (end) => {
      const { travel, prepare } = travelWithTurns(() => ready);
      const world = stranded("knockedOut");
      at(1000);
      travel.pressTurn(true, world);
      if (end === "wake") world.player.state = "active";
      if (end === "call") world.player.call = { kind: "radio" } as never;
      if (end === "dead") world.player.state = "dead";
      travel.updateWorld(world, false);
      expect(travel.isFast(2000)).toBe(false);
      expect(travel.shouldAdvance(2000)).toBe(false);
      expect(travel.takeReady(world, drive, 2000)).toBeNull();
      travel.prepareNext(world, playback, 2000, NO_DRIVE);
      expect(prepare).not.toHaveBeenCalled();
    });

    it("keeps a held press through turns while still knocked out, but drops it at the knockout", () => {
      const out = stranded("knockedOut");
      const prepared = (world: unknown) => {
        const live = buildDrive(out);
        const next = captureDrive(live);
        freeDrive(live);
        return { world, result: { frames: {}, next } } as never;
      };
      const awake = makeSafeWorld();
      const keep = travelWithTurns().travel;
      at(1000);
      keep.pressTurn(true, out);
      keep.beginPlayback(out, prepared(out), 0, {});
      expect(keep.isFast(1300)).toBe(true);
      const drop = travelWithTurns().travel;
      drop.pressTurn(true, out);
      drop.beginPlayback(awake, prepared(out), 0, {});
      expect(drop.isFast(1300)).toBe(false);
    });
  });
});

describe("a scene or call on view", () => {
  const ready = { world: {}, result: { frames: {}, next: {} } } as never;
  const playback = { result: { next: {} } } as unknown as Parameters<Travel["prepareNext"]>[1];
  const drive = {} as DriveSnapshot;

  function travelWithTurns() {
    const prepare = vi.fn();
    const travel = new Travel(250, TAIL);
    Object.assign(travel, { turns: { prepare, take: () => ready, isReady: () => true } });
    return { travel, prepare };
  }

  function heldSpace(travel: Travel) {
    travel.press(0, false, false);
    return 300;
  }

  function autoTravel(travel: Travel) {
    travel.update(true, true);
    travel.press(0, false, true);
    travel.release();
    return 1000;
  }

  function withScene(): World {
    return startQuest(makeSafeWorld(), QUESTS, "wagon_seven", "start");
  }

  function withCall(): World {
    const world = makeSafeWorld();
    world.player.call = { kind: "radio" } as never;
    return world;
  }

  const presses = { "held Space": heldSpace, "waypoint travel": autoTravel };
  const screens = { "a live scene": withScene, "an open call": withCall };

  describe.each(Object.entries(presses))("with %s", (_name, press) => {
    it.each(Object.entries(screens))("gives no turn under %s", (_screen, open) => {
      const { travel, prepare } = travelWithTurns();
      const world = open();
      const now = press(travel);
      expect(travel.continues(world, now)).toBe(false);
      travel.prepareNext(world, playback, now, NO_DRIVE);
      expect(prepare).not.toHaveBeenCalled();
      expect(travel.takeReady(world, drive, now, false)).toBeNull();
      expect(travel.timeWanted(world, now)).toBe(false);
    });

    it("still chains turns once the scene is gone", () => {
      const { travel, prepare } = travelWithTurns();
      const world = withScene();
      world.player.quests.live = null;
      const now = press(travel);
      expect(travel.continues(world, now)).toBe(true);
      travel.prepareNext(world, playback, now, NO_DRIVE);
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(travel.takeReady(world, drive, now, false)).toBe(ready);
      expect(travel.timeWanted(world, now)).toBe(true);
    });
  });

  it("holds a knocked-out run under a scene until the scene closes", () => {
    const { travel } = travelWithTurns();
    const world = withScene();
    world.player.state = "knockedOut";
    expect(travel.takeReady(world, drive, 0)).toBeNull();
    world.player.quests.live = null;
    expect(travel.takeReady(world, drive, 0)).toBe(ready);
  });
});

describe("nextSightSample", () => {
  it("shows the latest sight sample the playback reached and explores every sample it passed", () => {
    const live = { visible: new Set<number>(), explored: new Uint8Array(10), sight: { steps: [0, 3, 6], tiles: [[1], [2, 3], [4]], props: [[], [], []] }, shown: -1 };
    expect(nextSightSample(live, 0.5)).toBe(0);
    expect(nextSightSample(live, 2)).toBeNull();
    expect(nextSightSample(live, 7)).toBe(2);
    expect([...live.visible]).toEqual([4]);
    expect([...live.explored]).toEqual([0, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
  });
});

describe("the slowdown after a stopped turn", () => {
  const STEP = 1000 / PHYSICS.stepsPerSecond;
  const at = (x: number): VehicleFrame => ({ pos: { x, y: 0, z: 0 }, rot: headingQuat(0), acc: { x: 0, y: 0, z: 0 }, wheels: restWheels("scout").front.map((w) => ({ ...w, spin: x })) });
  const pose = { pos: { x: TAIL / PHYSICS.metersPerTile, y: 0 }, heading: 0, speed: 1 };
  const tail: Tail = { frames: { a: Array.from({ length: TAIL }, (_, i) => at(i + 1)) }, next: { snapshot: new Uint8Array() } as DriveSnapshot, poses: { a: pose } };
  const truck = { id: "a", chassisId: "scout", pos: { ...pose.pos }, heading: 0 } as Vehicle;
  const shownX = (creep: Creep, v = truck) => creep.frameOf(v)!.pos.x;
  const creepOf = (overshootMs = 0) => new Creep(tail, { a: at(0) }, overshootMs);

  it("starts at the pose the turn ended on, or one overshoot later", () => {
    expect(shownX(creepOf())).toBe(0);
    expect(shownX(creepOf(STEP))).toBeCloseTo(1);
    expect(() => creepOf(-1)).toThrow();
  });

  it("moves along the tail by exactly the world time it is given, and stops at its end", () => {
    const creep = creepOf();
    const xs = Array.from({ length: TAIL + 3 }, () => (creep.tick(STEP / 2), shownX(creep)));
    xs.forEach((x, i) => expect(x).toBeCloseTo(Math.min(TAIL, (i + 1) / 2)));
    expect(creep.isMoving()).toBe(true);
    for (let i = 0; i < TAIL; i++) creep.tick(STEP / 2);
    expect(shownX(creep)).toBe(TAIL);
    expect(creep.isMoving()).toBe(false);
  });

  it("adds no time while the world clock stands, and shows the very same frame", () => {
    const creep = creepOf();
    creep.tick(16);
    const held = creep.frameOf(truck);
    for (let i = 0; i < 10; i++) creep.tick(0);
    expect(creep.frameOf(truck)).toBe(held);
    expect(() => creep.tick(-1)).toThrow();
  });

  it("hands the next turn the end pose and the world time past it, once", () => {
    const creep = creepOf();
    expect(creep.joinOf({ vehicles: [truck] } as World, { a: at(0) })).toEqual({ starts: { a: at(0) }, elapsed: 0 });
    creep.tick(TAIL * STEP + 5);
    const join = creep.joinOf({ vehicles: [truck] } as World, { a: at(TAIL - 1) });
    expect(join.starts.a).toEqual(at(TAIL));
    expect(join.elapsed).toBeCloseTo(5);
  });

  it("stops showing a truck that a rule moved off its tail end", () => {
    expect(creepOf().frameOf({ ...truck, pos: { x: 0, y: 0 } })).toBeUndefined();
    expect(creepOf().frameOf({ ...truck, id: "b" })).toBeUndefined();
  });

  it("stops showing a truck whose body changed in place", () => {
    expect(creepOf().frameOf({ ...truck, chassisId: "sorokonoga" })).toBeUndefined();
  });

  it("starts a turn on its own first frame for a truck swapped to another body, in both directions", () => {
    for (const [from, to] of [["scout", "sorokonoga"], ["sorokonoga", "scout"]]) {
      const world = makeSafeWorld();
      const me = playerVehicle(world);
      const rebody = (chassisId: string) => Object.assign(me, { chassisId, bend: chassisId === "sorokonoga" ? 0 : undefined });
      rebody(from);
      const old = restFrame(world, me);
      rebody(to);
      const frames = restFrames(world, me);
      const travel = new Travel(250, TAIL);
      const { playback } = travel.beginPlayback(world, { world, result: { frames: { [me.id]: frames }, next: {} } } as never, 0, { [me.id]: old });
      expect(playback.starts[me.id]).toBeUndefined();
      expect(travel.playedFrame(me, playback, -0.5)).toEqual(frames[0]);
    }
  });

  it("keeps a shown frame that fits the truck's body as the start of the next turn", () => {
    const world = makeSafeWorld();
    const me = playerVehicle(world);
    const shown = restFrame(world, me);
    const travel = new Travel(250, TAIL);
    const { playback } = travel.beginPlayback(world, { world, result: { frames: { [me.id]: restFrames(world, me) }, next: {} } } as never, 0, { [me.id]: shown });
    expect(playback.starts[me.id]).toBe(shown);
  });

  it("commits the tail end into the world and the drive", () => {
    const world = makeSafeWorld();
    const id = playerVehicle(world).id;
    const playerTail = { ...tail, poses: { [id]: pose } };
    const committed = new Creep(playerTail, {}, 0).commit(world, null);
    expect(playerVehicle(committed.world).pos).toEqual(pose.pos);
    expect(committed.drive).toBe(tail.next);
  });

  function playerStop() {
    const world = makeSafeWorld();
    const me = playerVehicle(world);
    const playerTail: Tail = { ...tail, frames: { [me.id]: tail.frames.a }, poses: { [me.id]: { ...pose, pos: { x: me.pos.x + 1, y: me.pos.y } } } };
    return { world, me, playback: { tail: playerTail } as Playback };
  }

  it("commits the tail when the turn stops, and not when travel goes on or the turn has no tail", () => {
    const { world, me, playback } = playerStop();
    const travel = new Travel(250, TAIL);
    const stopped = travel.stopAt(playback, world, {}, 0, 0)!;
    expect(playerVehicle(stopped.world).pos).toEqual({ x: me.pos.x + 1, y: me.pos.y });
    expect(stopped.drive).toBe(tail.next);
    expect(travel.isCreeping()).toBe(true);
    expect(travel.stopAt({ tail: null } as Playback, world, {}, 0, 0)).toBeNull();
    expect(travel.isCreeping()).toBe(false);
    travel.press(0, false, true);
    expect(travel.stopAt(playback, world, {}, 0, 0)).toBeNull();
  });

  it("wants world time only while travel advances, the next turn is ready and no radio call is open", () => {
    const { world } = playerStop();
    let isReady = false;
    const travel = new Travel(250, TAIL);
    Object.assign(travel, { turns: { prepare: vi.fn(), isReady: () => isReady } });
    expect(travel.timeWanted(world, 0)).toBe(false);
    travel.request(world, {} as DriveSnapshot);
    expect(travel.timeWanted(world, 0)).toBe(false);
    isReady = true;
    expect(travel.timeWanted(world, 0)).toBe(true);
    expect(travel.timeWanted({ ...world, player: { ...world.player, call: { kind: "radio" } as never } }, 0)).toBe(false);
  });

  it("prepares the next turn during the slowdown and starts it at the tail end", () => {
    const { world, playback } = playerStop();
    const prepare = vi.fn();
    const travel = new Travel(250, TAIL);
    const stopped = travel.stopAt(playback, world, {}, 0, 0)!.world;
    const ready = { world: stopped, result: { frames: {}, next: {} }, tail: null } as unknown as PreparedTurn;
    Object.assign(travel, { turns: { prepare, take: () => ready, isReady: () => true } });
    travel.request(stopped, {} as DriveSnapshot);
    travel.tickCreep(16);
    expect(travel.takeReady(stopped, {} as DriveSnapshot, 0)).toBeNull();
    expect(prepare).toHaveBeenCalled();
    travel.tickCreep(TAIL * STEP);
    expect(travel.takeReady(stopped, {} as DriveSnapshot, 0)).toBe(ready);
    const { playback: next } = travel.beginPlayback(stopped, ready, 0, {});
    const id = playerVehicle(stopped).id;
    expect(next.starts[id]).toEqual(at(TAIL));
    expect(next.elapsed).toBeCloseTo(16);
    expect(travel.isCreeping()).toBe(false);
  });

  it("prepares a turn asked for during a hold after movement from the tail end, not the turn end", () => {
    const { world, playback } = playerStop();
    const prepare = vi.fn();
    const travel = new Travel(250, TAIL);
    Object.assign(travel, { turns: { prepare } });
    const stopped = travel.stopAt({ ...playback, result: { next: {} } } as Playback, world, {}, 0, 0)!.world;
    travel.press(0, false, true);
    travel.prepareNext(stopped, { ...playback, result: { next: {} } } as Playback, 0, NO_DRIVE);
    expect(prepare).toHaveBeenCalledWith(stopped, tail.next);
  });

  describe("a stop after the movement ended", () => {
    function openStop() {
      const { world, me, playback } = playerStop();
      const travel = new Travel(250, TAIL);
      travel.press(0, false, true);
      expect(travel.stopAt(playback, world, {}, 0, 0)).toBeNull();
      return { world, me, playback, travel };
    }
    const endPose = (me: Vehicle) => ({ x: me.pos.x + 1, y: me.pos.y });

    it("commits the tail end when a pause comes after the movement end", () => {
      const { world, me, travel } = openStop();
      expect(travel.settleStop(world, {}, 0)).toBeNull();
      travel.pause();
      const stopped = travel.settleStop(world, {}, 0)!;
      expect(playerVehicle(stopped.world).pos).toEqual(endPose(me));
      expect(stopped.drive).toBe(tail.next);
      expect(stopped.leftMs).toBeCloseTo(TAIL * STEP);
      expect(travel.isCreeping()).toBe(true);
      expect(travel.settleStop(world, {}, 0)).toBeNull();
    });

    it("commits nothing once the next turn began", () => {
      const { world, travel } = openStop();
      const ready = { world, result: { frames: {}, next: {} }, tail: null } as unknown as PreparedTurn;
      travel.beginPlayback(world, ready, 0, {});
      travel.pause();
      expect(travel.settleStop(world, {}, 0)).toBeNull();
    });

    it("commits nothing when the turn's tail was dropped", () => {
      const { world, playback } = playerStop();
      const travel = new Travel(250, TAIL);
      travel.press(0, false, true);
      travel.stopAt({ ...playback, tail: null } as Playback, world, {}, 0, 0);
      travel.pause();
      expect(travel.settleStop(world, {}, 0)).toBeNull();
    });

    it("leaves a truck that a rule moved in the wait where it was put", () => {
      const { world, me } = openStop();
      const other = { ...me, id: "other" };
      const both = { ...world, vehicles: [me, other] };
      const tailOfBoth: Tail = { ...tail, poses: { [me.id]: { ...pose, pos: endPose(me) }, other: { ...pose, pos: endPose(other) } } };
      const open = new Travel(250, TAIL);
      open.press(0, false, true);
      open.stopAt({ tail: tailOfBoth } as Playback, both, {}, 0, 0);
      open.pause();
      const moved = { ...me, pos: { x: me.pos.x - 5, y: me.pos.y } };
      const stopped = open.settleStop({ ...world, vehicles: [moved, other] }, {}, 0)!.world;
      expect(stopped.vehicles.find((v) => v.id === me.id)!.pos).toEqual(moved.pos);
      expect(stopped.vehicles.find((v) => v.id === "other")!.pos).toEqual(endPose(other));
    });

    it("wants world time while the stop is open, and not after it is committed", () => {
      const { world, travel } = openStop();
      Object.assign(travel, { turns: { prepare: vi.fn(), isReady: () => false } });
      travel.pause();
      expect(travel.timeWanted(world, 0)).toBe(true);
      travel.settleStop(world, {}, 0);
      expect(travel.timeWanted(world, 0)).toBe(false);
    });
  });
});

describe("a world that waits on the player", () => {
  beforeAll(initPhysics);
  const ready = { world: {}, result: { frames: {}, next: {} } } as never;
  const playback = { result: { next: {} } } as unknown as Parameters<Travel["prepareNext"]>[1];
  const drive = {} as DriveSnapshot;
  const at = (t: number) => vi.spyOn(performance, "now").mockReturnValue(t);
  const scenes = [
    GAME_OPENED_QUESTS.introWake,
    GAME_OPENED_QUESTS.firstFall,
    GAME_OPENED_QUESTS.wagonSeven,
    GAME_OPENED_QUESTS.roadStretch1,
  ];

  function underScene(quest: string): World {
    return startQuest(makeSafeWorld(), QUESTS, quest, "start");
  }

  function underCall(): World {
    const world = makeSafeWorld();
    world.player.call = { kind: "radio" } as never;
    return world;
  }

  function travelWithTurns() {
    const prepare = vi.fn();
    const travel = new Travel(250, TAIL);
    Object.assign(travel, { turns: { prepare, take: () => ready, isReady: () => true } });
    return { travel, prepare };
  }

  function preparedFrom(world: World): PreparedTurn {
    const live = buildDrive(world);
    const next = captureDrive(live);
    freeDrive(live);
    return { world, result: { frames: {}, next } } as never;
  }

  const waiting: [string, () => World][] = [...scenes.map((quest): [string, () => World] => [`the scene ${quest}`, () => underScene(quest)]), ["a radio call", underCall]];

  it.each(waiting)("takes, chains and prepares no turn in auto travel under %s", (_, make) => {
    const world = make();
    const { travel, prepare } = travelWithTurns();
    travel.press(0, false, true);
    travel.release();
    expect(travel.continues(world, 1000)).toBe(false);
    expect(travel.timeWanted(world, 1000)).toBe(false);
    travel.prepareNext(world, playback, 1000, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
    expect(travel.takeReady(world, drive, 1000)).toBeNull();
    expect(travel.shouldAdvance(1000)).toBe(false);
  });

  it.each(waiting)("takes, chains and prepares no turn with Space held under %s", (_, make) => {
    const world = make();
    const { travel, prepare } = travelWithTurns();
    at(1000);
    travel.press(1000, false, true);
    expect(travel.isFast(1500)).toBe(true);
    expect(travel.continues(world, 1500)).toBe(false);
    travel.prepareNext(world, playback, 1500, NO_DRIVE);
    expect(prepare).not.toHaveBeenCalled();
    expect(travel.takeReady(world, drive, 1500)).toBeNull();
    expect(travel.isFast(1600)).toBe(false);
  });

  it("takes the next turn again in auto travel once the scene is left", () => {
    const world = leaveQuest(underScene(GAME_OPENED_QUESTS.roadStretch1));
    const { travel } = travelWithTurns();
    travel.press(0, false, true);
    travel.release();
    expect(travel.takeReady(world, drive, 1000)).toBe(ready);
  });

  it.each(waiting)("refuses to begin a turn from a world under %s", (_, make) => {
    const world = make();
    const { travel } = travelWithTurns();
    expect(() => travel.beginPlayback(world, preparedFrom(world), 0, {})).toThrow(/waits on the player/);
  });

  it("begins the same turn once the scene is left", () => {
    const world = leaveQuest(underScene(GAME_OPENED_QUESTS.roadStretch1));
    const { travel } = travelWithTurns();
    expect(() => travel.beginPlayback(world, preparedFrom(world), 0, {})).not.toThrow();
  });
});

describe("the world a save writes", () => {
  it("is the turn's start while a turn plays and the world outside one", () => {
    const before = emptyWorld();
    const after = { ...before, turn: before.turn + 1 };
    expect(committedWorld(after, { before } as Playback)).toBe(before);
    expect(committedWorld(after, null)).toBe(after);
  });
});

describe("a tap while a turn plays", () => {
  const ROUTE = { kind: "through", dest: { x: 40, y: 30 } } as const;
  const prepared = { world: { events: [], vehicles: [] } } as unknown as PreparedTurn;
  const withTurns = () => {
    const travel = new Travel(250, TAIL);
    Object.assign(travel, { turns: { prepare: vi.fn(), take: () => prepared, isReady: () => true, keptSpeed: () => Infinity } });
    return travel;
  };
  const runTurn = (travel: Travel, world: World) => {
    expect(travel.takeReady(world, NO_DRIVE, 1)).toBe(prepared);
    return world;
  };

  it("stops a run that paused itself in the turn on a sighting, and queues nothing", () => {
    const world = setMoveOrder(makeSafeWorld(), ROUTE);
    const travel = withTurns();
    travel.pressTurn(false, world);
    travel.release();
    runTurn(travel, world);
    travel.updateWorld(world, true);
    expect(travel.isAuto(world)).toBe(false);
    expect(travel.pressTurn(true, world)).toEqual({ step: false, queues: false });
    travel.release();
    expect(travel.continues(world, performance.now())).toBe(false);
  });

  it("queues nothing for a second tap in the same run turn", () => {
    const world = setMoveOrder(makeSafeWorld(), ROUTE);
    const travel = withTurns();
    travel.pressTurn(false, world);
    travel.release();
    runTurn(travel, world);
    expect(travel.pressTurn(true, world).queues).toBe(false);
    travel.release();
    expect(travel.pressTurn(true, world).queues).toBe(false);
    travel.release();
    expect(travel.continues(world, performance.now())).toBe(false);
  });

  it("queues one turn for a tap while a stepped turn plays", () => {
    const world = makeSafeWorld();
    const travel = withTurns();
    expect(travel.pressTurn(false, world).step).toBe(true);
    travel.release();
    travel.request(world, NO_DRIVE);
    expect(travel.pressTurn(true, world)).toEqual({ step: false, queues: true });
    travel.release();
    travel.request(world, NO_DRIVE);
    runTurn(travel, world);
    expect(travel.pressTurn(true, world)).toEqual({ step: false, queues: true });
  });

  it("keeps a run that a tap resumed during its last turn", () => {
    const world = makeSafeWorld();
    world.player.state = "knockedOut";
    const travel = withTurns();
    travel.pressTurn(false, world);
    travel.release();
    expect(travel.autoAllowed(world)).toBe(false);
    expect(travel.pressTurn(true, world).queues).toBe(false);
    travel.release();
    expect(travel.autoAllowed(world)).toBe(true);
  });
});
