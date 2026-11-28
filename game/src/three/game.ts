import { combatEventPoint } from './timed-display';

import * as THREE from "three";
import { QUESTS, relanguageQuest } from "../sim/quests";
import { getSearchAction } from "../ui/hud-readout";
import { PHYSICS } from "../data/physics";
import { restFrame, TURN_STEPS, type Break } from "../phys/drive";
import { kph } from "../ui/units";
import {
  framePoints,
  groundPoint,
  toMap,
  type V3,
  type VehicleFrame,
} from "../phys/frames";
import type { LiveSight } from "../phys/turn";
import { isPlayerTruck, playerVehicle, vehicleById } from "../sim/damage";
import { landingScreen } from "./landing-screen";

import { inOverdrive, isStranded, vehicleStats } from "../sim/stats";
import type { GameEvent, Vehicle, World } from "../sim/types";
import { playerSeenPropTiles, playerSees, tileOf } from "../sim/vision";
import type { Vec } from "../sim/vec";
import { TERRAIN } from "../data/terrain";
import { isTowed, setBeacon, unhitch } from "../sim/tow";
import { inCombat } from "../sim/combat";
import { hearsHorn } from "../sim/road-horn";
import { radioSpeakers } from "../sim/dialogue";
import { engineOverheating } from "../sim/engine-heat";
import { Refused, hostileToPlayer, playerCanAct, waitsOnPlayer } from "../sim/world";
import { refusalText } from "../text/names";
import { TruckContext, TruckControls } from "./truck-controls";
import { PAL } from "../render/palette";
import { READY_ARC_BIT } from "./render/models";
import { timed } from "../perf";
import { HitCard } from "../ui/hitCard";
import type { UiHost } from "../ui/host";
import { ModalScreens } from "./screens";
import type { ShaderWarmup } from "./shader-errors";
import { Hud } from "../ui/hud";
import { hasExplorationMap } from "../sim/settings";
import { Minimap } from "../ui/minimap";
import { minimapSetting } from "../ui/minimap-setting";
import type { RadioPanel } from "../ui/radio";
import { aimActions, HoverHold, InspectPin, SLOT_KEYS, toggleBodyAim, vehicleMarks, WeaponPanel, mountedSelection, weaponsForClick } from "../ui/weapons";
import { type CameraRig, KeyPan, TruckFollow } from "./render/camera";
import type { FogView } from "./render/fog";
import { Fx3D, TruckFx } from "./render/fx";
import { aimedTarget, playCookOff, playLiveCrashes, playLiveRecords, playUtilitySounds, posesOf, shotAimsOf, breakEmphasis, type CombatHost } from "./volley";
import { Labels, VehicleMarkers } from "./render/labels";
import type { ObstacleViews } from "./render/obstacles";
import type { CraterViews } from "./render/craters";
import { playBreak } from "./render/partDebris";
import { BreakCues, type PartBreak } from "./breakCues";
import type { RenderScope, SightLimit } from "./render/scope";
import type { CellStreamer } from "./render/streamer";import type { SiteLights } from "./render/siteLights";
import { sightAround, type FirstFrameHost, type SceneCore, type WorldViews } from "./world-views";
import { drawingRenderer } from "./webgl";
import { FramePace } from "./frame-pace";
import type { GraphicsFacts } from "./error-report";
import { FRAME_REBUILDS, type RebuildBudget } from "./render/vehicle";
import { TruckViews } from "./truck-views";
import { HoverArcsView, vehicleOrigins, WeaponRangeView } from "./render/weaponRange";
import { stormTintStyle, WeatherView } from "./render/weather";
import { stormShare } from "../sim/weather";
import { installControlSounds, keyPress } from "../ui/control-sound";
import type { SoundSettings } from "../ui/sound";
import { CLOUD_SHADOWS } from "./render/cloudShadows";
import { CallReveal } from "./call-reveal";
import { backdropAt, daylightAt, lightScene, RadioLights, type VehicleLights, sunCasters, sunLight, vehicleLampsOn } from "./render/daylight";
import { sunAt } from "../sim/sun";
import { ContactsView } from "./render/contacts";
import { CloudViews } from "./render/clouds";
import { UtilityAim } from "./utility-aim";
import type { ShadeView } from "./render/shade";
import { BeaconPulseView } from "./render/beaconPulse";
import { SoundRingView } from "./render/soundRing";
import { reportError } from "./crash";
import type { GpuContext } from "./gpu-context";
import { GameSaves, type Run } from "./save";
import { GameMenu } from "../ui/game-menu";
import { unstuckReason } from "../ui/unstuck-reason";
import { getUnstuck } from "../sim/unstuck";
import { abandonRun, canAbandonRun } from "../sim/chaos-highway";
import { confirmEndRun, DeathScreen, deathShows } from "../ui/death";
import { MIX } from "../data/sounds";
import type { CombatMusic } from "./combat-music";
import type { MusicTracks } from "../audio/music-shelf";
import { ACCENT, engineGlide, EngineStrain, musicPlaceAt, scoreEventOf, SoundDirector, SoundLoops, stingOf, PanelSounds, TurnCues, type Strain } from "./sound";
import type { SoundPlayer } from "../audio/player";
import { cameraSetting, followRenderScale, renderScaleSetting } from "../ui/camera-setting";
import { isBrowserChord, uiRoot } from "../ui/dom";
import { subscribeInputMode, touchMode } from "../ui/input-mode";
import { installTips } from "../ui/touch-tip";
import { TouchGestures, type TouchIntent } from "./touch-map";
import { touchTapAction } from "./touch-tap";
import { swallowNextClick } from "./ghost-click";
import { PickRing } from "./render/pick-ring";
import { RescueAreaView } from "./render/rescue-area";
import { PointerPicker } from "./pointer";
import { HostileSighting } from "./hostile-sighting";
import { threatsIn } from "./travel";
import type { LiveFrameNews, LiveHost } from "./live-host";
import { LiveKeys } from "./live-keys";


const PICK_PX = 30;

const WASD_CODES: ReadonlySet<string> = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);

const SPEED_SMOOTH_S = 0.25;

const TURN_MS = (TURN_STEPS / PHYSICS.stepsPerSecond) * 1000;

const GUN_HEIGHT = 1.6;

type KeySource = "key" | "button";

type GameKey = {
  run: () => void;
  control: (() => HTMLElement | null) | "none";
  noModal?: true;
  inventoryOk?: true;
  screen?: true;
};

