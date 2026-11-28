# Real-time ROAM

Status: done
Branch: claude/wasd-controls-prototype-8ael2j
Worktree: .worktrees/wasd-controls
Goal: The user plays ROAM in real time with WASD for several minutes, both on Icarus among live NPCs and on a Chaos Highway run through at least one fort, and judges how it feels. Trucks move without snaps or stalls at second boundaries, NPCs drive, guns fire and hit, and fuel, damage, time of day and the HUD keep up. Confirming it needs the user's own play session. Useless if: it is smooth only because NPC brains, combat or other rules are off or run less often than once per game second; it only runs on an empty or test map, or only on one of the two game modes; on Chaos Highway the hauler stops driving, the groups do not come, or the next level does not open; time freezes whenever no key is held; trucks look smooth but world state such as fuel, damage or wrecks lags or stops updating; shots or crashes show up a second late.
Mode: hands-off

## Context

- The prototype (commits 5debb095d, 1a18c55bf) runs each live second in the turn worker as a full turn. Every second it clones the world, restores the Rapier world from a snapshot, rebuilds every car and its vehicle controller, and runs every rule in `openTurn` and `closeTurn`. A headless run on the real map measured 85 to 180 ms per boundary, with about 0.05 ms per plain physics step.
- `PhysicsRun` (`game/src/phys/drive.ts:252`) is a transaction: it never changes the `Drive` it starts from, so the path preview and the turn tail can reuse it. Cars, contacts, landings, line tears and claymore blasts live only inside one run.
- The main thread shows the worker's latest pose only, with no interpolation. `LiveClock` sends one request at a time and caps owed time at 8 steps, so time is dropped at the slow boundary replies. `this.world` lags the worker by a second or more, and a stop or restart snaps trucks back to the lagging pose.
- A closed live second still goes through `beginTurn`, so movement end, impacts and playback end all run in one frame. Projectiles advance by `combatMs`, which is 0 without an anim, and prop smashes, crash and horn cues and the engine sound only play during an anim.
- UI commands are diffed against the lagging world and patched into the worker, which overwrites damage the worker applied during that second.
- The sim counts time in whole turns: 315 reads of `w.turn` in `game/src/sim/`, about 107 per-turn constants in `game/src/data/`, `% N` staggering and `turnsLeft--` countdowns. One turn is 1 s of physics and 30 s of game clock.
- Combat already steps per physics step inside a turn (`TimedDrive.step`, `game/src/phys/units.ts:248`). Each turn schedules its rounds over a 1 s window and requires that window empty at close. Flights in the air carry over between turns.
- `openTurn`/`closeTurn` change the world in place, so the rule tick itself needs no clone.
- Chaos Highway runs on the same turn pipeline. The hauler gets its order in `openTurn` through `planHaulerOrder`, and the groups come from the rules. Driving on from a fort calls `moveWindow` (`game/src/sim/chaos-highway.ts:462`), which swaps the terrain and obstacles. `beginTurn` then sees the new map hash, autosaves and reloads the page through `changeMapIfMoved` (`game/src/three/save.ts:521`).

## Design

ROAM runs real time on one continuous physics world. Rules still run once per game second, as a tick between two physics steps. The live game runs in the turn worker and the main thread renders it behind a 100 ms buffer. PH3b records why the main thread lost. Real time replaces turn-based play in the browser game on this branch. There is no mode toggle.

Approach options:

- A. Main thread owns the live world and physics, rules tick in place each second. One world, no messages, no patching and no input lag. The tick runs on the frame thread, so it must fit the frame budget. Chosen first, then dropped when single NPC thinks, sight samples and boundary closes measured far over a frame.
- B. The worker owns the live loop and streams poses and worlds to the main thread, which renders behind a buffer. The main thread stays free, but WASD gains the buffer's lag, and every UI command still needs merging into the worker's world. That merge is where the prototype broke. Built in the end, with field-level patches while running and a whole-world sync while paused.
- C. Physics on the main thread, rules in the worker on a copy, results merged back. It has the same merge problem as B with two writers of the world.

