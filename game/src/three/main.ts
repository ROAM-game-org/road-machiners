
import { prototypeFightFromSearch } from './prototype-fight';
import { filesOf, formatSupport, recoverBank, reportFailures, SoundBank, startBank, type BankOptions, type LoadedBank } from '../audio/bank';
import { Mixer } from '../audio/mixer';
import { bankTrackLoader, MusicShelf, NO_MUSIC_SHELF } from '../audio/music-shelf';
import { SoundPlayer } from '../audio/player';
import { CONFIG, ERROR_REPORT_URL, FEEDBACK_URL, GAME_VERSION, PLAY_EASE, SFX_BYTES } from '../config';
import { driveSnapshotOf } from '../phys/turn';
import { easedStopSteps } from './play-clock';
import { Travel } from './travel';
import { afterBoot, startTurnWorker } from './turn-worker-start';
import { BANK, BOOT_SOUNDS, CONTROL_CUES, MIX, MUSIC_SOUNDS, SOUNDS } from '../data/sounds';
import { installControlSounds } from '../ui/control-sound';
import { bankKitLoader, CombatMusic, NO_COMBAT_MUSIC, type CombatScore } from './combat-music';
import { startKit } from '../data/start';
import { PHYSICS } from '../data/physics';
import type { MemoryTierId } from '../data/perf';
import { REGION } from '../data/region';
import { initPhysics } from '../phys/drive';
import { perfSnapshot, resetPerf } from '../perf';
import { fetchMap } from './map-file';
import type { World, WorldSetup } from '../sim/types';
import { newGame } from '../sim/new-game';
import { DebugConsole, Noclip } from '../ui/console';
import { BOOT_TEXT } from '../ui/boot-progress';
import { BootScreen } from '../ui/boot-screen';
import { fontsReady } from '../ui/fonts';
import { preloadPictures } from '../ui/picture-store';
import { questArtPath, townArtKeys } from '../data/quest-art';
import { uiRoot } from '../ui/dom';
import { mountReportDesk } from '../ui/feedback-form';
import { watchInputMode } from '../ui/input-mode';
import { startPad } from '../ui/pad/pad-input';
import { loadUiSize, windowExtent } from '../ui/ui-size';
import { loadMinimapSetting } from '../ui/minimap-setting';
import { loadDamageNumbersSetting } from '../ui/damage-numbers-setting';
import { loadLogViewSetting } from '../ui/log-setting';
import type { SavedLog } from '../ui/log';
import { loadCameraSetting, loadRenderScaleSetting } from '../ui/camera-setting';
import { loadLanguage, relocalize } from '../text/language';
import type { DevLocale, Msg } from '../text/msg';
import type { QuestLanguage } from '../data/quests';
import { setQuestLanguage } from '../sim/quests';
import { t } from '../text/msg';
import type { NewGameActions } from '../ui/new-game';
import { chooseSaveFate, chooseStart } from '../ui/save-screen';
import { mountPerfPanel } from '../ui/perf-panel';
import { mountLookMenu } from './render/inkMenu';
import { SoundSettings } from '../ui/sound';
import { RadioPanel, RadioStation } from '../ui/radio';
import { bootStep, installCrashScreen, keepRunningOnErrors, noteError, onBootFailed, onBootStopped, onEveryError, onReport, reloadPage, reportError } from './crash';
import { beat, BEAT_MS, clearMark, type ShapeMark, type DeviceReader, type HeapReader, markPlaying, markStep, markMemory, markWaiting, pageMemory, slowStartOf, takeUnfinished, unfinishedReport, wasDiscarded, watchBootEnd, watchBootFrames } from './boot-marker';
import { AssetUnreachable } from '../fetch-asset';
import { ErrorReporter, gameContext } from './error-report';
import { Game } from './game';
import { carriesOnLoad, loadWorld, resetForNewGame, newMapFor, SAVE_KEY, SaveError, savedRunId, saveImporter, savedLogOf, storedSave, writeSave } from './save';
import { desktopHost, memoryBackend, openSaves, SaveSlots, scopeAutosaves } from './save-db';
import { RunLog } from './run-log';
import { autosaveSlot, jumpToQuest, listSaves, questJumpOf, type BootRequest, type LegacyAutosave, type NewRequest, type QuestJump, type SlotId } from './save-slots';
import { GpuContext } from './gpu-context';
import { gameGl, openWebGL } from './webgl';
import { tapSurface } from './gl-tap';
import { installUploader, refillCopies } from './render/upload-once';
import { MEMORY_CATEGORIES, memory } from '../memory-ledger';
import { deviceClass, installMemoryTier, recordShapeDeath } from './memory-tier';
import { reportStartOf, startShape, steppedDownOf } from './start-shape';
import { beginChosen, closeStart, endStart, failureOf, openStart, requestBoot, retryLine, StartCommit, startNotice, type Drawn, type StartMenu, type StartRun } from './start-attempt';
import { FrameGaps, session } from '../session-budget';
import { declaredShapeMb, sessionUnits } from './session-units';
import { followInterfaceBlur } from '../ui/graphics-options';
import { contextAntialias, graphics, installGraphicsSettings } from '../ui/graphics-settings';
import { carriedSave, rescueSave } from './save-rescue';
import { loadModels, paintSurfaceMasks, type ModelFailure } from './render/models';
import { startGroundBaker, type GroundBaking } from './ground-off-thread';
import { runStepped } from './render/stepped';
import { drawnGroundSteps, groundTexture } from './render/terrain';
import { landUniforms } from './render/groundShader';
import { NIGHT_POOLS } from './render/lightPools';
import { firstFramePieces, groundTextures, sceneCore, worldViewPieces } from './world-views';
import { defaultSetup, modeKit } from '../sim/settings';
import { errorText } from '../stall';
import { paintSkin } from '../ui/dash/skin';