export class Game {
  private world: World;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  private readonly sun = sunLight();
  private readonly sky = new THREE.HemisphereLight();
  private readonly vehicleLights: VehicleLights;
  private readonly siteLights: SiteLights;
  private readonly vignette = Object.assign(document.createElement("div"), {
    className: "vignette",
  });
  private readonly stormTint = Object.assign(document.createElement("div"), {
    className: "storm-tint",
  });
  readonly rig: CameraRig;
  private readonly shaders: ShaderWarmup;
  private readonly rebuilds: RebuildBudget = { take: () => FRAME_REBUILDS.take(), ready: (root) => this.shaders.ready(root) };
  private readonly ground: THREE.Group;
  private readonly props: THREE.Group;
  private readonly scopes: RenderScope[];
  readonly streamer: CellStreamer;
  private readonly obstacles: ObstacleViews;
  private readonly craters: CraterViews;
  private readonly fog: FogView;
  private readonly lastSeen = new Map<string, number>();
  private readonly shade: ShadeView;
  uiStale = false;
  private readonly weather: WeatherView;
  private readonly labels: Labels;
  private readonly contacts = new ContactsView();
  private readonly clouds = new CloudViews();
  private readonly utilityAim = new UtilityAim({ world: () => this.world, apply: (next) => this.apply(next), note: (text) => this.hud.refuse(text) });
  private readonly soundRing = new SoundRingView();
  private readonly beaconPulse = new BeaconPulseView();
  private readonly rescueAreas: RescueAreaView;
  private readonly fx: Fx3D;
  private readonly truckFx: TruckFx;
  private readonly controls: TruckControls;
  readonly sound: SoundDirector;
  private panels = new PanelSounds();
  private turnCues = new TurnCues();
  readonly loops: SoundLoops;
  private readonly hostileSighting = new HostileSighting();
  private sightingToSound = false;
  private readonly engineStrain = new EngineStrain();
  private readonly trucks: TruckViews;
  private readonly radioLights = new RadioLights();
  private readonly reveal = new CallReveal();
  private frames: Record<string, VehicleFrame> = {};
  private readonly liveKeys: LiveKeys;
  private spacePaused = false;
  private reloading = false;
  private liveRunning = false;
  private lastClock: number;
  private playedMs = 0;
  private lastDrive: { at: Vec; chassisId: string } | null = null;
  private strain: Strain = { from: 0, to: 0 };
  private radioLines: GameEvent[] = [];
  private lastCommand: World;
  private shotAims = new Map<string, string>();
  private readonly blasted = new Set<string>();
  private liveVisible: Set<number> | null = null;
  private liveExplored: Uint8Array;
  private liveEvents: readonly GameEvent[] = [];
  private liveBreaks: Break[] = [];
  private turnWaiters: { from: number; resolve: () => void }[] = [];
  private previousFrames: Record<string, VehicleFrame> = {};
  private smoothSpeed = 0;
  private readonly weaponRange = new WeaponRangeView(PAL.select, READY_ARC_BIT);
  private readonly hoverArcs: HoverArcsView;
  private readonly markers: VehicleMarkers;
  private hoverGround: Vec | null = null;
  private touchPreview: Vec | null = null;
  private readonly touch = new TouchGestures();
  private readonly picker: PointerPicker;
  private hovered: string | null = null;
  private readonly hoverHold = new HoverHold((id) => this.setHovered(id), 400);
  private readonly pin = new InspectPin(() => this.onInspectChange(), (v) => this.isVehicleVisible(v));
  private readonly pickRing = new PickRing();
  private selected: readonly string[] = [];
  private readonly sightLimit: SightLimit;
  readonly follow: TruckFollow;
  private last = performance.now();
  private framesSeen = 0;
  readonly pace = new FramePace();

  readonly hud: Hud;
  private minimap: Minimap | null = null;
  private minimapPainted = false;
  private readonly minimapWanted = (): boolean => this.minimapPainted && minimapSetting().on() && hasExplorationMap(this.world);
  private readonly hitCard: HitCard;
  private readonly weapons: WeaponPanel;
  readonly screens: ModalScreens;
  private readonly context: TruckContext;
  private readonly menu: GameMenu;
  private readonly death: DeathScreen;
  private readonly saves: GameSaves;