The tick must never drop a frame. When its passes take longer than a frame, the tick spreads them over several frames while physics keeps stepping. The order of passes stays the same, and the next tick starts only after the last pass ran. A single pass that is too long for one frame gets split or made cheaper.

### Live loop

- Each frame adds real elapsed time to an accumulator and runs whole 60 Hz physics steps. Time runs whether or not a key is held. Space pauses and resumes. An open radio call, scene, modal or death screen also pauses.
- Every 60 steps the tick runs: settle the second's physics into the world, run `closeTurn`, then `openTurn`, then add and remove bodies for trucks that came into or left range. `w.turn` keeps its meaning, so the per-turn constants, saves and the 315 turn reads need no change.
- The renderer draws each truck between its last two physics poses by the accumulator's leftover fraction.
- After each tick and each command, the live loop runs the same map change check as `beginTurn`. On Chaos Highway that saves and reloads into the next level, which boots straight into the live loop like any load.

### Persistent physics

- A live stepper holds one Rapier world and one car per body for as long as the game runs. It never snapshots, restores or rebuilds cars at a tick.
- `PhysicsRun` mixes two jobs today: collecting a second's results, and tearing down the run. `finish()` drops the vehicle controllers and hands back a new `Drive`, the run throws past its fixed step count, and `TimedDrive.finish` puts the starting poses back. The split separates them. Collecting and clearing a second's results becomes its own call that leaves cars, controllers and the Rapier world alive and poses where they are. The live stepper calls only that. Turn play keeps calling both.
- The per-second collections stay per second: crashes, landings, tears, claymore blasts, stranded and pinned counts. The tick takes them and clears them, so the rules that read them see the same window as before.
- Each step writes every physics truck's pose into the live world, so labels, aim arcs and range checks read current positions.
- At each tick, cars whose order or stats changed get a new plan from `planOf`, as `makeCars` does today.
- Combat keeps its 1 s window, because ticks now follow each other with no gap. Wrecks still leave at the tick through `resolveDestroyed`, and their bodies are removed in the same tick.

### Commands

UI commands keep using `update()`, which returns a new world. The live loop adopts it and rebinds every holder of the old world to it by vehicle id: cars, contacts, lines, claymore throws and timed combat. Nothing is diffed or patched.

`update()` empties `events` and `removed` before the command runs. The live loop keeps the events and removals the open second gathered so far and puts them back in front of the command's own, so hits, log lines and removed trucks survive.

### Showing the live world

- Shots, impacts and wreck blasts play as the step makes them. Projectiles advance by played time.
- Crash and horn cues, prop smashes and the engine sound play per step from the live stepper.
- The HUD, fog, events and log refresh at each tick from the live world. Time of day reads the turn plus the step fraction, so the sun moves smoothly.
- Players aim and pick guns with the mouse as in turn play. Move orders, the path preview and auto travel are gone. The game autosaves on the same triggers as now except the per-turn one, which would fire every second.

### Removed

- The main-thread turn playback goes: `Travel` and `TurnPreparation`, the turn worker's turn and preview requests, `anim`, `Playback`, `beginTurn`, `animStep`, `finishMovement`, `landImpacts`, `finishPlayback`, Space to end a turn, move-order clicks and the path preview.
- The prototype's worker live path goes: `LiveSecond`, `LiveWorker`, `LiveClock` and the K toggle.
- The headless turn pipeline stays: `endTurn`, `physicsMove`, `PhysicsRun` and the `openTurn`/`closeTurn` split. The progression recorder, bots, combat harness and sim tests run on it, and the live stepper builds on it.

### Compatibility

- The save format does not change, since `w.turn` keeps its meaning and live state outside the world is not saved. Turn-based saves load into the live loop.
- Browser scripts that end turns through `window.__ROAM__.endTurn()`, such as `scripts/boot-check.mjs` and `npm run playtest`, switch to letting live time run and waiting for `w.turn` to rise.
- Tests of the removed main-thread playback are deleted with it.

