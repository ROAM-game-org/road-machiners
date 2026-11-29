import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraRig, KeyPan, TruckFollow, ViewYaw, VIEW_METERS, ZOOM, leadAim, type LeadAim } from './camera';
import { PHYSICS } from '../../data/physics';
import { DEFAULT_ZOOM, TURNING_VIEW, VIEW } from '../../data/view';
import { daylightAt, lightScene, sunLight } from './daylight';

const S = PHYSICS.metersPerTile;
const EAST: LeadAim = { kind: 'along', heading: 0 };
const CENTER: LeadAim = { kind: 'center' };

function rigAt(): CameraRig {
  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as HTMLElement;
  return new CameraRig(container);
}

describe('camera resize', () => {
  it.each([[1280, 0], [0, 0], [0, 720]])('keeps screen points finite and unchanged at %i x %i', (w, h) => {
    const size = { w: 1280, h: 720 };
    const container = {
      get clientWidth() { return size.w; },
      get clientHeight() { return size.h; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    } as HTMLElement;
    const rig = new CameraRig(container);
    rig.tick(0);
    const point = { x: 5, y: 0, z: 3 };
    const before = rig.screenOf(point);
    size.w = w;
    size.h = h;
    rig.resize();
    rig.tick(0);
    const after = rig.screenOf(point);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });
});

describe('camera input from the browser', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([Number.NaN, 0, -1, Number.POSITIVE_INFINITY])('ignores a zoom factor of %s and keeps lighting the scene', (factor) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rig = rigAt();
    rig.tick(0);
    const point = { x: 5, y: 0, z: 3 };
    const reach = rig.groundReach();
    const before = rig.screenOf(point);
    rig.zoomByFactor(factor);
    rig.zoomBy(Number.NaN);
    rig.tick(0);
    expect(rig.groundReach()).toBe(reach);
    expect(rig.screenOf(point)).toEqual(before);
    expect(() => lightScene(sunLight(), new THREE.HemisphereLight(), rig.focus(), daylightAt(0), rig.groundReach())).not.toThrow();
  });

  it('ignores a pan with a bad number', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rig = rigAt();
    const before = { ...rig.focus() };
    rig.panBy(Number.NaN, 0);
    rig.panBy(0, Number.POSITIVE_INFINITY);
    expect(rig.focus()).toEqual(before);
  });

  it('ignores a pan while the view has no width', () => {
    const size = { w: 1280 };
    const rig = new CameraRig({
      get clientWidth() { return size.w; },
      clientHeight: 720,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    } as HTMLElement);
    const before = { ...rig.focus() };
    size.w = 0;
    rig.panBy(10, 0);
    expect(rig.focus()).toEqual(before);
  });

  it('warns once per rig', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rig = rigAt();
    rig.zoomByFactor(Number.NaN);
    rig.zoomByFactor(Number.NaN);
    rig.panBy(Number.NaN, 0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('camera picking', () => {
  it('hits the vehicle model but not nearby ground inside the old click radius', () => {
    const container = {
      clientWidth: 1280,
      clientHeight: 720,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    } as HTMLElement;
    const rig = new CameraRig(container);
    rig.tick(0);
    const model = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    model.updateMatrixWorld(true);
    const center = rig.screenOf({ x: 0, y: 0, z: 0 });

    expect(rig.hitDistance(center.x, center.y, model)).not.toBeNull();
    expect(rig.hitDistance(center.x + 25, center.y, model)).toBeNull();
  });

  it('hits the end of a long model past the old radius at zoom 4', () => {
    const rig = rigAt();
    rig.setZoom(4);
    rig.tick(0);
    const model = new THREE.Mesh(new THREE.BoxGeometry(6, 2, 2));
    model.updateMatrixWorld(true);
    const center = rig.screenOf({ x: 0, y: 0, z: 0 });
    const end = rig.screenOf({ x: 2.8, y: 0, z: 0 });
    const past = rig.screenOf({ x: 3, y: 0, z: 0 });

    expect(Math.hypot(end.x - center.x, end.y - center.y)).toBeGreaterThan(30);
    expect(rig.hitDistance(end.x, end.y, model)).not.toBeNull();
    expect(rig.hitDistance(past.x + 150, past.y, model)).toBeNull();
  });

  it('ignores a box in front and orders two boxes along one ray by distance', () => {
    const rig = rigAt();
    rig.tick(0);
    const far = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    const near = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    const toCamera = rig.camera.position.clone().normalize().multiplyScalar(6);
    near.position.copy(toCamera);
    far.updateMatrixWorld(true);
    near.updateMatrixWorld(true);
    const center = rig.screenOf({ x: 0, y: 0, z: 0 });

    const farDistance = rig.hitDistance(center.x, center.y, far);
    const nearDistance = rig.hitDistance(center.x, center.y, near);
    expect(farDistance).not.toBeNull();
    expect(nearDistance).not.toBeNull();
    expect(nearDistance!).toBeLessThan(farDistance!);
  });
});

describe('camera pan', () => {
  it('moves ground content with the drag on both screen axes', () => {
    const container = {
      clientWidth: 1280,
      clientHeight: 720,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    } as HTMLElement;
    const rig = new CameraRig(container);
    rig.tick(0);
    const before = rig.screenOf({ x: 0, y: 0, z: 0 });
    rig.panBy(10, 20);
    rig.tick(0);
    const after = rig.screenOf({ x: 0, y: 0, z: 0 });

    expect(after.x).toBeGreaterThan(before.x);
    expect(after.y).toBeGreaterThan(before.y);
  });
});

describe('camera leash', () => {
  it('stops a pan at the leash radius', () => {
    const container = {
      clientWidth: 1280,
      clientHeight: 720,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    } as HTMLElement;
    const rig = new CameraRig(container);
    rig.tick(0);
    rig.leash({ x: 0, y: 0, z: 0 }, 50);

    rig.panBy(5, 0);
    const small = rig.focus();
    for (let i = 0; i < 100; i++) rig.panBy(400, 300);
    const far = rig.focus();

    expect(Math.hypot(small.x, small.z)).toBeLessThan(50);
    expect(Math.hypot(far.x, far.z)).toBeCloseTo(50, 6);
  });

  it('rejects a radius that is not a finite positive number', () => {
    const container = { clientWidth: 1280, clientHeight: 720 } as HTMLElement;
    const rig = new CameraRig(container);
    expect(() => rig.leash({ x: 0, y: 0, z: 0 }, -1)).toThrow();
  });
});

describe('camera lead', () => {
  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as HTMLElement;

  it('puts a followed truck halfway to the screen edge behind it', () => {
    for (const heading of [0, Math.PI / 2, Math.PI, -Math.PI / 4, 2]) {
      const rig = new CameraRig(container);
      rig.follow({ x: 0, y: 0, z: 0 }, heading);
      rig.tick(Number.POSITIVE_INFINITY);
      const truck = rig.screenOf({ x: 0, y: 0, z: 0 });
      const ahead = rig.screenOf({ x: Math.cos(heading), y: 0, z: Math.sin(heading) });
      const dx = ahead.x - truck.x;
      const dy = ahead.y - truck.y;
      const ox = truck.x - 640;
      const oy = truck.y - 360;
      expect(ox * dx + oy * dy).toBeLessThan(0);
      expect(Math.abs(ox * dy - oy * dx)).toBeLessThan(1e-6 * Math.hypot(ox, oy) * Math.hypot(dx, dy) + 1e-3);
      const toEdge = Math.min(640 / Math.abs(ox || 1e-9), 360 / Math.abs(oy || 1e-9));
      expect(toEdge).toBeCloseTo(2, 3);
    }
  });

  it('centers the truck without a heading', () => {
    const rig = new CameraRig(container);
    rig.follow({ x: 5, y: 0, z: 7 });
    rig.tick(Number.POSITIVE_INFINITY);
    const truck = rig.screenOf({ x: 5, y: 0, z: 7 });
    expect(truck.x).toBeCloseTo(640, 3);
    expect(truck.y).toBeCloseTo(360, 3);
  });
});

describe('camera lead hold', () => {
  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as HTMLElement;

  it('keeps the current shift when the lead is held', () => {
    const rig = new CameraRig(container);
    rig.follow({ x: 0, y: 0, z: 0 }, 0);
    rig.tick(Number.POSITIVE_INFINITY);
    const shifted = rig.focus();

    rig.follow({ x: 0, y: 0, z: 0 }, Math.PI, false);
    rig.tick(10_000);
    const held = rig.focus();

    expect(held.x).toBeCloseTo(shifted.x, 3);
    expect(held.z).toBeCloseTo(shifted.z, 3);
  });
});

describe('camera view exit', () => {
  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as HTMLElement;

  it('reports a point that moves out of the view', () => {
    const rig = new CameraRig(container);
    rig.tick(0);
    expect(rig.pointLeftView({ x: 0, y: 0, z: 0 })).toBe(false);

    const far = { x: 500, y: 0, z: -500 };
    expect(rig.pointLeftView(far)).toBe(true);
    expect(rig.pointLeftView(far)).toBe(false);
  });

  it('ignores a point that a pan moves out of the view', () => {
    const rig = new CameraRig(container);
    rig.tick(0);
    const truck = { x: 0, y: 0, z: 0 };
    rig.pointLeftView(truck);

    rig.panBy(2000, 0);
    rig.tick(0);

    expect(rig.pointLeftView(truck)).toBe(false);
  });

  it('ignores a point that a zoom moves out of the view', () => {
    const rig = new CameraRig(container);
    rig.follow({ x: 0, y: 0, z: 0 });
    rig.tick(Number.POSITIVE_INFINITY);
    rig.follow(null);
    const edge = { x: 20, y: 0, z: -20 };
    rig.pointLeftView(edge);

    rig.zoomBy(-2000);
    rig.tick(0);

    expect(rig.pointLeftView(edge)).toBe(false);
  });
});

describe('truck follow', () => {
  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as HTMLElement;
  const truck = { x: 0, y: 0, z: 0 };

  function pointer(type: string, button: number, x: number, y: number): Event {
    return Object.assign(new Event(type), { button, clientX: x, clientY: y });
  }

  function setup(): { follow: TruckFollow; canvas: EventTarget } {
    vi.stubGlobal('window', new EventTarget());
    const canvas = new EventTarget();
    const rig = new CameraRig(container);
    const follow = new TruckFollow(rig, new KeyPan(() => false), canvas as HTMLElement);
    follow.update({ pos: truck, heading: 0 }, CENTER, 0, 0, 'isometric');
    return { follow, canvas };
  }

  function drag(canvas: EventTarget): void {
    canvas.dispatchEvent(pointer('pointerdown', 2, 0, 0));
    window.dispatchEvent(pointer('pointermove', 2, 50, 0));
    window.dispatchEvent(pointer('pointerup', 2, 50, 0));
  }

  afterEach(() => vi.unstubAllGlobals());

  it('stops following on a right drag and keeps the pan through later frames', () => {
    const { follow, canvas } = setup();

    drag(canvas);
    for (let i = 0; i < 10; i++) follow.update({ pos: truck, heading: 0 }, CENTER, 100, 100, 'isometric');

    expect(follow.isFollowing()).toBe(false);
  });

  it('follows again when a hostile first comes into sight', () => {
    const { follow, canvas } = setup();
    drag(canvas);

    follow.noteDanger(true);

    expect(follow.isFollowing()).toBe(true);
  });

  it('keeps a pan while the same hostile stays in sight', () => {
    const { follow, canvas } = setup();
    follow.noteDanger(true);
    drag(canvas);

    follow.noteDanger(true);

    expect(follow.isFollowing()).toBe(false);
  });

  it('follows again when the truck drives out of view', () => {
    const { follow, canvas } = setup();
    drag(canvas);
    follow.update({ pos: truck, heading: 0 }, CENTER, 16, 16, 'isometric');

    follow.update({ pos: { x: 500, y: 0, z: -500 }, heading: 0 }, CENTER, 16, 16, 'isometric');

    expect(follow.isFollowing()).toBe(true);
  });
});

describe('truck follow while planning', () => {
  const container = {
    clientWidth: 1280,
    clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as HTMLElement;

  function setup(): { follow: TruckFollow; rig: CameraRig } {
    vi.stubGlobal('window', new EventTarget());
    const rig = new CameraRig(container);
    const follow = new TruckFollow(rig, new KeyPan(() => false), new EventTarget() as HTMLElement);
    return { follow, rig };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('brings the view to the truck at boot', () => {
    const { follow, rig } = setup();

    follow.update({ pos: { x: 10, y: 0, z: 10 }, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, 0, 'isometric');

    expect(rig.focus().x).toBeCloseTo(10, 3);
  });

  it('holds the view still after a turn while the view still lags the truck', () => {
    const { follow, rig } = setup();
    follow.update({ pos: { x: 0, y: 0, z: 0 }, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 'isometric');
    follow.update({ pos: { x: 10, y: 0, z: 0 }, heading: 0 }, CENTER, 100, 100, 'isometric');
    const lagging = rig.focus();

    follow.update({ pos: { x: 10, y: 0, z: 0 }, heading: 0 }, CENTER, 5000, 0, 'isometric');

    expect(rig.focus().x).toBeCloseTo(lagging.x, 6);
    expect(lagging.x).toBeLessThan(10);
  });

  it('keeps closing the lag on world time as the world slows after a turn, instead of halting in one frame', () => {
    const { follow, rig } = setup();
    follow.update({ pos: { x: 0, y: 0, z: 0 }, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 'isometric');
    follow.update({ pos: { x: 10, y: 0, z: 0 }, heading: 0 }, CENTER, 100, 100, 'isometric');
    const steps = [12, 8, 4, 1, 0].map((worldMs) => {
      const from = rig.focus().x;
      follow.update({ pos: { x: 10, y: 0, z: 0 }, heading: 0 }, CENTER, 16, worldMs, 'isometric');
      return rig.focus().x - from;
    });
    steps.slice(0, 4).forEach((step) => expect(step).toBeGreaterThan(0));
    steps.slice(1).forEach((step, i) => expect(step).toBeLessThan(steps[i]));
    expect(steps[4]).toBe(0);
  });

  it('brings the view to the truck on recenter while planning', () => {
    const { follow, rig } = setup();
    follow.update({ pos: { x: 0, y: 0, z: 0 }, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 'isometric');
    follow.update({ pos: { x: 10, y: 0, z: 0 }, heading: 0 }, CENTER, 100, 100, 'isometric');

    follow.recenter();
    follow.update({ pos: { x: 10, y: 0, z: 0 }, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, 0, 'isometric');

    expect(rig.focus().x).toBeCloseTo(10, 3);
  });

  const truck = { x: 0, y: 0, z: 0 };

  function driveWithLead(): { follow: TruckFollow; rig: CameraRig } {
    const made = setup();
    made.follow.update({ pos: truck, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 'isometric');
    for (let i = 0; i < 300; i++) made.follow.update({ pos: truck, heading: 0 }, EAST, 100, 100, 'isometric');
    return made;
  }

  function offsetFromCenter(rig: CameraRig): number {
    const at = rig.screenOf(truck);
    return Math.hypot(at.x - 640, at.y - 360);
  }

  it('puts the truck at the screen center on recenter after a drive with a lead', () => {
    const { follow, rig } = driveWithLead();
    follow.pan(300, 200);

    follow.recenter();
    follow.update({ pos: truck, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, 0, 'isometric');

    expect(offsetFromCenter(rig)).toBeLessThan(1);
  });

  it('eases to the center during a turn, then the lead grows back', () => {
    const { follow, rig } = driveWithLead();
    const old = offsetFromCenter(rig);

    follow.recenter();
    for (let i = 0; i < 60; i++) follow.update({ pos: truck, heading: 0 }, EAST, 16, 16, 'isometric');
    expect(offsetFromCenter(rig)).toBeLessThan(old * 0.35);

    for (let i = 0; i < 200; i++) follow.update({ pos: truck, heading: 0 }, EAST, 100, 100, 'isometric');
    expect(offsetFromCenter(rig)).toBeGreaterThan(old * 0.95);
  });

  it('keeps the lead when a hostile first comes into sight', () => {
    const { follow, rig } = driveWithLead();
    const old = offsetFromCenter(rig);
    follow.pan(300, 200);

    follow.noteDanger(true);
    for (let i = 0; i < 300; i++) follow.update({ pos: truck, heading: 0 }, EAST, 100, 100, 'isometric');

    expect(offsetFromCenter(rig)).toBeCloseTo(old, 0);
  });

  it('leads along the motion, not toward a far point, at 80 degrees off', () => {
    const { follow, rig } = setup();
    const heading = (80 * Math.PI) / 180;
    follow.update({ pos: truck, heading: 0 }, CENTER, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 'isometric');
    for (let i = 0; i < 300; i++) follow.update({ pos: truck, heading: 0 }, { kind: 'along', heading }, 100, 100, 'isometric');
    const at = rig.screenOf(truck);
    const ahead = rig.screenOf({ x: Math.cos(heading), y: 0, z: Math.sin(heading) });
    const towardCenter = (ahead.x - at.x) * (640 - at.x) + (ahead.y - at.y) * (360 - at.y);
    expect(towardCenter).toBeGreaterThan(0);
    expect(offsetFromCenter(rig)).toBeGreaterThan(50);
  });

  it('keeps the lead while held for a long time', () => {
    const { follow, rig } = driveWithLead();
    const old = rig.focus();
    for (let i = 0; i < 100; i++) follow.update({ pos: truck, heading: 0 }, { kind: 'hold' }, 100, 100, 'isometric');
    expect(rig.focus().x).toBeCloseTo(old.x, 2);
    expect(rig.focus().z).toBeCloseTo(old.z, 2);
  });

  it('eases to the center with no order', () => {
    const { follow, rig } = driveWithLead();
    for (let i = 0; i < 300; i++) follow.update({ pos: truck, heading: 0 }, CENTER, 100, 100, 'isometric');
    expect(offsetFromCenter(rig)).toBeLessThan(1);
  });

  it('grows the lead back along the motion after a recenter', () => {
    const { follow, rig } = driveWithLead();
    const old = offsetFromCenter(rig);
    follow.recenter();
    for (let i = 0; i < 300; i++) follow.update({ pos: truck, heading: 0 }, EAST, 100, 100, 'isometric');
    expect(offsetFromCenter(rig)).toBeGreaterThan(old * 0.95);
  });
});

describe('leadAim', () => {
  it.each([
    [false, true, 1, { kind: 'center' }],
    [true, false, 1, { kind: 'center' }],
    [true, true, 1, { kind: 'along', heading: 1 }],
    [true, true, null, { kind: 'hold' }],
  ])('auto %s, order %s, heading %s', (auto, onOrder, heading, expected) => {
    expect(leadAim(auto, onOrder, heading)).toEqual(expected);
  });
});

describe('camera view box', () => {
  it.each([[1280, 720], [390, 664]])('round-trips a ground point through screenOf and groundUnder in a %i x %i view', (w, h) => {
    const view = { clientWidth: w, clientHeight: h, getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }) } as HTMLElement;
    const rig = new CameraRig(view);
    rig.tick(0);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2));
    ground.updateMatrixWorld(true);
    const point = { x: 4, y: 0, z: 6 };
    const screen = rig.screenOf(point);
    const hit = rig.groundUnder(screen.x, screen.y, ground)!;
    expect(hit.x).toBeCloseTo(point.x / S, 1);
    expect(hit.y).toBeCloseTo(point.z / S, 1);
  });
});

describe('camera orientation', () => {
  it('draws the compass north straight up the screen', () => {
    const rig = rigAt();
    rig.tick(0);
    const step = 10 * Math.hypot(VIEW.screenUp.x, VIEW.screenUp.y);
    const origin = rig.screenOf({ x: 0, y: 0, z: 0 });
    const north = rig.screenOf({ x: (VIEW.screenUp.x / Math.hypot(VIEW.screenUp.x, VIEW.screenUp.y)) * step, y: 0, z: (VIEW.screenUp.y / Math.hypot(VIEW.screenUp.x, VIEW.screenUp.y)) * step });
    expect(north.x).toBeCloseTo(origin.x);
    expect(north.y).toBeLessThan(origin.y);
  });

  it('keeps the camera offset direction', () => {
    const rig = rigAt();
    rig.tick(0);
    const offset = rig.camera.position.clone().sub(new THREE.Vector3(0, 0, 0)).normalize();
    const expected = new THREE.Vector3(1, 0.816, 1).normalize();
    expect(offset.distanceTo(expected)).toBeLessThan(0.05);
  });
});

describe('camera default zoom', () => {
  const spread = (rig: CameraRig) => {
    rig.tick(0);
    const a = rig.screenOf({ x: 0, y: 0, z: 0 });
    const b = rig.screenOf({ x: 10, y: 0, z: 0 });
    return Math.hypot(b.x - a.x, b.y - a.y);
  };

  it('keeps the default inside the zoom limits', () => {
    expect(DEFAULT_ZOOM).toBeGreaterThanOrEqual(ZOOM.min);
    expect(DEFAULT_ZOOM).toBeLessThanOrEqual(ZOOM.max);
  });

  it('opens 15 percent closer than zoom 1', () => {
    const unit = rigAt();
    unit.setZoom(1);
    expect(spread(rigAt()) / spread(unit)).toBeCloseTo(DEFAULT_ZOOM);
  });

  it('reaches both zoom limits from the default', () => {
    const out = rigAt();
    out.zoomBy(100000);
    const min = rigAt();
    min.setZoom(ZOOM.min);
    const inward = rigAt();
    inward.zoomBy(-100000);
    const max = rigAt();
    max.setZoom(ZOOM.max);
    expect(spread(out)).toBeCloseTo(spread(min));
    expect(spread(inward)).toBeCloseTo(spread(max));
  });
});

describe('camera canvas rect', () => {
  function countedRig() {
    const reads = { count: 0 };
    const box = { left: 0, top: 0, width: 1280, height: 720 };
    const container = {
      clientWidth: 1280,
      clientHeight: 720,
      getBoundingClientRect: () => {
        reads.count++;
        return { ...box };
      },
    } as HTMLElement;
    return { rig: new CameraRig(container), reads, box };
  }

  it('reads the rect once per frame however many points it places', () => {
    const { rig, reads } = countedRig();
    rig.tick(0);
    const before = reads.count;

    for (let i = 0; i < 20; i++) rig.screenOf({ x: i, y: 0, z: 0 });

    expect(reads.count - before).toBe(1);
  });

  it('follows a moved canvas after the next frame start or resize', () => {
    const { rig, box } = countedRig();
    rig.tick(0);
    const at = rig.screenOf({ x: 0, y: 0, z: 0 });

    box.left = 100;
    rig.readPlace();
    expect(rig.screenOf({ x: 0, y: 0, z: 0 }).x).toBeCloseTo(at.x + 100);
    box.left = 200;
    rig.resize();
    expect(rig.screenOf({ x: 0, y: 0, z: 0 }).x).toBeCloseTo(at.x + 200);
  });
});

describe('followed truck stays in frame', () => {
  const size = { w: 1280, h: 720 };
  const container = {
    get clientWidth() { return size.w; },
    get clientHeight() { return size.h; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: size.w, height: size.h }),
  } as HTMLElement;
  const origin = { x: 0, y: 0, z: 0 };

  function settled(): { rig: CameraRig; follow: TruckFollow } {
    size.w = 1280;
    size.h = 720;
    vi.stubGlobal('window', new EventTarget());
    const rig = new CameraRig(container);
    const follow = new TruckFollow(rig, new KeyPan(() => false), new EventTarget() as HTMLElement);
    for (let i = 0; i < 300; i++) follow.update({ pos: origin, heading: 0 }, EAST, 100, 100, 'isometric');
    return { rig, follow };
  }

  function share(rig: CameraRig, p: { x: number; y: number; z: number }): { x: number; y: number } {
    const s = rig.screenOf(p);
    return { x: Math.abs(s.x - size.w / 2) / (size.w / 2), y: Math.abs(s.y - size.h / 2) / (size.h / 2) };
  }

  function expectInBox(rig: CameraRig, p: { x: number; y: number; z: number }): void {
    const s = share(rig, p);
    expect(s.x).toBeLessThanOrEqual(0.8 + 1e-6);
    expect(s.y).toBeLessThanOrEqual(0.8 + 1e-6);
  }

  it('keeps the truck in the box after a zoom to the maximum between turns', () => {
    const { rig, follow } = settled();
    rig.zoomBy(-2000);
    follow.update({ pos: origin, heading: 0 }, EAST, 16, 0, 'isometric');
    expectInBox(rig, origin);
    expect(follow.isFollowing()).toBe(true);
  });

  it('keeps a truck on a hill in the box after a zoom', () => {
    const { rig, follow } = settled();
    const hill = { x: 0, y: 30, z: 0 };
    rig.zoomBy(-2000);
    follow.update({ pos: hill, heading: 0 }, EAST, 16, 0, 'isometric');
    expectInBox(rig, hill);
  });

  it.each([[400, 900], [2000, 500]])('keeps the truck in the box after a resize to %i x %i', (w, h) => {
    const { rig, follow } = settled();
    size.w = w;
    size.h = h;
    rig.resize();
    follow.update({ pos: origin, heading: 0 }, EAST, 16, 0, 'isometric');
    expectInBox(rig, origin);
  });

  it('keeps a fast truck in the box at maximum zoom', () => {
    for (const heading of [0, Math.PI / 2, Math.PI, -Math.PI / 4, 2]) {
      const { rig, follow } = settled();
      rig.setZoom(ZOOM.max);
      const truck = { x: 0, y: 0, z: 0 };
      for (let i = 0; i < 300; i++) {
        truck.x += Math.cos(heading) * 25 * 0.016;
        truck.z += Math.sin(heading) * 25 * 0.016;
        follow.update({ pos: truck, heading: 0 }, { kind: "along", heading }, 16, 16, 'isometric');
        expectInBox(rig, truck);
      }
    }
  });

  it('settles the look-ahead halfway to the edge again after a zoom', () => {
    const { rig, follow } = settled();
    rig.zoomBy(-2000);
    for (let i = 0; i < 300; i++) follow.update({ pos: origin, heading: 0 }, EAST, 100, 100, 'isometric');
    const s = rig.screenOf(origin);
    const ox = s.x - 640;
    const oy = s.y - 360;
    const toEdge = Math.min(640 / Math.abs(ox || 1e-9), 360 / Math.abs(oy || 1e-9));
    expect(toEdge).toBeCloseTo(2, 2);
  });

  it('leaves a panned-away view alone', () => {
    const { rig, follow } = settled();
    follow.pan(10, 10);
    rig.zoomBy(-2000);
    const before = rig.focus();
    follow.update({ pos: origin, heading: 0 }, EAST, 16, 0, 'isometric');
    const after = rig.focus();
    expect(after.x).toBeCloseTo(before.x);
    expect(after.z).toBeCloseTo(before.z);
    expect(follow.isFollowing()).toBe(false);
  });
});

describe('camera projection after a step', () => {
  it('places points with the pose the step just set', () => {
    const rig = rigAt();
    const point = { x: 5, y: 0, z: 3 };
    rig.follow({ x: 0, y: 0, z: 0 });
    rig.tick(16);
    rig.follow({ x: 40, y: 0, z: 25 });
    rig.tick(400);
    const placed = rig.screenOf(point);
    rig.camera.updateMatrixWorld(true);
    const v = new THREE.Vector3(point.x, point.y, point.z).project(rig.camera);
    expect(placed.x).toBeCloseTo((v.x * 0.5 + 0.5) * 1280, 6);
    expect(placed.y).toBeCloseTo((1 - (v.y * 0.5 + 0.5)) * 720, 6);
  });
});

const FRAME_MS = 1000 / 60;
const DEG = Math.PI / 180;

function drive(yaw: ViewYaw, seconds: number, pose: (t: number) => { x: number; z: number; heading: number }): number[] {
  const seen: number[] = [];
  for (let i = 0; i <= seconds * 60; i++) {
    const p = pose(i / 60);
    seen.push(yaw.follow({ pos: { x: p.x, y: 0, z: p.z }, heading: p.heading }, FRAME_MS));
  }
  return seen;
}

describe('the turning view', () => {
  it('ignores the body swinging 10 degrees at 0.3 Hz while the truck travels straight', () => {
    const yaw = new ViewYaw(0);
    const seen = drive(yaw, 10, (t) => ({ x: 15 * t, z: 0, heading: 10 * DEG * Math.sin(2 * Math.PI * 0.3 * t) }));
    expect(Math.max(...seen.map(Math.abs))).toBeLessThan(1 * DEG);
  });

  it('turns behind a truck that drives a new way, at no more than its turn rate', () => {
    const yaw = new ViewYaw(0);
    const seen = drive(yaw, 4, (t) => ({ x: 0, z: 12 * t, heading: Math.PI / 2 }));
    expect(seen.at(-1)!).toBeCloseTo(Math.PI / 2, 1);
    const steps = seen.slice(1).map((y, i) => Math.abs(y - seen[i]));
    expect(Math.max(...steps)).toBeLessThanOrEqual((TURNING_VIEW.maxTurnRadPerS * FRAME_MS) / 1000 + 1e-9);
  });

  it('stays behind the nose while the truck backs up', () => {
    const yaw = new ViewYaw(0);
    const seen = drive(yaw, 4, (t) => ({ x: -4 * t, z: 0, heading: 0 }));
    expect(Math.max(...seen.map(Math.abs))).toBeLessThan(1e-9);
  });

  it('holds still while the truck spins out', () => {
    const yaw = new ViewYaw(0);
    const seen = drive(yaw, 1, (t) => ({ x: 10 * t, z: 0, heading: 4 * t }));
    expect(Math.max(...seen.map(Math.abs))).toBeLessThan(1e-9);
  });

  it('keeps still when the body points off a straight line of travel, and while time stands still', () => {
    const yaw = new ViewYaw(0);
    const small = drive(yaw, 2, (t) => ({ x: 10 * t, z: 0, heading: 2 * DEG }));
    expect(Math.max(...small.map(Math.abs))).toBe(0);
    expect(yaw.follow({ pos: { x: 0, y: 0, z: 50 }, heading: Math.PI / 2 }, 0)).toBe(0);
  });

  it('turns at a speed that never jumps while a fast truck tightens its turn past the spin limit', () => {
    const yaw = new ViewYaw(0);
    const frameMs = 1000 / 120;
    const speed = 12;
    const turnRate = (t: number) => (60 + 20 * t) * DEG;
    let heading = 0;
    let x = 0;
    let z = 0;
    const rates: number[] = [];
    let before = yaw.follow({ pos: { x, y: 0, z }, heading }, frameMs);
    for (let i = 1; i <= 3 * 120; i++) {
      heading += (turnRate(i / 120) * frameMs) / 1000;
      x += (speed * Math.cos(heading) * frameMs) / 1000;
      z += (speed * Math.sin(heading) * frameMs) / 1000;
      const now = yaw.follow({ pos: { x, y: 0, z }, heading }, frameMs);
      rates.push(((now - before) * 1000) / frameMs);
      before = now;
    }
    const jumps = rates.slice(1).map((r, i) => Math.abs(r - rates[i]));
    expect(Math.max(...jumps)).toBeLessThan(2 * DEG);
    expect(Math.min(...rates.slice(120))).toBeGreaterThan(30 * DEG);
  });

  it('starts right behind the truck when the view switches to third person', () => {
    const yaw = new ViewYaw(0);
    yaw.reset(Math.PI / 2);
    expect(yaw.value).toBe(Math.PI / 2);
    expect(yaw.follow({ pos: { x: 0, y: 0, z: 0 }, heading: Math.PI / 2 }, FRAME_MS)).toBe(Math.PI / 2);
  });
});