  constructor(run: Run, private readonly view: HTMLElement, overlay: HTMLElement, player: SoundPlayer, readonly music: CombatMusic, private readonly soundSettings: SoundSettings, radio: RadioPanel, core: SceneCore, readonly gpu: GpuContext, private readonly live: LiveHost, tracks: MusicTracks, views: WorldViews) {
    ({ renderer: this.renderer, scene: this.scene, rig: this.rig, shaders: this.shaders, ground: this.ground, props: this.props, vehicleLights: this.vehicleLights } = core);
    this.trucks = new TruckViews(this.scene, this.rebuilds);
    this.picker = new PointerPicker({ world: () => this.world, hit: (x, y, object) => this.rig.hitDistance(x, y, object), views: this.trucks.views, visible: (v) => this.isVehicleVisible(v), radiusPick: (x, y) => this.pickVehicle(x, y)?.id ?? null });
    this.gpu.onRestored(() => this.screens.inventory.render());
    this.world = live.world;
    this.lastCommand = this.world;
    this.lastClock = this.dayClock();
    this.liveExplored = this.world.player.explored.slice();
    this.liveKeys = new LiveKeys((e) => !this.ignoresKey(e) && !this.modalOpen() && !this.death.isShown());
    this.saves = new GameSaves(run, (text) => this.hud.note(this.world, text, "bad", "attention"), (text) => this.hud.note(this.world, text, "dim", "info"));
    subscribeInputMode(() => this.refreshUi());
    installTips(uiRoot(), touchMode, [overlay]);
    followRenderScale(this.renderer, () => window.devicePixelRatio, () => this.fitView());
    this.follow = new TruckFollow(this.rig, new KeyPan((e) => this.ignoresKey(e) || WASD_CODES.has(e.code)), this.renderer.domElement);
    this.scene.add(this.sky, this.sun, this.sun.target, this.pickRing.mesh);

    ({ sightLimit: this.sightLimit, scopes: this.scopes, craters: this.craters, siteLights: this.siteLights, obstacles: this.obstacles, fog: this.fog, shade: this.shade, streamer: this.streamer } = views);
    this.rescueAreas = new RescueAreaView(this.world.terrain);
    this.weather = new WeatherView(this.world);
    this.hoverArcs = new HoverArcsView(overlay, this.rig);
    this.scene.add(this.ground, this.props, this.shade.mesh, this.weather.root, this.rescueAreas.root, this.weaponRange.root);
    this.shaders.drawWavesFrom(() => this.clouds.pulseWaves());
    this.scene.add(this.hoverArcs.root, this.contacts.root, this.clouds.root, this.utilityAim.root, this.soundRing.root, this.beaconPulse.root);
    this.markers = new VehicleMarkers(overlay, this.rig);
    overlay.append(this.vignette, this.stormTint);
    this.labels = new Labels(overlay);
    this.fx = new Fx3D(this.scene, overlay, this.rig, () => this.world, (layer) => this.shaders.drawInkLayerThrough(layer));
    this.truckFx = new TruckFx(this.fx);
    this.controls = new TruckControls({ world: () => this.world, apply: (next) => this.apply(next), commit: (next) => this.commit(next), doused: () => { this.truckFx.douse(); this.sound.ui("engine-douse"); this.hud.pushEvents(this.lastCommand); }, note: (text) => this.hud.refuse(text), revved: () => this.loops.rev(playerVehicle(this.world).chassisId) });
    this.context = new TruckContext({
      world: () => this.world,
      apply: (next) => this.apply(next),
      pushEvents: () => this.hud.pushEvents(this.lastCommand),
      note: (text) => this.hud.refuse(text),
      openTrade: (id) => this.screens.trade.openWith(id),
      openTown: () => this.screens.town.open(),
      openOutpost: () => this.screens.outpost.open(),
      openDowned: (id) => this.screens.inventory.openDowned(this.world, id),
      openLoot: (id) => this.screens.inventory.openLoot(id),
      openLookedOver: (id) => this.screens.inventory.openLookedOver(this.world, id),
    });
    this.sound = new SoundDirector(player, this.rig, music, () => player.now(), Math.random);
    installControlSounds(document, (cue) => this.sound.ui(cue));
    this.loops = new SoundLoops(player, music, tracks, Math.random);
    const host = this.uiHost();
    this.weapons = new WeaponPanel(host);
    this.screens = new ModalScreens(host, () => this.hud.sideMoved(this.screens.journal.root));
    this.hud = new Hud({
      openMenu: () => this.menu.toggle(),
      openInventory: () => this.runKey("KeyI", "button"),
      openCharacter: () => this.runKey("KeyC", "button"),
      openJournal: () => this.runKey("KeyJ", "button"),
      openMap: () => this.runKey("KeyM", "button"),
      toggleManual: () => this.runKey("KeyR", "button"),
      toggleOverdrive: () => this.runKey("KeyO", "button"),
      toggleHeadlights: () => this.runKey("KeyL", "button"),
      headlightsOn: () => this.world.player.headlights,
      douseEngine: () => this.runKey("KeyG", "button"),
      firstAid: () => this.runKey("KeyU", "button"),
      unhitch: () => this.rescueCommand((w) => (w.player.state === "active" && isTowed(w) ? unhitch(w) : null)),
      setBeacon: (on) =>
        this.rescueCommand((w) =>
          playerCanAct(w) && (!on || isStranded(w, playerVehicle(w)))
            ? setBeacon(w, on)
            : null,
        ),
      endRun: () => this.endRun(),
      autoTravel: () => false,
      dialogue: { world: () => this.world, inspected: () => this.inspected(), busy: () => this.sceneBusy(), sceneBusy: () => this.sceneBusy(), whenTurnEnds: (action) => action(), menuOpen: () => this.menu.isOpen(), talk: (next) => this.runRescue(() => next), commit: (next) => { this.commit(next); this.saves.logWorld(next); }, log: (next) => this.hud.pushEvents(next), playHorn: (id, delayMs) => this.playHorn(id, delayMs) },
      recenter: () => this.runKey("KeyF", "button"),
      unpin: () => this.unpin(),
      cardAction: (action) => this.context.onCard(action, this.inspected()),
      ...aimActions({ world: () => this.world, selected: () => this.selected, canAim: () => playerCanAct(this.world), apply: (next) => this.applyRefusable(next) }),
    }, radio, this.weapons.deck, this.renderer, this.gpu);
    minimapSetting().subscribe(() => this.syncMinimap());
    this.hitCard = new HitCard(this.hud.getExchangeRoot());
    this.hoverHold.watch(this.hud.getInspectionRoot());
    const saves = this.saves.menuActions(() => this.world);
    this.menu = new GameMenu(this.hud.systemKey("menu"), { ...saves, unstuck: { reason: () => unstuckReason(this.world, this.screens.quest.isOpen()), run: () => this.getUnstuckIfAllowed() } }, () => this.world.setup, this.hud.tipSwitch(), this.hud.feedbackLinks(), this.soundSettings);
    this.death = new DeathScreen(saves);

    this.bindInput();
    window.addEventListener("resize", () => this.fitView());
    new ResizeObserver(() => this.fitView()).observe(view);
    this.fitView();
    this.refreshUi();
  }

  paintMinimap(): void {
    this.minimapPainted = true;
    this.syncMinimap();
    this.minimap?.update(this.world);
  }

  private uiHost(): UiHost {
    return {
      world: () => this.world,
      menuOpen: () => this.menu.isOpen(),
      apply: (next) => this.applyCommand(next),
      announce: (next) => {
        this.applyCommand(next);
        this.hud.pushEvents(next);
        const sting = stingOf(next.events, playerVehicle(next).id);
        if (sting) this.sound.ui(sting);
      },
      selectedWeapons: () => this.selected,
      selectWeapons: (ids) => { if (this.modalOpen()) return; this.selected = ids; this.refreshUi(); },
      selectedUtility: () => this.utilityAim.selectedId,
      selectUtility: (id) => this.selectUtility(id),
      pressTurn: () => this.togglePause("button"),
      releaseTurn: () => {},
      runKey: (code) => this.runKey(code, "button"),
      whenTurnEnds: (action) => action(),
      searchStock: (id) => this.searchFromLoot(id),
      autoTravel: () => false, travelSpeedIndex: () => 0, travelPlaySpeed: () => null, stepTravelSpeed: () => {},
      getTurnPhase: () => null,
      garageRenders: () => this.hud.garage,
    };
  }

  debugScreenOf(x: number, y: number): { x: number; y: number } {
    return this.rig.screenOf(groundPoint(this.world.terrain, { x, y }));
  }

  debugOwnTruckHit(x: number, y: number): boolean {
    return this.rig.hitDistance(x, y, this.trucks.views.get(playerVehicle(this.world).id)?.root ?? null) !== null;
  }

  debugView(x: number, y: number, zoom: number): void {
    this.follow.release();
    this.rig.setZoom(zoom);
    this.rig.follow(groundPoint(this.world.terrain, { x, y }));
    this.rig.tick(Number.POSITIVE_INFINITY);
    this.rig.follow(null);
  }

  get state(): World { return this.world; }
  logTexts(): string[] { return this.hud.logTexts(); }
  graphicsFacts(): GraphicsFacts {
    const renderer = drawingRenderer();
    if (renderer === null) throw new Error('The game has no drawing renderer to report');
    const drawn = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return { renderer, drawn: { width: drawn.x, height: drawn.y }, renderScale: renderScaleSetting().scale(), frames: this.pace.summary(), timeline: this.pace.timeline(performance.now()) };
  }

  get busy(): boolean { return false; }

  private applyCommand(next: World): void {
    if (this.saves.changeMapIfMoved(next)) {
      this.reloading = true;
      return;
    }
    this.apply(next);
    this.saves.afterCommand(next);
  }

  openFullShop(): void {
    this.screens.closeAll(null);
    this.screens.fullShop.open();
  }

  relanguageQuest(): void {
    if (this.world.player.quests.live) this.apply(relanguageQuest(this.world, QUESTS));
  }

  apply(next: World): void {
    this.commit(next);
    this.saves.logWorld(next);
    this.hud.logHeld(next, this.reveal.settle(next));
    this.refreshUi();
  }

  private commit(next: World): void {
    this.lastCommand = next;
    this.live.command(next);
    this.world = this.live.world;
    this.refreshUi();
  }

  private callShown(): boolean {
    return this.world.player.call !== null && !this.reveal.holding();
  }