TDD: yes for the live stepper and the tick, which are deterministic sim and physics code. No for rendering, sound and input, which the user judges in the browser.

### Invariants

- IV1 — Live mode never snapshots or restores the Rapier world, clones the world or rebuilds a car at a tick.
- IV2 — Across a tick, a truck's per-step move stays within what its speed allows in one step. A test drives three ticks with a held stick and checks it.
- IV3 — Every rule in `openTurn` and `closeTurn` runs once per 60 live steps, and `w.turn` rises by one per tick.
- IV4 — A UI command during live play keeps the damage, poses, events and removals the stepper made earlier in that second.
- IV5 — Game time advances with real time. Only Space, an open radio call, scene or modal, the death screen, and a worker that falls a full buffer behind hold it.
- IV6 — The live loop runs on both Icarus and Chaos Highway, and a move to the next highway level reloads into the live loop.

### Principles

- PC1 — The tick reuses the turn's own rule functions, such as `applyTurn`, `advanceFar`, `closeTurn` and `openTurn`, rather than live copies. The run teardown in `landPhysics` and `PhysicsRun.finish` is the one part the live stepper does not call.

### Assumptions

- AS1 — Rapier steps of all near trucks fit in a frame next to rendering, as the 0.05 ms step median suggests.

### Unknowns

- UK1 — Which passes in `openTurn` and `closeTurn` cost the most per tick. Planning measures them to choose how the tick spreads over frames.
- UK2 — What it costs to prepare route terrain on the main thread at startup. Only the worker runs `prepareRouteTerrain` today, and NPC planning in `openTurn` needs it.

## Plan

Approach: build the live game bottom up. PH1 makes physics persistent. PH2 makes the rules tick live and spreads per-vehicle work over the second. PH3 joins them in a Node-testable `LiveGame`. PH4 swaps the browser game's turn playback for `LiveGame`. PH5 plays and records the game. PH1 and PH2 own separate files and run in parallel.

UK1 measured, on the real map with 23 trucks, steady seconds: NPC thinking in `planNpcOrders` about 19 ms, far truck moves in `advanceFar` about 30 ms, `sightAlong` over 60 frames about 10 ms, the rest of `closeTurn` about 9 ms with `discoverSites` the largest part, 60 physics steps about 3 ms. UK2 measured: `prepareRouteTerrain` takes under 1 ms. Route cells build lazily, and the first build near a new place took about 650 ms.

Host decision rule, written before the steady-state measurement in `game/tmp/live-bench7.ts`:
- If the only steps over a frame that do not overlap a GC pause are spawns and `resync`: `LiveGame` stays on the main thread, spawn gear comes from a worker pool, and `resync` gets fixed.
- If warm route searches or sight samples still take over a frame on steps with no GC pause, or if steady-state GC pauses exceed 2 frames: `LiveGame` moves into a worker unchanged, and the main thread renders behind a buffer sized from the measured worker spikes.
- The spawn gear pool runs on its own worker in either case. One gear choice takes about 100 ms.

Frame budget: one 60 Hz frame is 16.7 ms. The tick boundary gets at most half of it, 8 ms, so rendering keeps the other half. Work that does not fit is spread per vehicle over the 60 steps of the second.