function element(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} element missing from the page`);
  return el;
}

type Booted = { world: World; runId: string; loadedFrom: SlotId | null; fresh: boolean };

async function bootWorld(): Promise<Booted> {
  if (specialBoot()) return bootSpecial();
  const plan = openStart(window.sessionStorage, saveKey, {
    unfinished: unfinishedBoot,
    discarded: wasDiscarded(document),
    diedAtFloor: startedShape.died?.shape === 'floor',
    lighter: steppedDownOf(startedShape) !== null,
    draw: drawNew,
    report: noteError,
  });
  return 'menu' in plan ? bootFromMenu(plan) : bootRun(plan);
}

async function bootFromMenu(plan: StartMenu): Promise<Booted> {
  const chosen = await startSlot(plan.asked, startNotice(plan.notice));
  if (chosen === null) return boot.track('world', () => newGameSaved(defaultSetup('roaming'), false), BOOT_TEXT.newGame);
  return bootRun(beginChosen(window.sessionStorage, saveKey, chosen, drawNew));
}

async function bootRun(plan: StartRun): Promise<Booted> {
  const retrying = retryLine(plan);
  if (retrying) boot.retrying(retrying);
  const request = scopedRequest(plan.run);
  if (typeof request === 'object' && request !== null) return bootRequested(request, plan);
  if (request === null || request === 'menu') throw new Error(`A start with no ${request ?? 'request'} cannot run`);
  return boot.track('world', () => bootSlot(request), BOOT_TEXT.loadSave);
}

function scopedRequest(request: BootRequest | null): BootRequest | null {
  if (request === null || request === 'menu') return request;
  if (typeof request === 'string') return movedSlots.get(request as LegacyAutosave) ?? request;
  if ('slot' in request) return { ...request, slot: movedSlots.get(request.slot as LegacyAutosave) ?? request.slot };
  return request;
}

async function startSlot(menu: boolean, notice: Msg | null): Promise<SlotId | NewRequest | null> {
  const saves = listSaves(slots, CONFIG.saveSlots);
  if (urlPlay() && !menu) return saves[0]?.slot ?? null;
  waitOnPlayer();
  const chosen = await boot.aside(() => chooseStart(saves, newGameActions, soundSettings, importer, notice));
  stepBoot('loading the save');
  return chosen;
}

async function bootRequested(request: Exclude<BootRequest, SlotId | 'menu'>, plan: StartRun): Promise<Booted> {
  bootRequestKind = 'new' in request ? 'new' : 'slot';
  stepBoot('loading the save');
  if ('new' in request) return boot.track('world', () => newGameSaved(request.new, request.intro, drawnOf(plan)), BOOT_TEXT.newGame);
  return boot.track('world', () => bootSlot(request.slot), BOOT_TEXT.nextWindow);
}

async function bootSlot(slot: SlotId): Promise<Booted> {
  try {
    const world = loadWorld(slots, slot, map);
    if (!world) return newGameSaved(defaultSetup('roaming'), true);
    const runId = savedRunId(storedSave(slots, slot));
    if (runId === null) throw new SaveError('invalidSave', null, `The save in ${slot} loaded but names no run`);
    return { world, runId, loadedFrom: slot, fresh: false };
  } catch (err) {
    return unloadedSlot(err, slot);
  }
}

async function unloadedSlot(err: unknown, slot: SlotId): Promise<Booted> {
  if (!(err instanceof SaveError)) throw err;
  const carry = carried(slot);
  if (carry instanceof SaveError) return rescuedOrNew(carriesOnLoad(err) ? carry : err, slot, false);
  if (carriesOnLoad(err)) return { world: carry.world, runId: carry.runId, loadedFrom: null, fresh: false };
  return rescuedOrNew(err, slot, true);
}

function carried(slot: SlotId): NonNullable<ReturnType<typeof carriedSave>> | SaveError {
  return asSaveError(() => carriedSave(slots, slot, map, startKit(CONFIG.startKit), freshSeed, freshRunId));
}

function asSaveError(carry: () => ReturnType<typeof carriedSave>): NonNullable<ReturnType<typeof carriedSave>> | SaveError {
  try {
    return carry() ?? new SaveError('unreadable');
  } catch (error) {
    return error instanceof SaveError ? error : new SaveError('invalidSave', null, (error as Error).message);
  }
}

function drawnOf(plan: StartRun): Drawn {
  if (plan.seed === null || plan.runId === null) throw new Error('A new game start holds no seed and run id');
  return { seed: plan.seed, runId: plan.runId };
}

function jumpedRun(jump: QuestJump): Booted {
  const booted = newGameSaved(defaultSetup('roaming'), false);
  return { ...booted, world: jumpToQuest(booted.world, jump) };
}

function newGameSaved(setup: WorldSetup, intro: boolean, drawn: Drawn = drawNew()): Booted {
  const world = newGame(drawn.seed, modeKit(setup.mode, CONFIG.startKit), intro, newMapFor(setup, drawn.seed, map), setup);
  return { world, runId: drawn.runId, loadedFrom: null, fresh: true };
}

async function rescuedOrNew(error: SaveError, slot: SlotId, carries: boolean): Promise<Booted> {
  waitOnPlayer();
  await boot.aside(() => chooseSaveFate(error, carries, storedSave(slots, slot), newGameActions, soundSettings));
  stepBoot('loading the save');
  const rescued = asSaveError(() => rescueSave(slots, slot, map, startKit(CONFIG.startKit), freshSeed, freshRunId, Date.now()));
  if (rescued instanceof SaveError) return rescuedOrNew(rescued, slot, false);
  return { world: rescued.world, runId: rescued.runId, loadedFrom: null, fresh: false };
}

async function openRunSaves(): Promise<SaveSlots> {
  if (benchMode || combatPrototype) return SaveSlots.open(memoryBackend(), null, saveKey);
  const opened = await openSaves(saveKey, window.localStorage, desktopHost());
  movedSlots = await scopeAutosaves(opened);
  return opened;
}

type BenchState = { done: boolean; report: unknown; error: string | null };

function positiveParam(params: URLSearchParams, name: string): number | null {
  const raw = params.get(name);
  if (raw === null) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`?${name}=${raw} is no positive number`);
  return value;
}

function benchFailure(error: unknown, faults: readonly unknown[]): string | null {
  const reported = faults.map((fault) => `The game reported an error during the bench: ${errorText(fault)}`);
  const failed = error === null ? [] : [errorText(error)];
  const lines = [...reported, ...failed];
  return lines.length === 0 ? null : lines.join('\n');
}

async function runBenchMode(game: Game): Promise<void> {
  const state: BenchState = { done: false, report: null, error: null };
  const faults: unknown[] = [];
  onReport((fault) => faults.push(fault));
  Object.assign(window, { __ROAM_BENCH__: state });
  let failure: unknown = null;
  try {
    const params = new URLSearchParams(window.location.search);
    const { runBench } = await import('../bench/bench');
    state.report = await runBench(game, { savingsAbove: positiveParam(params, 'savingsAbove'), passFrames: positiveParam(params, 'benchFrames'), marks: params.has('profile'), shots: params.has('shots'), scenes: params.get('scenes')?.split(',') ?? null });
  } catch (error) {
    failure = error;
  } finally {
    state.error = benchFailure(failure, faults);
    state.done = true;
  }
}

async function persistSaves(): Promise<void> {
  if (desktopHost()) return;
  if (!navigator.storage) return console.warn('The page is not secure, so it cannot ask the browser to keep saves under disk pressure');
  if (!(await navigator.storage.persist())) console.warn('The browser did not grant persistent storage, so it may evict saves under disk pressure');
}

function drawNew(): Drawn {
  return { seed: benchMode ? BENCH_SEED : (CONFIG.seed ?? urlSeed() ?? freshSeed()), runId: freshRunId() };
}

const combatPrototype = import.meta.env.DEV && new URLSearchParams(window.location.search).has('combatPrototype');
const benchMode = new URLSearchParams(window.location.search).has('bench');
const BENCH_SEED = 1337;

function urlPlay(): boolean {
  return benchMode || (import.meta.env.DEV && new URLSearchParams(window.location.search).has('play'));
}

function urlSeed(): number | null {
  const seed = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('seed') : null;
  if (seed === null) return null;
  if (!/^-?\d+$/.test(seed)) throw new Error(`?seed=${seed} is no whole number`);
  return Number(seed);
}

installCrashScreen();
const questJump = import.meta.env.DEV ? questJumpOf(window.location.search) : null;
const saveKey = questJump ? `${SAVE_KEY}-quest-view` : SAVE_KEY;
const unfinishedBoot = takeUnfinished(window.sessionStorage, saveKey);
watchBootEnd(window, document, window.sessionStorage, saveKey, Date.now);
const frameGaps = new FrameGaps();
let bootStepName = 'starting the page';
const bootFrames = watchBootFrames(frameGaps, () => bootStepName, {
  requestAnimationFrame: (run) => window.requestAnimationFrame(run),
  visible: () => document.visibilityState === 'visible',
  onHidden: (run) => document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && run()),
}, () => performance.now());
const heartbeat = setInterval(() => beat(window.sessionStorage, saveKey, Date.now(), pageMemory(performance as HeapReader, navigator as DeviceReader, memory, session), frameGaps.longest()?.ms), BEAT_MS);
let bootRequestKind = 'menu';
let movedSlots = new Map<LegacyAutosave, SlotId>();
let bootStopped = false;
let shapeMark: ShapeMark | undefined;
function stepBoot(name: string): void {
  bootStep(name);
  bootStepName = name;
  session.mark(name);
  if (!bootStopped) markStep(window.sessionStorage, saveKey, name, bootRequestKind, GAME_VERSION, Date.now(), (run) => void setTimeout(run), markMemory(memory, session), frameGaps.longest()?.ms, shapeMark);
}
function waitOnPlayer(): void {
  markWaiting(window.sessionStorage, saveKey);
}
function endMark(): void {
  bootStopped = true;
  clearInterval(heartbeat);
  clearMark(window.sessionStorage, saveKey);
}
onBootStopped(endMark);
const language = loadLanguage(window.localStorage, window.location.search, import.meta.env.DEV, document.documentElement);
paintSkin();
const sizeOfUi = loadUiSize(window.localStorage, window.location.search, import.meta.env.DEV, [uiRoot(), element('overlay')], document.documentElement, windowExtent());
loadMinimapSetting(window.localStorage);
loadDamageNumbersSetting(window.localStorage);
loadLogViewSetting(window.localStorage);
loadCameraSetting(window.localStorage);
loadRenderScaleSetting(window.localStorage);
const declaredOnThisScreen = (tier: MemoryTierId) => declaredShapeMb(tier, REGION.size, window.screen, window.devicePixelRatio);
const startedShape = startShape(window.localStorage, {
  unfinished: unfinishedBoot,
  discarded: wasDiscarded(document),
  device: deviceClass((query) => window.matchMedia(query).matches, navigator.maxTouchPoints),
  deviceGb: (navigator as DeviceReader).deviceMemory,
  params: new URLSearchParams(window.location.search),
  declaredMbOf: declaredOnThisScreen,
});
const shapeChoice = startedShape.choice;
const shape = installMemoryTier(shapeChoice);
shapeMark = { shape: shapeChoice.shape, declaredMb: Math.round(declaredOnThisScreen(shapeChoice.shape)) };
installGraphicsSettings(window.localStorage, shape.shadowDefault);
gameContext.watchStart(reportStartOf(startedShape, shapeMark.declaredMb, {
  deviceGb: (navigator as DeviceReader).deviceMemory,
  cores: navigator.hardwareConcurrency,
  screen: { width: window.screen.width, height: window.screen.height, pixelRatio: window.devicePixelRatio },
  shadows: graphics().shadows.value(),
}));
followInterfaceBlur(uiRoot());
window.addEventListener('resize', () => sizeOfUi.refit(windowExtent()));
watchInputMode([uiRoot(), element('report')], sizeOfUi);
const pad = startPad();
mountReportDesk(element('report'), gameContext, FEEDBACK_URL);
const questLanguageOf = (locale: DevLocale): QuestLanguage => (locale === 'pseudo' ? 'en' : locale);
setQuestLanguage(questLanguageOf(language.current()));
let relocalizeGame: (() => void) | null = null;
language.subscribe(() => {
  setQuestLanguage(questLanguageOf(language.current()));
  relocalize(uiRoot());
  relocalize(element('overlay'));
  relocalize(element('report'));
  relocalizeGame?.();
});
let flushSaves = (): Promise<void> => Promise.resolve();
function whenVisible(run: () => void): void {
  if (document.visibilityState === 'visible') run();
  else {
    const onChange = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', onChange);
      run();
    };
    document.addEventListener('visibilitychange', onChange);
  }
}
function reportStandIns(failures: ModelFailure[]): void {
  for (const { name, error } of failures) {
    if (error instanceof AssetUnreachable) noteError(error);
    else noteError(new Error(`Model ${name} failed to load and stays a stand-in box: ${error instanceof Error ? error.message : String(error)}`));
  }
}
async function recoverSounds(loaded: LoadedBank): Promise<void> {
  const recovered = await recoverBank(mixer.ctx, loaded, BOOT_SOUNDS, soundOptions);
  for (const failure of loaded.failures) console.warn(`Sound ${failure.file} failed to decode as ${failure.kind} and ${recovered.has(failure.file) ? 'decoded later' : 'stays a stand-in'}`, failure.errors);
  for (const report of reportFailures(loaded.failures, loaded.bank.size, recovered, soundOptions.support)) reportError(report);
}
function soundsArrived(loaded: LoadedBank): void {
  if (loaded.format !== BANK.formats[0].ext) console.warn(`Sounds play from the ${loaded.format} twins, since ${BANK.formats[0].ext} did not decode`);
  for (const failure of loaded.unreachable) console.warn(`Sound ${failure.file} could not be fetched`, failure.errors);
  if (loaded.failures.length) whenVisible(() => void recoverSounds(loaded).catch(reportError));
  performance.mark('roam:sounds');
}
onBootFailed((err) => endStart(window.sessionStorage, saveKey, failureOf(err)));
const boot = BootScreen.adopt(() => void flushSaves().then(reloadPage, reportError), endMark);
const uiFonts = fontsReady(language.current() === 'ru' ? 'ru' : 'en');
const reporter = ERROR_REPORT_URL && !benchMode ? new ErrorReporter(ERROR_REPORT_URL, gameContext) : null;
if (reporter) onReport((err) => void reporter.report(err));
if (unfinishedBoot) noteError(unfinishedReport(unfinishedBoot, Date.now(), wasDiscarded(document)));
const surface = openWebGL(document.createElement('canvas'), gameGl(contextAntialias() === 'on' && shape.multisample));
const gpuTap = tapSurface(surface, memory);
const memoryProbe = { snapshot: () => memory.snapshot(), tops: () => Object.fromEntries(MEMORY_CATEGORIES.map((category) => [category, memory.topOf(category)])), peak: () => memory.peak(), owners: () => memory.owners(), overruns: () => session.overruns(), gaps: () => frameGaps.steps(), textures: () => gpuTap.textureCount(), bufferMb: () => memory.bufferMb() };
if (import.meta.env.DEV || new URLSearchParams(window.location.search).has('probe')) (window as unknown as { __ROAM__?: object }).__ROAM__ = { memory: memoryProbe };
const gpu = new GpuContext(surface.canvas, surface.context, (error) => {
  if (shapeMark) recordShapeDeath(window.localStorage, { build: GAME_VERSION, ...shapeMark, step: 'context lost', heldMb: memory.peak().totalMb });
  reportError(error);
});
gpu.onRestored(refillCopies);
const mixer = new Mixer(MIX);
if (!benchMode) mixer.unlockOn(window);
const soundSettings = new SoundSettings(mixer, window.localStorage);
stepBoot('loading physics and models');
const soundOptions: BankOptions = { expectedBytes: SFX_BYTES, support: formatSupport() };
const musicFaults: unknown[] = [];
let reportMusicFault: (err: unknown) => void = (err) => musicFaults.push(err);
const sounds = new SoundBank(filesOf(BOOT_SOUNDS));
sounds.lend(filesOf(MUSIC_SOUNDS));
const soundPlayer = new SoundPlayer(mixer, sounds, SOUNDS);
installControlSounds(document, (cue) => soundPlayer.play(cue, { pan: 0, gain: 1 }, 0));
startBank(mixer.ctx, Object.fromEntries(CONTROL_CUES.map((id) => [id, SOUNDS[id]])), soundOptions, sounds).loaded.catch(reportError);
const musicShelf = shape.musicShelf ? new MusicShelf(sounds, bankTrackLoader(mixer.ctx, { ...soundOptions, owner: 'sound.music' }, (err) => reportMusicFault(err)), (err) => reportMusicFault(err)) : NO_MUSIC_SHELF;
let bankSettled!: () => void;
const afterBank = new Promise<void>((resolve) => (bankSettled = resolve));
function combatMusic(): CombatScore {
  if (!shape.combatKit) return NO_COMBAT_MUSIC;
  const kitLoader = bankKitLoader(mixer.ctx, { owner: 'music.kit', expectedBytes: SFX_BYTES, support: soundOptions.support }, (err) => reportMusicFault(err));
  return new CombatMusic(mixer.ctx, mixer.input('music'), (name) => afterBank.then(() => kitLoader(name)), Math.random, (err) => reportMusicFault(err));
}
const music = combatMusic();
const loading = Promise.all([
  boot.track('physics', initPhysics()),
  boot.track('models', loadModels(undefined, boot.count('models')).then(reportStandIns).then(paintSurfaceMasks)),
]);
await loading;
stepBoot('loading the map');
const [map, slots] = await Promise.all([boot.track('map', fetchMap()), openRunSaves()]);
const importer = saveImporter(slots, map, CONFIG.saveSlots);
const travel = new Travel(CONFIG.travelHoldMs, easedStopSteps(PLAY_EASE, PHYSICS.stepsPerSecond));
gameContext.watchSaves(slots);
flushSaves = () => slots.flush();
if (!benchMode && !combatPrototype) persistSaves().catch(reportError);
const newGameActions: NewGameActions = {
  requestBoot: (request) => requestBoot(window.sessionStorage, saveKey, request),
  reload: () => void slots.flush().then(reloadPage, reportError),
};
stepBoot('loading the save');
const { world, runId, loadedFrom, fresh } = await bootWorld();
session.open(shape, sessionUnits(shapeChoice.shape, world.size, window.screen, window.devicePixelRatio), memory);
gameContext.watchRun(runId);
const log = new RunLog(slots, runId, GAME_VERSION, (err) => slots.onError(err));
const paintSlice = (): Promise<void> => boot.painted();
const stepAndPaint = async (piece: string): Promise<void> => {
  stepBoot(piece);
  await boot.painted();
};
await stepAndPaint('building the renderer');
const core = sceneCore(surface, gpu, element('game'));
installUploader((texture) => core.renderer.initTexture(texture));
let baking: GroundBaking | undefined;
const drawn = await boot.track('ground', async () => {
  baking = startGroundBaker()(map.terrain, `${GAME_VERSION}|${map.hash}`, stepAndPaint);
  await baking.baked;
  await stepAndPaint('painting the ground texture');
  groundTexture(world);
  return runStepped(drawnGroundSteps(world), stepAndPaint, paintSlice, bootFrames.timer);
});
stepBoot('starting the game');
const radio = new RadioPanel(new RadioStation(Math.random), () => game.loops.nextTrack());
radio.hear(world);
const overlay = element('overlay');
let building: Game;
const game = await boot.track('scene', async () => {
  const views = await runStepped(worldViewPieces(world, { core, drawn, pinOutpost: () => building.screens.pinOutpost() }), stepAndPaint, paintSlice, bootFrames.timer);
  await stepAndPaint('building the HUD');
  const built = new Game(world, { slots, runId, log, mapHash: world.mapHash, importSave: importer, savedLog: (): SavedLog => building.hud.savedLog() }, element('game'), overlay, soundPlayer, music, soundSettings, radio, core, gpu, travel, musicShelf, views);
  building = built;
  await stepAndPaint('painting the minimap');
  built.paintMinimap();
  const textures = groundTextures({ ...drawn.uniforms, ...landUniforms(drawn.land) }, { map: views.groundMaterial.map, poolMap: NIGHT_POOLS.poolTexture() });
  await runStepped(firstFramePieces(textures, built.firstFrame()), stepAndPaint, paintSlice, bootFrames.timer);
  return built;
});
if (questJump) game.screens.quest.jump(questJump.picks, questJump.page);
pad.attachWorld(game.padWorld());
relocalizeGame = () => {
  game.relanguageQuest();
  radio.relocalize();
  game.uiStale = true;
};
const view = { focus: () => game.rig.focus(), setSpeed: (factor: number) => game.follow.keyPan.setSpeed(factor) };
const opening = startKit(modeKit(world.setup.mode, CONFIG.startKit)).opening;
if (loadedFrom) game.hud.restoreLog(savedLogOf(storedSave(slots, loadedFrom)));
if (fresh && opening) for (const line of opening.log) game.hud.note(world, t(`opening.${line}`), "", "notable");
const debugConsole = new DebugConsole(uiRoot(), game, mountPerfPanel(uiRoot(), () => travel.routeMsOfLastTurn()), mountLookMenu(uiRoot()), new Noclip(game, view, PHYSICS.metersPerTile));
keepRunningOnErrors((text) => debugConsole.error(text));
reportMusicFault = reportError;
musicFaults.forEach(reportError);
onEveryError(() => game.holdSaves());
stepBoot('running');
const steppedDown = steppedDownOf(startedShape);
if (steppedDown) noteError(steppedDown);
const slowStart = slowStartOf(frameGaps.longest(), shape.longTaskMs, { request: bootRequestKind, version: GAME_VERSION, held: markMemory(memory, session) });
if (slowStart) noteError(slowStart);
await uiFonts;
boot.showText();
gameContext.watchGraphics(() => game.graphicsFacts());
gameContext.watch({ world: () => game.state, log: () => game.logTexts() });
performance.mark('roam:ready');
startBank(mixer.ctx, BOOT_SOUNDS, soundOptions, sounds).loaded.then(soundsArrived).catch(reportError).finally(bankSettled);
void afterBank.then(() => preloadPictures('Quest art', townArtKeys().map(questArtPath))).catch(reportError);
const startCommit = new StartCommit();
function commitStart(): void {
  startCommit.run({
    fresh,
    clearTips: () => bootRequestKind === 'new' && resetForNewGame(window.localStorage),
    saveFresh: () => writeSave(slots, autosaveSlot('auto', runId), world, runId, Date.now()),
    beginLog: () => log.begin(world, loadedFrom),
    close: () => closeStart(window.sessionStorage, saveKey),
  });
  markPlaying(window.sessionStorage, saveKey);
}
afterBoot(boot.finish().then(commitStart), {
  mark: stepBoot,
  startTurns: () => startTurnWorker({ host: travel, bootFinished: Promise.resolve(), physicsReady: initPhysics(), terrain: map.terrain, opening: () => ({ world: game.state, drive: driveSnapshotOf(game.state) }), mark: stepBoot }),
  keep: () => baking?.keep(),
  tilesFilled: drawn.tilesFilled.then(() => {
    session.mark('blocks filled');
    bootFrames.stop();
  }),
  end: endMark,
}).catch(reportError);
if (benchMode) void afterBank.then(() => runBenchMode(game));
if (import.meta.env.DEV) {
  (window as any).__ROAM__ = Object.assign(game, { language, buildAllCells: () => game.streamer.buildAll(), pad, memory: memoryProbe });
  (window as any).__ROAM_PERF__ = { snapshot: perfSnapshot, reset: resetPerf };
}

function freshSeed(): number {
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

function freshRunId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bootPrototype(): Booted {
    const world = prototypeFightFromSearch(map, window.location.search);
    return { world, runId: freshRunId(), loadedFrom: null, fresh: true };
}

function specialBoot(): boolean { return combatPrototype || questJump !== null; }
function bootSpecial(): Booted | Promise<Booted> {
  if (combatPrototype) return bootPrototype();
  if (!questJump) throw new Error('Missing quest jump');
  return boot.track('world', () => jumpedRun(questJump), BOOT_TEXT.newGame);
}