  private fitView(): void {
    const width = this.view.clientWidth;
    const height = this.view.clientHeight;
    if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error(`View size must be finite, got ${width}x${height}`);
    if (!(width > 0 && height > 0)) return;
    this.renderer.setSize(width, height);
    this.rig.resize();
    this.weaponRange.setDrawSize(width, height);
    this.hoverArcs.setDrawSize(width, height);
  }

  private modalOpen(): boolean {
    return this.screens.inventory.isOpen() || this.blockingModalOpen();
  }

  private blockingModalOpen(): boolean {
    return this.screens.blockingOpen() || this.world.player.call !== null || this.menu.isOpen();
  }

  private turnRefused(): boolean {
    return this.blockingModalOpen() || this.screens.inventoryTime.refuses(this.world);
  }

  private refreshUi(): void {
    this.uiStale = false;
    this.menu.refresh();
    const me = playerVehicle(this.world);
    this.selected = mountedSelection(vehicleStats(this.world, me).weapons, this.selected);
    timed("fog", () => this.fog.update(this.world, playerSeenPropTiles(this.world)));
    this.shade.update(this.world);
    this.syncMinimap();
    timed("minimap", () => this.minimap?.update(this.world));
    this.obstacles.sync(this.world.obstacles, this.world.salvage, this.world.broken);
    this.craters.sync(this.world);
    this.hud.renderTop(this.world, this.world);
    this.hud.renderRescue(this.world, this.callShown());
    if (deathShows(this.world)) this.death.show(this.world);
    this.weapons.render();
    this.screens.render();
    const { action, count, index, status } = this.context.shown();
    this.hud.renderAction(action, count, index, this.world, () => this.runKey("KeyE", "button"), (step) => this.runKey(step === 1 ? "ArrowRight" : "ArrowLeft", "button"), status);
    this.refreshInfo();
    this.refreshTargetMarkers();
  }

  private cycleContext(step: 1 | -1): void {
    this.context.cycle(step);
    this.refreshUi();
  }

  private refreshInfo(): void {
    const w = this.world;
    const v = w.vehicles.find((x) => x.id === this.inspected() && playerSees(w, x.pos)) ?? null;
    this.hud.showInfo(w, v, v ? hostileToPlayer(w, v) : false, v !== null && this.pin.id === v.id);
    this.hitCard.render(w, v ? v.id : null, this.selected);
  }

  private placeHitCard(): void {
    const f = this.frames[this.inspected() ?? ""];
    if (this.modalOpen() || !f)
      return this.hitCard.hide();
    this.hitCard.show();
  }

  private refreshTargetMarkers(): void {
    this.markers.refresh(vehicleMarks(this.world, this.inspected()));
  }

  private readonly ignoresKey = (e: KeyboardEvent): boolean => isBrowserChord(e) || this.isEditingControl();

  private isEditingControl(): boolean {
    return document.activeElement?.matches("input, select, textarea") ?? false;
  }