### PH1 — Persistent physics stepper
- 1.1 `game/src/phys/drive.ts:252-330` (modify)
  - Split `PhysicsRun` into a persistent part and a per-second window. The persistent part is the Rapier world, the memory and the cars. The window is contacts, landings, lines, claymore throws, `TimedDrive`, the frames buffer and the step count.
  - `PhysicsRun` keeps its current behaviour for turn play: snapshot, fixed steps, `finish()` with teardown.
  - New `LiveRun` in `game/src/phys/live-run.ts` (create). It runs on `Drive.world` directly with no snapshot and has no step limit.
  - `LiveRun.step(stickOf)`: one physics step, same body as `PhysicsRun.step`. After the step it writes every car's pose, heading, speed and bend into its vehicle, reusing the pose write in `TimedDrive.step`.
  - `LiveRun.takeSecond(): TurnResult`: puts the window-start poses back as `TimedDrive.finish` does, returns the window's frames, crashes, breaks, landings, tears and results, and opens a fresh window. Cars, controllers and the Rapier world stay alive. `next` is the same live `Drive`.
  - `LiveRun.resync(w)`: runs `syncDrive`, adds cars for new bodies with `makeCar`, drops cars and controllers for removed bodies, rebuilds the owner and obstacle maps, and re-plans every car with `planOf`.
  - `LiveRun.replan(id)`: new plan for one car after its order changed.
  - `LiveRun.adopt(w)`: points every car and every window helper at the new world by vehicle id.
- 1.2 `game/src/phys/units.ts:235-304` (modify): `TimedDrive` and the other window helpers take a `rebind(w)` used by `adopt`. Live windows enable `TimedDrive` whenever combat is active, not only for `TURN_STEPS` runs.
- Tests, written first, in `game/src/phys/live-run.test.ts`: IV1 with no `takeSnapshot` call after start; IV2 across three seconds of held stick; `takeSecond` results match a `PhysicsRun` of the same 60 steps from the same start; `adopt` keeps damage applied earlier in the second.
- Respects: IV1, IV2, PC1.
- Commit: Live physics: one persistent Rapier world across seconds

### PH2 — Live rule tick with spread vehicle work
- 2.1 `game/src/sim/ai.ts:33-62` (modify): split `planNpcOrders` into `npcPlanners(world)` and `planNpcOrder(world, v)`, which runs `thinkOrderPoint` and `setOrder` for one NPC. `planNpcOrders` keeps its behaviour by calling them.
- 2.2 `game/src/sim/world.ts:421-528` (modify): export `openLiveSecond(w)` and `closeLiveSecond(w, opened)`. They run the same passes in the same order as `openTurn` and `closeTurn`, minus `planNpcOrders`. `openTurn` and `closeTurn` stay for headless play.
- 2.3 `game/src/sim/live-schedule.ts` (create): `spreadOverSecond(ids: string[], steps: number): Map<number, string[]>`. It sorts ids and spreads them evenly over the steps, so each id gets exactly one step.
- Tests, written first: each planner thinks exactly once per spread second; `openLiveSecond` plus `closeLiveSecond` raise `w.turn` by one and run every pass but NPC planning; the headless `endTurn` tests stay green.
- Respects: IV3, PC1.
- Commit: Live rules: per-second tick with spread NPC thinking

### PH3 — LiveGame core
- 3.1 `game/src/phys/live-game.ts` (create): `LiveGame` owns the live world, the `Drive` and the `LiveRun`. It has no DOM, so Node tests run it.
  - `advance(stepsDue: number, stick: Stick): LiveStepNews`: runs whole steps.
  - On each step, the NPCs and far trucks whose slot is this step act. NPCs run `planNpcOrder`, then `LiveRun.replan` if the order changed. Far trucks run `advanceFar` with a full second's share, except while timed fire moves them, as `landPhysics` does today.
  - Each step samples sight with `sightAlong` once the player has moved `LIVE_SIGHT_STEP` since the last sample, and marks explored tiles.
  - On the 60th step it runs the boundary: `takeSecond`, `applyTurn`, `closeLiveSecond`, `openLiveSecond`, `resync`, then a new spread for the next second. It times the boundary with `timed`.
  - Between steps it builds route cells near the player with `buildCellsAround` and the worker's `PERF.routes.idleSliceMs` slice.
  - `LiveStepNews` carries the new combat records, wrecks, crashes, prop breaks, horn and utility events from each step, and whether a boundary ran.
  - `command(fn: (w: World) => World)`: runs a UI command, keeps the open second's `events` and `removed` in front of the command's own, and calls `LiveRun.adopt`.
  - `frameOf(id, alpha)`: the pose between a truck's last two steps.
- Tests, written first: IV3 over 3 seconds on the standard world; IV4 with a command mid-second; the boundary stays under 8 ms on the standard world, measured after a warm second.
- Respects: IV1-IV4, PC1.
- Commit: LiveGame: continuous physics with a per-second rule tick

### PH3b — LiveGame runs in the turn worker
Measured in `game/tmp/live-bench7.ts` after a full warm-up, with a steady population of 56 to 59 trucks: 1714 of 7200 steps took over 8 ms. NPC thinking took over a frame 369 times, with a median of 14 ms and a maximum of 359 ms. Sight samples did so 355 times, median 10 ms, maximum 538 ms. Every boundary close did, with a median of 47 ms. The host rule therefore picks the worker.
- 3b.1 `game/src/phys/turn.ts` `startTurnWorker` (modify): live requests go to a `LiveWorker` that holds one `LiveGame`. The worker steps whole steps for the time each tick message brings, and it never drops owed time. It runs `warmUntil` in idle time between ticks.
  - Requests: `live-start {world, obstacles, questLanguage}`, `live-tick {ms, stick}`, `live-pause`, `live-resume {world | null}`, `live-patch {patch}`.
  - Replies: `live-news` per tick, carrying per-step frames, combat records, wrecks, crashes, breaks, sight, events and hit vehicles, each tagged with its step. A boundary reply also carries the closed second's world. `live-synced {world, step}` answers a pause.
- 3b.2 `game/src/phys/live-game.ts` (modify): `worldPatch(before, after)` and `applyWorldPatch(world, patch)` diff and apply at leaf fields. A changed array is replaced whole.
- 3b.3 `game/src/three/live-host.ts` (create): `LiveHost` is the main-thread side, IF4. It keeps a render clock `LIVE_BUFFER_STEPS` behind the worker, interpolates poses from the buffered step frames, and releases news when the render clock reaches its step.
  - While running, a command becomes a patch posted to the worker, and the host keeps the command's world optimistically.
  - A pause stops the worker. The render clock plays out to the worker's last step, and then the synced world becomes exact, so commands behind a modal apply locally. Resume posts the world back if it changed.
- `LIVE_BUFFER_STEPS` lives in `game/src/config.ts` as 6 steps (100 ms), which covers the 47 ms median boundary close.
- Respects: IV4, IV5.

### PH4 — Browser game runs LiveGame
- 4.1 `game/src/three/game.ts` (modify), against IF4 only:
  - The frame loop calls `LiveHost.frame`, unless Space paused it or `turnRefused`, a modal, a call, a scene or the death screen holds time.
  - Poses come from `LiveHost.frameOf(id)`.
  - Step news plays at once: `playLiveRecords`, wreck blasts, crash sounds, prop smashes through the obstacle views, horns and utility sounds. Projectiles advance by played time.
  - The engine loop follows the player's speed every frame.
  - At each boundary it does what `finishMovement`, `landImpacts` and `finishPlayback` did, minus the per-turn autosave: fog, craters, explosions, `hud.pushEvents`, the call reveal, `openLandingScreen`, shade, the UI refresh and the map change check.
  - Commands go through `LiveHost.command`.
  - Time of day reads `turn` plus the step fraction.
  - Removed: `anim`, `Playback`, `beginTurn`, `tryBeginTurn`, `animStep`, `finishMovement`, `landImpacts`, `finishPlayback`, `pressTurn`, `releaseTurn`, `endTurn`, `refreshPlan`, move-order clicks, the path preview, `toggleLive`, `tickLive` and the K key.
  - Space toggles pause.
- 4.2 `game/src/three/main.ts:331-399` (modify): build `LiveHost` on the turn worker with the loaded world.
- 4.4 `game/src/three/travel.ts`: delete the parts only the removed playback used, along with their tests. Keep anything other files still import: `TurnFailure`, `isIdleFailure`, `noteIdleFailure` and `workerError`.
- 4.5 The `window.__ROAM__` debug API: `endTurn()` unpauses and resolves once `turn` rises. Point `game/scripts/boot-check.mjs` and `game/scripts/playtest.mjs` at it.
- Respects: IV5, IV6.
- Commit: Browser game plays in real time on LiveGame