  private bindInput(): void {
    const canvas = this.renderer.domElement;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") return this.touchDown(e);
      if (e.button === 0 && !this.clickUtility(e)) this.onLeftClick(e.clientX, e.clientY);
    });
    canvas.addEventListener("pointermove", (e) => e.pointerType === "touch" && this.touchMove(e));
    canvas.addEventListener("pointerup", (e) => e.pointerType === "touch" && this.touchUp(e));
    canvas.addEventListener("pointercancel", (e) => e.pointerType === "touch" && this.touchCancel(e));
    window.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      this.picker.moveTo(e.target === canvas ? e : null);
      if (e.target === canvas) this.onHover(e);
    });
    canvas.addEventListener("pointerleave", () => this.picker.moveTo(null));
    canvas.addEventListener("wheel", (e) => this.rig.zoomBy(e.deltaY), { passive: true });
    window.addEventListener("keydown", (e) => {
      if (this.ignoresKey(e) || this.death.isShown()) return;
      if (e.code === "Space" && !this.turnRefused()) {
        e.preventDefault();
        if (!e.repeat) this.togglePause("key");
      }
      if (e.code === "Escape" && e.repeat) return;
      this.runKey(e.code, "key");
    });
  }

  private togglePause(from: KeySource): void {
    if (this.death.isShown() || this.turnRefused()) return;
    if (from === "key") keyPress(this.weapons.playKey());
    if (this.screens.inventoryTime.holds()) return this.screens.inventoryTime.press();
    this.spacePaused = !this.spacePaused;
  }

  private searchFromLoot(stockId: string): void {
    const action = getSearchAction(this.world, this.world.salvage.find((s) => s.id === stockId)!);
    this.screens.inventory.close();
    this.context.searchStock(stockId, action.combat);
  }

  private runKey(code: string, from: KeySource): void {
    const key = this.keys[code];
    if (!key || (key.screen && this.menu.isOpen()) || (key.noModal && (key.inventoryOk ? this.blockingModalOpen() : this.modalOpen()))) return;
    if (key.inventoryOk && this.screens.inventory.isOpen()) this.screens.inventory.close();
    if (from === "key" && key.control !== "none") keyPress(key.control());
    key.run();
  }

  private readonly keys: Record<string, GameKey> = {
    KeyF: { run: () => this.follow.recenter(), control: () => this.hud.recenterKey() },
    KeyV: { run: () => cameraSetting().toggle(), control: () => this.menu.cameraKey() },
    KeyQ: { run: () => this.weapons.toggleAuto(), control: () => this.weapons.autoKey(), noModal: true },
    Digit0: { run: () => this.weapons.toggleAll(), control: () => this.weapons.allKey(), noModal: true },
    ...Object.fromEntries(Array.from({ length: SLOT_KEYS }, (_, i) => [`Digit${i + 1}`, { run: () => this.weapons.pressKey(i + 1), control: () => this.weapons.slotControl(i + 1), noModal: true as const }])),
    KeyE: { run: () => this.context.use(), control: () => this.hud.actionKey(), noModal: true, inventoryOk: true },
    ArrowLeft: { run: () => this.cycleContext(-1), control: () => this.hud.cycleKey(-1), noModal: true },
    ArrowRight: { run: () => this.cycleContext(1), control: () => this.hud.cycleKey(1), noModal: true },
    KeyR: { run: () => this.controls.toggleManual(), control: () => this.hud.manualSwitch(), noModal: true },
    KeyP: { run: () => this.controls.toggleAutoRepair(), control: "none", noModal: true },
    KeyO: { run: () => this.controls.toggleOverdrive(), control: () => this.hud.overdriveSwitch(), noModal: true },
    KeyG: { run: () => this.controls.douseEngine(), control: () => this.hud.coolKey(), noModal: true },
    KeyU: { run: () => this.controls.firstAid(), control: "none", noModal: true },
    KeyL: { run: () => this.controls.toggleHeadlights(), control: () => this.hud.lightsSwitch(), noModal: true },
    KeyN: { run: () => this.context.onCard('mark', this.inspected()), control: () => this.hud.cardKey("N"), noModal: true },
    KeyB: { run: () => this.context.onCard('lookOver', this.inspected()), control: () => this.hud.cardKey("B"), noModal: true },
    KeyC: { run: () => this.screens.toggleCharacter("skills"), control: () => this.hud.systemKey("character"), screen: true },
    KeyM: { run: () => hasExplorationMap(this.world) && this.screens.toggleCharacter("map"), control: () => this.hud.systemKey("map"), screen: true },
    KeyJ: { run: () => (this.screens.journal.sideForm() ? this.screens.toggle(this.screens.journal) : this.screens.toggle(this.screens.journal)), control: () => this.hud.systemKey("journal"), screen: true },
    KeyI: { run: () => (this.screens.inventory.isOpen() ? this.screens.toggle(this.screens.inventory) : this.screens.toggle(this.screens.inventory)), control: () => this.hud.systemKey("car"), screen: true },
    Escape: { run: () => this.escape(), control: () => this.escapeControl() },
  };

  private escapeControl(): HTMLElement | null {
    if (this.screens.town.isOpen()) return this.screens.town.backKey();
    if (this.modalOpen() || this.screens.journal.isOpen()) return this.screens.closeKey();
    if (this.pin.id !== null || this.utilityAim.selectedId !== null) return null;
    return this.hud.systemKey("menu");
  }

  private escape(): void {
    if (this.screens.town.isOpen()) this.screens.town.back();
    else if (this.modalOpen() || this.screens.journal.isOpen()) this.screens.closeAll(null);
    else if (this.pin.id !== null || this.utilityAim.selectedId !== null) this.unpin();
    else return this.menu.open();
    this.selectUtility(null);
  }

  unpin(): void {
    this.pin.clear();
  }

  private selectUtility(id: string | null): void {
    if (id !== null && this.modalOpen()) return;
    this.utilityAim.select(id);
    this.refreshUi();
  }

  private canOrder(): boolean { return !this.modalOpen() && playerCanAct(this.world); }

  private touchDown(e: PointerEvent): void {
    this.touchIntent(this.touch.down(e.pointerId, e.clientX, e.clientY, performance.now()));
    this.touchGhost();
  }

  private touchMove(e: PointerEvent): void {
    this.touchIntent(this.touch.move(e.pointerId, e.clientX, e.clientY));
    this.touchGhost();
  }

  private touchUp(e: PointerEvent): void {
    this.touchIntent(this.touch.up(e.pointerId));
    if (this.touchPreview === null) this.hoverGround = null;
  }

  private touchCancel(e: PointerEvent): void {
    this.touch.cancel(e.pointerId);
    if (this.touchPreview === null) this.hoverGround = null;
  }

  private touchGhost(): void {
    const finger = this.touch.holding();
    if (finger) this.hoverGround = this.groundFor(finger.x, finger.y);
  }

  private touchIntent(intent: TouchIntent | null): void {
    if (!intent) return;
    switch (intent.kind) {
      case "pan":
        return this.follow.pan(intent.dx, intent.dy);
      case "zoom":
        return this.rig.zoomByFactor(intent.factor);
      case "tap":
        return this.touchTap(intent.x, intent.y);
      case "hold":
        return this.touchTap(intent.x, intent.y);
    }
  }

  private touchTap(x: number, y: number): void {
    if (this.modalOpen()) return;
    const ground = this.rig.groundUnder(x, y, this.ground);
    const tap = touchTapAction({
      pinnedId: this.pin.id,
      previewScreen: this.touchPreview,
      previewAt: this.hoverGround,
      tapScreen: { x, y },
      hit: this.picker.action(x, y),
      ground,
      utilityPoint: this.canOrder() && this.utilityAim.pointPending(),
      pickRadius: PICK_PX,
    });
    if (tap.kind !== "preview") this.touchPreview = null;
    switch (tap.kind) {
      case "pin":
        swallowNextClick();
        return this.pin.click(tap.id);
      case "aim":
        return this.aimVehicle(tap.id);
      case "preview":
        this.touchPreview = { x, y };
        this.hoverGround = tap.at;
        return;
      case "place":
        this.hoverGround = null;
        this.utilityAim.click(tap.at);
        return;
      case "click":
        return this.onLeftClick(x, y);
    }
  }

  private onLeftClick(x: number, y: number): void {
    if (this.modalOpen()) return;
    const action = this.picker.action(x, y);
    if (action.kind === "vehicle") this.clickVehicle(action.id);
  }

  private inspected(): string | null { return this.pin.id ?? this.hovered; }

  private onInspectChange(): void {
    this.refreshInfo();
    this.refreshTargetMarkers();
  }

  private clickUtility(e: MouseEvent): boolean {
    if (this.modalOpen() || !playerCanAct(this.world)) return false;
    return this.utilityAim.click(this.rig.groundUnder(e.clientX, e.clientY, this.ground));
  }

  private clickVehicle(id: string): void {
    this.pin.click(id);
    this.aimVehicle(id);
  }

  private aimVehicle(id: string): void {
    if (this.selected.length === 0 || !this.canOrder()) return;
    this.aimVehicleNow(id);
  }

  private aimVehicleNow(id: string): void {
    if (this.selected.length === 0 || !this.canOrder()) return;
    const target = vehicleById(this.world, id);
    if (isPlayerTruck(this.world, target)) return;
    this.applyRefusable(() => toggleBodyAim(this.world, weaponsForClick(this.world, this.selected), target));
  }

  private applyRefusable(next: () => World): void {
    try {
      this.apply(next());
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      this.hud.refuse(refusalText(this.world, err.refusal));
    }
  }

  private canShowCombatVehicle(v: Vehicle): boolean {
    return this.isVehicleVisible(v) || this.world.events.some((e) => e.t === "shot" && e.shooter === this.world.player.vehicleId && e.target === v.id);
  }

  private lingers(v: Vehicle): boolean {
    const seen = this.lastSeen.get(v.id);
    return seen !== undefined && this.world.turn - seen <= TERRAIN.vision.lingerTurns;
  }

  private isVehicleVisible(v: Vehicle): boolean {
    if (isPlayerTruck(this.world, v)) return true;
    const f = this.frames[v.id];
    if (this.liveVisible && f) return this.liveVisible.has(tileOf(this.world, toMap(f.pos)));
    return playerSees(this.world, v.pos);
  }

  private pickVehicle(cx: number, cy: number): Vehicle | null {
    let best: Vehicle | null = null;
    let bestD = PICK_PX;
    for (const v of this.world.vehicles) {
      const f = this.frames[v.id];
      if (!f || !this.isVehicleVisible(v)) continue;
      const d = Math.min(...framePoints(f).map((p) => {
        const s = this.rig.screenOf(p);
        return Math.hypot(s.x - cx, s.y - cy);
      }));
      if (d < bestD) {
        best = v;
        bestD = d;
      }
    }
    return best;
  }

  private groundFor(x: number, y: number): Vec | null {
    const id = this.pickVehicle(x, y)?.id ?? null;
    return id || this.picker.overOwn(x, y) || this.modalOpen() ? null : this.rig.groundUnder(x, y, this.ground);
  }

  private onHover(e: MouseEvent): void {
    const id = this.pickVehicle(e.clientX, e.clientY)?.id ?? null;
    this.hoverGround = this.groundFor(e.clientX, e.clientY);
    this.hoverHold.move(id, this.hovered);
  }

  private setHovered(id: string | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    if (this.pin.id === null) this.onInspectChange();
  }

  endTurn(): Promise<void> {
    const from = this.world.turn;
    this.spacePaused = false;
    return new Promise((resolve) => this.turnWaiters.push({ from, resolve }));
  }

  private updateSighting(): void {
    const threats = threatsIn(this.world).filter((v) => this.isVehicleVisible(v)).map((v) => v.id);
    const { sighted } = this.hostileSighting.observe(this.world.turn, threats);
    this.screens.inventoryTime.closeOn(this.world, sighted || this.blockingModalOpen());
    this.sightingToSound ||= sighted;
    this.follow.noteDanger(threats.length > 0);
  }

  holdSaves(): void {
    this.saves.noteError();
  }

  private openLandingScreen(): void {
    const screen = landingScreen(this.world);
    if (screen?.kind === "loot") this.screens.inventory.openLoot(screen.id);
    if (screen?.kind === "look") this.screens.inventory.openLookedOver(this.world, screen.id);
  }

  private getUnstuckIfAllowed(): void {
    if (unstuckReason(this.world, this.screens.quest.isOpen())) return;
    this.getUnstuck();
  }

  private getUnstuck(): void {
    this.screens.closeAll(null);
    this.runRescue(getUnstuck);
  }

  private endRun(): void {
    if (this.modalOpen()) return;
    confirmEndRun(this.world).then((yes) => {
      if (yes) this.rescueCommand((w) => (canAbandonRun(w) ? abandonRun(w) : null));
    }, reportError);
  }

  private rescueCommand(fn: (w: World) => World | null): void {
    if (this.modalOpen()) return;
    this.runRescue(fn);
  }

  private sceneBusy(): boolean {
    return this.screens.quest.isOpen() || (this.world.player.call !== null && !this.callShown());
  }

  private runRescue(fn: (w: World) => World | null): void {
    const next = fn(this.world);
    if (!next) return this.refreshUi();
    this.apply(next);
    this.hud.pushEvents(next);
  }

  private playHorn(id: string, delayMs: number, label?: string): void {
    const v = vehicleById(this.world, id), f = this.frames[v.id] ?? restFrame(this.world, v);
    this.sound.honk({ x: f.pos.x, y: f.pos.y + GUN_HEIGHT, z: f.pos.z }, delayMs, v.chassisId, label);
  }

  private playPanelSounds(): void {
    const call = this.callShown();
    const cue = this.panels.change(this.screens.inventory.isOpen() || this.screens.blockingOpen() || call || this.menu.isOpen(), call);
    if (cue) this.sound.ui(cue);
  }

  private combatFogWorld(): World {
    const visible = new Set(this.world.player.visible);
    for (const v of [...this.world.vehicles, ...this.world.removed]) {
      if (this.canShowCombatVehicle(v)) visible.add(tileOf(this.world, v.pos));
    }
    return {
      ...this.world,
      player: {
        ...this.world.player,
        visible: [...visible].sort((a, b) => a - b),
      },
    };
  }

  private eventPoint = (id: string): V3 | null => combatEventPoint(this.world, this.frames, id, GUN_HEIGHT, v => this.canShowCombatVehicle(v));

  private combatHost(events: readonly GameEvent[] = this.world.events): CombatHost {
    const frames = Object.fromEntries(Object.entries(this.frames).map(([id, f]) => [id, [f]]));
    const poses = posesOf(this.world, frames, { moveMs: TURN_MS, stepMs: TURN_MS / TURN_STEPS, gunHeight: GUN_HEIGHT }, (v) => this.canShowCombatVehicle(v));
    return { world: { ...this.world, events: [...events] }, fx: this.fx, sound: this.sound, eventPoint: (id) => this.eventPoint(id), onBurst: (p) => this.craters.reveal(p), views: this.trucks.views, breakPart: (b, shooter) => this.playBreak(b, shooter), poses, startMs: 0, lineHooked: () => {} };
  }

  private playBreak(b: PartBreak, shooter: string | null): void {
    if (this.eventPoint(b.vehicle) === null) return;
    const p = playBreak(this.world, this.world, this.obstacles.parts, this.fx, this.trucks.views.get(b.vehicle), b);
    if (p) this.sound.event("part-broken", p, 0, 1, breakEmphasis(this.world, b.vehicle, shooter));
    playCookOff(this.combatHost(this.liveEvents), b);
  }

  private revealDueCall(): void {
    const due = this.reveal.due(performance.now());
    if (!due) return;
    this.hud.logHeld(this.world, due);
    this.uiStale = true;
  }

  private timePaused(): boolean {
    return this.spacePaused || this.reloading || this.holdsTime() || this.turnRefused() || this.death.isShown();
  }

  private holdsTime(): boolean {
    return this.timeHeld() || waitsOnPlayer(this.world);
  }

  private timeHeld(): boolean {
    return this.screens.inventoryTime.holds() || this.screens.blockingOpen() || this.menu.isOpen() || this.isEditingControl() || document.hidden || this.gpu.lost();
  }

  private dayClock(): number {
    return this.world.turn + this.live.stepFraction();
  }

  private tick(now: number): void {
    if (!import.meta.env.DEV) requestAnimationFrame((t) => this.tick(t));
    this.frame(now);
    this.drawFrame();
    if (import.meta.env.DEV) requestAnimationFrame((t) => this.tick(t));
  }

  private drawFrame(): void {
    this.shaders.render(this.timeHeld());
    this.hud.stepPortraits(!this.timePaused(), this.screens.inventory.isOpen());
  }

  startLive(): void {
    this.live.start();
    this.liveRunning = true;
    this.lastClock = this.dayClock();
  }

  private advanceLive(dt: number): number {
    if (!this.liveRunning) return 0;
    const news = timed("live-frame", () => this.live.frame(dt, this.liveKeys.stick(), this.timePaused()));
    this.world = this.live.world;
    if (news.worldChanged && news.boundaries === 0) this.uiStale = true;
    const clock = this.dayClock();
    const playMs = Math.max(0, clock - this.lastClock) * TURN_MS;
    this.lastClock = clock;
    this.playedMs += playMs;
    this.liveEvents = news.events;
    this.revealDueCall();
    this.playNews(news);
    if (news.boundaries > 0) this.landSecond();
    this.updateSighting();
    if (this.uiStale) timed("flush-ui", () => this.refreshUi());
    return playMs;
  }

  private frame(now: number): void {
    this.fx.beginFrame();
    now = Math.max(now, this.last);
    const dt = now - this.last;
    this.last = now;
    if (this.framesSeen++ > 0) this.pace.note(dt, now, this.renderer.info.programs?.length ?? 0);
    this.rig.readPlace();
    this.touchIntent(this.touch.tick(now));
    const playMs = timed("live", () => {
      const ms = this.advanceLive(dt);
      this.shade.advance();
      return ms;
    });
    const playDt = playMs / 1000;
    this.syncVehicles(playDt);
    this.obstacles.play(this.smashes(playDt), 1, this.world, this.frames, playDt);
    this.hud.showSpeed(this.liveKph(playDt));
    const truck = this.frames[playerVehicle(this.world).id].pos;
    const sightRadius = sightAround(this.sightLimit, this.streamer, this.world, truck);
    this.rig.leash(truck, sightRadius);
    this.follow.update(truck, null, dt, playMs);
    this.drawOverlays();
    this.hud.showRecenter(!this.follow.isFollowing());
    this.lightWorld(now, truck, playMs, dt);
    this.playPanelSounds();
    this.updateLoops(playDt);
    this.weather.sync(this.world, null);
    this.weather.advance(playMs);
    this.labels.update(this.world, this.rig, this.sightLimit);
    for (const scope of this.scopes) scope.update(this.rig.camera, sunCasters(this.sun));
  }

  private lightWorld(now: number, truck: V3, playMs: number, dt: number): void {
    const clock = this.dayClock();
    const daylight = daylightAt(clock);
    lightScene(this.sun, this.sky, this.rig.focus(), daylight, this.rig.groundReach(), daylightAt(this.world.turn));
    this.scene.background = this.sightLimit.fadeTo(backdropAt(daylight));
    this.craters.graffiti.light(daylight.sunIntensity);
    this.fx.light({ sun: this.sun, sky: this.sky });
    CLOUD_SHADOWS.sync(this.world, clock, playMs);
    this.vehicleLights.sync(this.world, this.frames, clock, (pos) => this.sightLimit.reaches(pos), truck);
    this.siteLights.sync(!sunAt(this.world.turn), clock, this.rig.camera, (pos) => this.sightLimit.reaches(pos), this.rig.focus(), now, this.world);
    Object.assign(this.stormTint.style, stormTintStyle(stormShare(playerVehicle(this.world))));
    this.fx.tick(playMs, dt, this.world, playMs);
  }

  private liveKph(playDt: number): number | null {
    const speed = this.driveSpeed(playerVehicle(this.world).id, playDt);
    return speed === null ? null : kph((speed * PHYSICS.turnSeconds) / PHYSICS.metersPerTile);
  }

  firstFrame(): FirstFrameHost {
    return { upload: (texture) => this.renderer.initTexture(texture), compile: () => void this.renderer.compile(this.scene, this.rig.camera), fillGroundCache: () => { this.frame((this.last = performance.now())); this.shaders.fillGroundCache(); }, drawFirstFrame: () => this.tick((this.last = performance.now())) };
  }

  private syncMinimap(): void {
    const on = this.minimapWanted();
    if (on && !this.minimap) {
      this.minimap = new Minimap(() => this.openMap());
    } else if (!on && this.minimap) {
      this.minimap.dispose();
      this.minimap = null;
    }
  }

  private openMap(): void {
    this.screens.openCharacter("map");
  }

  private updateLiveVision(sight: LiveSight): void {
    const k = sight.tiles.length - 1;
    const f = this.frames[playerVehicle(this.world).id];
    if (k < 0 || !f) return;
    for (const tiles of sight.tiles) for (const t of tiles) this.liveExplored[t] = 1;
    this.liveVisible = new Set(sight.tiles[k]);
    const player = { ...this.world.player, visible: sight.tiles[k], explored: this.liveExplored };
    timed("fog", () => this.fog.updateSight({ ...this.world, player }, sight.props[k]));
    timed("minimap", () => this.minimap?.update({ ...this.world, player }, { pos: toMap(f.pos), heading: playerVehicle(this.world).heading }));
  }

  private syncVehicles(playDt: number): void {
    const glass = daylightAt(this.dayClock()).glass;
    const now = performance.now();
    this.radioLights.note(this.world, now, this.callShown());
    const hidden: Vehicle[] = [];
    this.previousFrames = this.frames;
    this.frames = { ...this.frames };
    for (const [i, v] of this.world.vehicles.entries()) {
      this.pin.note(v, i < this.world.vehicles.length);
      const f = this.live.frameOf(v.id) ?? restFrame(this.world, v);
      this.frames[v.id] = f;
      const seen = this.isVehicleVisible(v);
      if (seen) this.lastSeen.set(v.id, this.world.turn);
      const look = this.lookOf(v, f, seen);
      if (!look) { hidden.push(v); continue; }
      const view = this.trucks.viewOf(v.id, v, seen, this.world.player.paint);
      if (!view) continue;
      view.lamps(vehicleLampsOn(this.world, v, this.dayClock()));
      view.radio(this.radioLights.lit(v.id, now));
      view.outline(look === "dark");
      view.windows(glass);
      view.pose(f, playDt);
      view.aim((partId) => this.turretAim(v.id, v.weaponOrders, f, partId));
      this.truckFx.emit(this.world, v, f, playDt > 0, playDt, seen);
    }
    this.pin.settle();
    this.trucks.park(this.world, hidden);
    this.trucks.prune(now, this.world.events);
  }

  private lookOf(v: Vehicle, f: VehicleFrame, seen: boolean): "full" | "dark" | null {
    if (seen || this.lingers(v)) return "full";
    return vehicleLampsOn(this.world, v, this.dayClock()) && this.sightLimit.reaches(f.pos) ? "dark" : null;
  }

  private turretAim(vehicleId: string, orders: Vehicle["weaponOrders"], f: VehicleFrame, partId: string): number | null {
    const target = this.frames[aimedTarget(this.shotAims, vehicleId, orders, partId) ?? ""];
    return target
      ? Math.atan2(target.pos.z - f.pos.z, target.pos.x - f.pos.x)
      : null;
  }

  private smashes(playDt: number): { result: { breaks: Break[]; frames: Record<string, VehicleFrame[]> } } | null {
    if (playDt <= 0) return null;
    const frames: Record<string, VehicleFrame[]> = {};
    for (const b of this.liveBreaks) frames[b.vehicle] ??= this.breakFrames(b.vehicle, playDt);
    return { result: { breaks: this.liveBreaks.map((b) => ({ ...b, step: 1 })), frames } };
  }

  private breakFrames(id: string, playDt: number): VehicleFrame[] {
    const now = this.frames[id];
    const was = this.previousFrames[id] ?? now;
    const k = 1 / PHYSICS.stepsPerSecond / playDt;
    const pos = { x: was.pos.x + (now.pos.x - was.pos.x) * k, y: was.pos.y + (now.pos.y - was.pos.y) * k, z: was.pos.z + (now.pos.z - was.pos.z) * k };
    return [was, { ...was, pos }];
  }

  private playNews(news: LiveFrameNews): void {
    this.liveBreaks = news.breaks;
    if (news.sight) this.updateLiveVision(news.sight);
    this.playShots(news);
    this.playImpacts(news);
    this.playEvents(news.events, news.destroyed);
  }

  private playShots(news: LiveFrameNews): void {
    if (news.records.length + news.destroyed.length + news.events.length === 0) return;
    const aimed = news.records.flatMap((r) => (r.event ? [r.event] : []));
    for (const [gun, target] of shotAimsOf([...news.events, ...aimed])) this.shotAims.set(gun, target);
    const cues = new BreakCues([...news.events]);
    const host = this.combatHost(news.events);
    playLiveRecords(host, news.records, news.destroyed, cues);
    for (const b of cues.rest()) this.playBreak(b, null);
    for (const id of news.destroyed) this.blasted.add(id);
    this.scoreShots(aimed);
  }

  private scoreShots(shots: readonly GameEvent[]): void {
    const me = this.world.player.vehicleId;
    for (const e of shots) {
      const pick = scoreEventOf(e, me);
      if (pick) this.sound.scoreEvent(pick.kind, 0);
    }
  }

  private playImpacts(news: LiveFrameNews): void {
    const crashes = [...news.crashes, ...news.breaks.map((b) => ({ a: b.vehicle, b: b.prop, impact: b.impact }))];
    if (crashes.length === 0 && news.events.length === 0) return;
    const host = this.combatHost(news.events);
    playLiveCrashes(host, crashes, news.events);
    playUtilitySounds(host, "start");
    playUtilitySounds(host, "end");
  }

  private playEvents(events: readonly GameEvent[], destroyed: readonly string[]): void {
    if (events.length === 0) return;
    const me = this.world.player.vehicleId;
    const radio = events.filter((e) => radioSpeakers([e], me).length > 0);
    this.radioLines.push(...radio);
    this.hud.logHeld(this.world, events.filter((e) => !radio.includes(e)));
    for (const e of events) this.playEventCue(e, me, destroyed);
  }

  private playEventCue(e: GameEvent, me: string, destroyed: readonly string[]): void {
    if (e.t === "roadHorn") return this.playRoadHorn(e);
    if (e.t === "destroyed") this.blastUntimed(e.vehicle, destroyed);
    if (e.t === "shot") return;
    const pick = scoreEventOf(e, me);
    if (pick) this.sound.scoreEvent(pick.kind, 0);
  }

  private blastUntimed(id: string, destroyed: readonly string[]): void {
    if (this.blasted.has(id) || destroyed.includes(id)) return;
    this.blasted.add(id);
    const p = this.eventPoint(id);
    if (!p) return;
    this.fx.explode(p);
    this.sound.event("explosion", p, 0, 1, ACCENT);
  }

  private playRoadHorn(e: Extract<GameEvent, { t: "roadHorn" }>): void {
    const honker = this.world.vehicles.find((v) => v.id === e.vehicle);
    if (!honker || !hearsHorn(playerVehicle(this.world), honker)) return;
    this.playHorn(honker.id, 0, `${e.cause} ${e.vehicle}`);
  }

  private landSecond(): void {
    this.liveVisible = null;
    this.liveExplored = this.world.player.explored.slice();
    this.shotAims.clear();
    if (this.saves.changeMapIfMoved(this.world)) {
      this.reloading = true;
      return;
    }
    const world = this.world;
    this.saves.logWorld(world);
    timed("fog", () => this.fog.update(this.combatFogWorld(), playerSeenPropTiles(world)));
    this.craters.revealAll(world.turn);
    this.strain = this.engineStrain.next(world.turn, engineOverheating(world));
    for (const cue of this.turnCues.after(world)) this.sound.ui(cue);
    this.landRadio();
    this.openLandingScreen();
    this.saves.afterTurn(world);
    this.saves.beginTurn();
    this.hud.flushHorn();
    this.shade.update(world);
    this.settleTurnWaiters(world.turn);
    this.refreshUi();
  }

  private landRadio(): void {
    const shown = this.reveal.landed({ ...this.world, events: this.radioLines });
    this.radioLines = [];
    this.hud.pushEvents(this.world, shown);
    this.reveal.ended(performance.now());
  }

  private settleTurnWaiters(turn: number): void {
    const due = this.turnWaiters.filter((w) => turn > w.from);
    this.turnWaiters = this.turnWaiters.filter((w) => !due.includes(w));
    for (const w of due) w.resolve();
  }

  private driveSpeed(id: string, playDt: number): number | null {
    const was = this.previousFrames[id]?.pos;
    const now = this.frames[id]?.pos;
    if (!was || !now || !(playDt > 0)) return null;
    const measured = Math.hypot(now.x - was.x, now.z - was.z) / playDt;
    const share = 1 - Math.exp(-playDt / SPEED_SMOOTH_S);
    this.smoothSpeed += (measured - this.smoothSpeed) * share;
    return this.smoothSpeed;
  }

  private playDriveSound(playDt: number): void {
    const me = playerVehicle(this.world);
    const speed = playDt > 0 ? this.smoothSpeed : 0;
    const glide = engineGlide(speed, speed, 1, MIX, inOverdrive(this.world, me));
    const running = glide && !isStranded(this.world, me) && !isTowed(this.world) ? glide : null;
    this.loops.drive(running, me.chassisId, this.strain);
    this.loops.engineAt(1);
  }

  private updateLoops(playDt: number): void {
    const me = playerVehicle(this.world);
    const at = this.frames[me.id] ? toMap(this.frames[me.id].pos) : me.pos;
    this.loops.update({ stormShare: stormShare(me), inCombat: inCombat(this.world, me), inQuest: this.screens.quest.isOpen(), place: musicPlaceAt(this.world.terrain, at) });
    this.playDriveSound(playDt);
    if (this.sightingToSound) this.sound.scoreEvent("sighted", 0);
    this.sightingToSound = false;
  }

  private drawOverlays(): void {
    const hide = this.modalOpen();
    this.rescueAreas.show(this.world, { width: window.innerWidth, height: window.innerHeight });
    this.weaponRange.root.visible = false;
    this.hoverArcs.follow(this.world, this.inspected(), this.frames, hide);
    this.markers.place(this.frames, hide, this.modalOpen());
    this.placeHitCard();
    this.pickRing.follow(this.world, this.hovered, this.frames, hide);
    this.contacts.update(this.world.terrain, this.world.player.contacts, playerVehicle(this.world).pos, this.world.turn, performance.now());
    this.clouds.update(this.world, this.trucks.views, this.playedMs, null, this.rig.camera, this.fx.cards);
    this.utilityAim.draw(this.world, this.world.terrain, this.hoverGround, hide || !playerCanAct(this.world));
    const meFrame = this.frames[playerVehicle(this.world).id];
    const listener = meFrame ? toMap(meFrame.pos) : playerVehicle(this.world).pos;
    this.soundRing.update(this.world.terrain, this.world.player.contacts, listener, this.world.turn, performance.now());
    this.beaconPulse.update(this.world.terrain, this.world.player.beacon, listener, performance.now());
    if (!hide) this.showWeaponRange();
  }

  private showWeaponRange(): void {
    const me = playerVehicle(this.world);
    const selected = vehicleStats(this.world, me).weapons.filter((m) => this.selected.includes(m.part.id));
    this.weaponRange.set(this.world.terrain, vehicleOrigins(me), selected);
  }
}