### PH5 — Play and record
- 5.1 A Playwright script in `game/tmp/` on the real GPU starts a new Icarus game and drives with WASD for 2 minutes, steering through turns and near NPCs. It records video and logs frame times and boundary times.
- 5.2 The same on a new Chaos Highway run, driving north with the hauler, fighting a group and entering the first fort.
- 5.3 Watch the videos frame by frame around second boundaries and fights. Check that time of day, fuel and the HUD move.
- 5.4 `npm run typecheck`, `npm test` and `npm run quality` pass.

### Test strategy
- Phys and sim: TDD in PH1-PH3 as listed.
- Browser: PH5 recordings, frame time logs and the boot check. The user judges the feel.

### Order & dependencies
- PH1 and PH2 run in parallel. PH3 needs both. PH4 needs PH3. PH5 needs PH4.

### Risks / rollback
- RK1 — A cold route cell build near new ground takes hundreds of ms on the main thread. Mitigation: the idle cell building in 3.1 runs ahead of the player. PH5 logs every boundary over 8 ms with its top pass.
- RK2 — `adopt` misses a holder of the old world, so later steps write into a dead copy. Mitigation: the PH1 and PH3 tests check a step after a command changes the new world.
- RK3 — `npm run perf` drives automatic travel, which no longer exists. It is left broken and deferred.
- Rollback: every phase is its own commit on this branch.

### Interfaces
- IF1 — `LiveRun`: `step(stickOf)`, `takeSecond(): TurnResult`, `resync(w)`, `replan(id)`, `adopt(w)`, `frames` of the last two steps per car.
- IF2 — `planNpcOrder(world, v)`, `npcPlanners(world)`, `openLiveSecond(w): OpenedTurn`, `closeLiveSecond(w, opened)`, `spreadOverSecond(ids, steps)`.
- IF3 — `LiveGame`: `advance(steps, stick | null): LiveStepNews`, `command(fn)`, `frameOf(id, alpha)`, `warmUntil(deadline)`, `world`.
- IF4 — `LiveHost`: `start()`, `frame(realMs, stick | null, paused): LiveFrameNews`, `world`, `frameOf(id)`, `command(next)`, `synced()`.

### Interface graph
- PH1 -> IF1 @ game/src/phys/drive.ts, game/src/phys/units.ts, game/src/phys/live-run.ts, game/src/phys/live-run.test.ts
- PH2 -> IF2 @ game/src/sim/ai.ts, game/src/sim/world.ts, game/src/sim/live-schedule.ts, game/src/sim/*.test.ts
- PH3 IF1, IF2 -> IF3 @ game/src/phys/live-game.ts, game/src/phys/live-game.test.ts
- PH3b IF3 -> IF4 @ game/src/phys/turn.ts, game/src/phys/live-game.ts, game/src/three/live-host.ts, game/src/config.ts
- PH4 IF4 -> @ game/src/three/game.ts, game/src/three/main.ts, game/src/three/travel.ts, game/src/three/volley.ts, game/scripts/

## Verify

Played in Chromium on the M3 Pro GPU with `game/tmp/live-play.mjs`, which drives with WASD, logs the drawn player position every frame, records video and profiles the main thread.

- CK1 Icarus driving, 60 s: frame median 16.7 ms, 2 frames over 25 ms outside boot, no holds. Turns rise one per second.
- CK2 Icarus fight with a hostile gunwagon: guns fire both ways, parts break, damage shows. The main thread drops to 30 fps for single frames in heavy fights, 9% of frames over 25 ms. Turn play measured 5% in the same fight on `dev`, so heavy fights strain drawing in both modes.
- CK3 Chaos Highway with god mode, 330 s: the hauler drives, groups arrive and fight, fort 1 pays out, Drive on reloads into level 2 in real time, and level 2 plays on. 23 of 19,152 frames over 25 ms.
- CK4 Chaos Highway without god mode: the gun truck got wrecked by a group and the run ended with the wrecked screen.
- CK5 Space pauses and resumes, the inventory pauses, and the position holds while paused. The render lag stays near 6 steps from boot on.
- CK6 The full Vitest suite passes on the final code: 1039 files in one run, plus 5 files that hit CPU-time limits while browser runs loaded the machine and pass alone. `npm run playtest` passes, including the Icarus and highway night checks and hardened Firefox, at 60.5 fps.

- CK7 Video review at 10 frames per second: Icarus driving, turns, a fight, a knockout with the raider stripping the truck, and a radio demand that holds time; Chaos Highway drives, chases, rams, knockouts, the fort 1 payout and level 2 after the reload. Motion steps evenly between frames in every window. Gun tags still read "reloading 2 turns", and damage labels overlap in a scrum.
- CK9 The UI speaks real time: gun tags, the reload tooltip and the combat refusal count seconds; the first-play tips teach WASD and Space as pause; the radio play button reads Pause. The opening tip reads "Drive to the wreck with [W][A][S][D]" on a fresh game.
- CK8 Same fight in both modes, the player standing still beside a hostile gunwagon for 35 s. Real time dropped 9, 201 and 20 frames over 25 ms; turn play at 1x dropped 13, 539 and 19; in a forced storm turn play dropped about 200 and real time 3 to 5. GPU timer queries on each render pass find the cause: the ink dust layer pass grows with large dust clouds on screen, from about 6 ms to 16 to 19 ms per frame. Turning that layer off mid-run dropped one heavy run from 15.6 ms back to 5.7 ms. Turn play draws the same layer. A Chrome trace of a heavy and a calm run settles the rest. In both runs the GPU process main thread is about 95% busy, mostly waiting in SwapBuffers and WaitForCommandsToBeScheduled for the Metal GPU to finish. The GPU runs near saturation even in calm play, and the timer queries undercount on this backend. Heavy runs are scenes whose extra drawing, dust above all, tips the GPU past the frame budget. Turning off every CSS backdrop blur changed nothing.
- CK11 Every one of the 1225 gameplay frames of the final Icarus video viewed in order, 64 to a sheet, plus 2 and 5 frames per second passes: driving loops, a hostile arriving and circling, hits, an explosion and debris, and a surrender plea holding time. Positions advance smoothly frame to frame, with no jumps or holds.
- CK12 A final-build Chaos Highway run, 315 s: WASD drives the truck straight out of the fort yard, the convoy runs north through groups to fort 1, Drive on reloads into level 2, and play continues until the truck is stranded with a broken transmission in a storm. Every frame viewed in sheets of 144, plus ffmpeg freeze and cut detection. The only cuts are the boot and the level reload. The freezes fall on boot screens, the reload and the stranded truck in the storm.
- CK10 Every frame of the final Icarus video (1676 frames) and the Chaos Highway video (8529 frames) through ffmpeg's freeze and scene-cut detectors. Freezes fall only on boot screens, the level reload, a radio plea that holds time, a stranded repair and a stopped truck. Cuts fall only on the boot and the level reload. No gameplay snaps or stalls. The final-build video also shows the gun tag "reloading 2 s" and the WASD opening tip.

Found and fixed while playing: the stick drove a stranded truck; the render clock froze for a full refill on every worker hiccup; spawn gear choice took up to 380 ms per truck in the worker; every boundary dropped a frame from the garage replan and the fog, prop and map refresh; truck models rebuilt on every hit; a prop smash crashed before its second closed; Drive on threw because the combat step is always open mid-second; a cold worker left the screen 2.5 s behind; a pause jumped the day clock by a turn; a save taken mid-second could not load; the night checks still read turn playback.

## Conclusion

Outcome: real-time ROAM works neatly. Verdict from recorded play on Icarus and on Chaos Highway through fort 1 into level 2, with every frame of the final videos viewed, the frame logs and the checks. Trucks move without snaps or stalls, NPCs drive and fight, time runs and pauses as designed, and the highway levels chain. Commit ID: see the branch head.

Invariants:
- IV1 — held: `live-run.test.ts` checks for no snapshot and for the same controllers across seconds.
- IV2 — held: `live-run.test.ts` checks the per-step move across 3 seconds. The browser frame log shows no snaps except the reload into a new highway level.
- IV3 — held: `live-game.test.ts` raises the turn once per 60 steps, and each NPC thinks once per second.
- IV4 — held: `live-game.test.ts` checks events, damage and poses across a mid-second command and a patch.
- IV5 — held with the amended wording: the browser check paused on Space and on the inventory.
- IV6 — held: CK3.

### Assumptions check
- AS1 — held: physics steps take about 0.05 ms each in the worker.

### Unknowns
- UK1 — resolved: NPC thinking, far route searches, sight samples, spawn gear and the boundary close each exceeded a frame. The live game moved to the worker, and spawn gear moved to a second worker.
- UK2 — resolved: route terrain prep takes under 1 ms. The full route cell warm-up takes about 20 s of idle slices in the worker.

### Deviations from plan
- The live game runs in the turn worker behind a 100 ms buffer, not on the main thread. PH3b holds the numbers.
- The host holds time when a buffer's worth of ticks is unanswered, instead of never dropping owed time. Without it a cold worker left the screen 2.5 s behind for 7 s.
- `LiveRun` keeps its 60-step window and throws past it. Each window is one rule second.
- Spawn gear rolls on a second worker through a module-level source in `npc-loadout.ts`, a GPC1 deviation. A spawn that misses the pool rolls gear on the spot, and the `gear-miss` counter records it.
- Trucks re-dress once per second, as turn play did. Under fire, rebuilding on every hit cost about 35 ms each.

### Review
- The resume path doubled the events of the open second. Fixed.
- The patch dropped obstacle changes without a word. It now carries them whole and throws on a terrain change.
- A gear source could be cleared by a game that no longer owned it. Fixed.
- Pause replies are now matched by sequence number.
- Splitting `live-game.ts` into patch and protocol modules was rejected for now. Two more files break the `phys` folder's file-count gate, and the file stays under the line limit.
- Scope note from the reviewer: the main thread and the worker each keep a world, so every new command field needs to fit the patch rules. Today `PATCH_SKIPS`, `LiveHost.place` and `replaceHit` decide who owns what.

### Future work
- Separate rendering task, not part of real time: the GPU runs near saturation at 1280x720 on an M3 Pro in both modes, and big dust clouds tip it over. Turn play drops the same frames. Cheaper dust changes the look.
- Longer timings still read in turns: work progress, refits, contracts and the chassis rows. They need game-clock units rather than seconds.
- Touch play has no stick, so the touch tips still talk about waypoints.
- `npm run perf` and the plan preview code still assume turn playback.


### Hands-off decisions
- uplan: plan auto-approved.
- uplan: per-vehicle NPC thinking and far moves spread over the 60 steps of each second, because both together cost about 50 ms per second.
- uplan: the tick boundary budget is 8 ms, half of one 60 Hz frame, so rendering keeps the other half.
- uexecute: `LiveGame` runs in the turn worker behind a 100 ms render buffer, chosen by the host rule written before the steady-state bench. 24% of steps ran over 8 ms on the main thread.
- uplan: `npm run perf` stays broken, because it measures automatic travel, which real-time play removes.
- uexecute: merged `dev` into the branch to pick up the save fold the save anchors test asked for. The camera lead from `dev` follows the live truck's heading.
- uexecute: the night playtest keeps the highway truck in its fort yard, because the Icarus trucks it spawns for headlights cannot live on the highway once time runs.
- uexecute: a commit early on carries a Claude co-author line against your rule. Removing it needs history rewriting, which needs your approval.

