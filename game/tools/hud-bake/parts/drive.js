import { Plate, extrude, lit, oliveLit, oliveMap, hexBolt, loft, cap, glassMesh, insetPoly, makeStage, frame, THREE, K } from './dashlib.js';
import { OLIVE, mottle } from './olive.js';
import { installBake } from '../core.js';
import { buildToggle } from './toggle.js';

const FACE = [-3, 581.9, 339.9, 729];
const EYE_Z_DRIVE = 20.6;
const Z_PANEL = -0.2;
const FRAME_DEPTH = 0.25;
const BRASS = '#a87a3c';
const DIAL_BRASS = '#c48b40';
const GLASS = '#1d1609';

const DIAL = { cx: 82, cy: 687.1, rGlass: 71.5, rBrass: 73.0 };
const GAUGE_SHIFT = -2.5;
const GAUGE_ROW_Y = -4;
const shifted = (pts) => pts.map(([x, y]) => [x + GAUGE_SHIFT, y + GAUGE_ROW_Y]);
const FUEL = { pts: shifted([[156.4, 618.3], [213.9, 618.3], [213.9, 659.3], [156.4, 659.3]]), r: 9 };
const HEAT = { pts: shifted([[217.9, 618.3], [275.1, 618.3], [275.1, 659.3], [217.9, 659.3]]), r: 9 };
const COOL = { box: [276.4, 616.5, 318.2, 653.2], skirt: 5.5 };
const ROCKERS = [[178.1, 684.8, 194.1, 713.7], [226.1, 684.8, 242.3, 713.7], [274.3, 684.8, 290.6, 713.7]];

const P = new Plate(FACE[0], FACE[1], FACE[2] - FACE[0] + 3, FACE[3] - FACE[1], EYE_Z_DRIVE);
const { scene, root } = makeStage();
root.add(P.g);
const L0 = P.at(0), LP = P.at(Z_PANEL);
const expand = ([x0, y0, x1, y1], d) => [x0 - d, y0 - d, x1 + d, y1 + d];

const HOLE_TOP = 605.3, HOLE_RIGHT = 333, TR = 34, HOLE_R = 22;
const FRAME_TOP = 601.2, FRAME_RIGHT = 343.4;
const HOLE_CURVE = [[96, HOLE_TOP], [50, HOLE_TOP], [0, 614], [-40, 630]];
const bezierAt = (t, axis) => {
  const [a, b, c, d] = HOLE_CURVE.map((p) => p[axis]), m = 1 - t;
  return m * m * m * a + 3 * m * m * t * b + 3 * m * t * t * c + t * t * t * d;
};
const lipYAt = (x) => {
  if (x < HOLE_CURVE[3][0] || x > HOLE_CURVE[0][0]) throw new Error(`lipYAt: x ${x} is outside the cut-out curve`);
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (bezierAt(mid, 0) > x) lo = mid; else hi = mid;
  }
  return bezierAt((lo + hi) / 2, 1);
};

const PANEL_BOX = [-40, 600, 340, 775];
const panelCv = LP.canvas(PANEL_BOX);
{
  const c = panelCv.c;
  c.fillStyle = OLIVE.housing; c.fillRect(...PANEL_BOX.slice(0, 2), PANEL_BOX[2] - PANEL_BOX[0], PANEL_BOX[3] - PANEL_BOX[1]);
  mottle(c, PANEL_BOX[0], PANEL_BOX[1], PANEL_BOX[2] - PANEL_BOX[0], PANEL_BOX[3] - PANEL_BOX[1], 21);
  c.save();
  c.beginPath();
  c.moveTo(-40, 775); c.lineTo(333, 775); c.lineTo(333, 605.3 + 22); c.arc(333 - 22, 605.3 + 22, 22, 0, Math.PI / 2 * 3, true);
  c.lineTo(...HOLE_CURVE[0]); c.bezierCurveTo(...HOLE_CURVE[1], ...HOLE_CURVE[2], ...HOLE_CURVE[3]); c.closePath();
  c.clip();
  c.filter = 'blur(3.5px)'; c.strokeStyle = 'rgba(8,3,0,0.6)'; c.lineWidth = 16; c.stroke();
  c.restore();
}
const COOL_SINK = 0.025, COOL_GAP = 1.1;
{
  const panelShape = LP.shape(PANEL_BOX, [0, 24, 0, 0]);
  const [x0, y0, x1, y1] = COOL.box, g = COOL_GAP;
  panelShape.holes.push(LP.shape([x0 - g, y0 - g, x1 + g, y1 + g], [5 + g, 5 + g, 5 + g, 5 + g]));
  P.g.add(extrude(panelShape, { front: Z_PANEL, depth: 0.1, bevel: LP.len(0.4), bt: LP.len(0.4), caps: oliveMap(LP.textureOf(panelCv.cv, PANEL_BOX)), sides: oliveLit(OLIVE.shade), seg: 3 }));
  const floor = new THREE.Mesh(new THREE.ShapeGeometry(LP.shape([x0 - g, y0 - g, x1 + g, y1 + g], [6, 6, 6, 6])), oliveLit(OLIVE.floor));
  floor.position.z = Z_PANEL - 0.06; floor.receiveShadow = true; P.g.add(floor);
}

const FRAME_BOX = [-40, 596, 350, 775];
const frameCv = L0.canvas(FRAME_BOX);
{
  const c = frameCv.c;
  c.fillStyle = OLIVE.housing; c.fillRect(FRAME_BOX[0], FRAME_BOX[1], FRAME_BOX[2] - FRAME_BOX[0], FRAME_BOX[3] - FRAME_BOX[1]);
  mottle(c, FRAME_BOX[0], FRAME_BOX[1], FRAME_BOX[2] - FRAME_BOX[0], FRAME_BOX[3] - FRAME_BOX[1], 5);
}
const outer = L0.shape([-40, FRAME_TOP, FRAME_RIGHT, 775], [0, TR, 0, 0]);
{
  const u = (x, y) => [L0.ux(x), L0.uy(y)];
  const hole = new THREE.Path();
  hole.moveTo(...u(-40, 775));
  hole.lineTo(...u(HOLE_RIGHT, 775));
  hole.lineTo(...u(HOLE_RIGHT, HOLE_TOP + HOLE_R));
  hole.absarc(L0.ux(HOLE_RIGHT - HOLE_R), L0.uy(HOLE_TOP + HOLE_R), L0.len(HOLE_R), 0, Math.PI / 2, false);
  hole.lineTo(...u(...HOLE_CURVE[0]));
  hole.bezierCurveTo(...u(...HOLE_CURVE[1]), ...u(...HOLE_CURVE[2]), ...u(...HOLE_CURVE[3]));
  hole.closePath();
  outer.holes.push(hole);
}
P.g.add(extrude(outer, { front: 0, depth: FRAME_DEPTH, bevel: L0.len(0.6), bt: L0.len(0.5), caps: oliveMap(L0.textureOf(frameCv.cv, FRAME_BOX)), sides: oliveLit(OLIVE.shade) }));

const BOLT_Z = 0.014;
const TOP_BOLT_X = 14;
for (const [x, y] of [[TOP_BOLT_X, (FRAME_TOP + lipYAt(TOP_BOLT_X)) / 2], [338.2, 660], [338.2, 715]]) P.g.add(hexBolt(P.at(BOLT_Z), x, y, 2));

const dialGlassPaint = (c, b) => {
  const cx = DIAL.cx, cy = DIAL.cy, R = DIAL.rGlass;
  c.fillStyle = GLASS; c.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
  const g = c.createRadialGradient(cx, cy, R * 0.2, cx, cy, R);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.8, 'rgba(0,0,0,0.05)'); g.addColorStop(1, 'rgba(0,0,0,0.35)');
  c.fillStyle = g; c.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
};
{
  const rimShape = LP.disc(DIAL.cx, DIAL.cy, DIAL.rBrass);
  rimShape.holes.push(LP.disc(DIAL.cx, DIAL.cy, DIAL.rGlass));
  P.g.add(extrude(rimShape, { front: Z_PANEL + 0.01, depth: 0.006, bevel: 0.002, bt: 0.002, caps: lit(DIAL_BRASS), seg: 2 }));
  const dialBox = [DIAL.cx - DIAL.rGlass, DIAL.cy - DIAL.rGlass, DIAL.cx + DIAL.rGlass, DIAL.cy + DIAL.rGlass];
  P.g.add(glassMesh(LP, dialBox, { z: Z_PANEL + 0.006, shape: LP.disc(DIAL.cx, DIAL.cy, DIAL.rGlass), paint: dialGlassPaint }));
}

const gaugePaint = (c, b) => {
  const g = c.createLinearGradient(0, b[1], 0, b[3]);
  g.addColorStop(0, '#2a2418'); g.addColorStop(0.55, '#1b1608'); g.addColorStop(1, '#17120a');
  c.fillStyle = g; c.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
};
const GLASS_Z = Z_PANEL + 0.006, GLASS_INSET = 0.95;
const bounds = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
for (const w of [FUEL, HEAT]) {
  const inner = insetPoly(w.pts, GLASS_INSET);
  const ringShape = LP.poly(w.pts, w.r);
  ringShape.holes.push(LP.poly(inner, w.r - 1));
  P.g.add(extrude(ringShape, { front: Z_PANEL + 0.01, depth: 0.006, bevel: 0.002, bt: 0.002, caps: lit(BRASS), seg: 2 }));
  P.g.add(glassMesh(LP, bounds(w.pts), { z: GLASS_Z, shape: LP.poly(inner, w.r - 1), paint: gaugePaint }));
}

const KEY_H = 0.07, KEY_PRESS = 0.03;
const coolKey = new THREE.Group();
{
  const [x0, y0, x1, y1] = COOL.box;
  const levels = [
    { box: [x0, y0, x1, y1], r: [5, 5, 5, 5], z: Z_PANEL },
    { box: [x0 + 1.2, y0 + 0.8, x1 - 1.2, y1 - COOL.skirt], r: [4, 4, 4, 4], z: Z_PANEL + KEY_H - 0.012 },
    { box: [x0 + 2.2, y0 + 1.8, x1 - 2.2, y1 - COOL.skirt - 1], r: [3.2, 3.2, 3.2, 3.2], z: Z_PANEL + KEY_H },
  ];
  coolKey.add(loft(LP, levels[0], levels[1], lit('#684328')));
  coolKey.add(loft(LP, levels[1], levels[2], lit('#8e5c36')));
  coolKey.add(cap(LP, levels[2].box, levels[2].r, Z_PANEL + KEY_H, lit('#704628')));
  P.g.add(coolKey);
}

const SW_W = 28, SW_HALF_H = 19;
const SW_CENTER_Y = 703;
const LABEL_ROW = [662, 674], ON_ROW = [674, 685], OFF_ROW = [719.5, 729];
const PRINT_HALF_W = 13, ON_HALF_W = 8, LAMP_R = 5, LAMP_GAP = 2;
const SW_BASE = '#9a9a92';
const SW_SCALE = 1.5, SW_LEVER_SCALE = 2.3 / 1.75;
const SW_Z = Z_PANEL + 0.004;
const EYE_UNITS = P.eye();
const RED_LENS = '#4a0f0a';
const lampDome = (cx, cy, lens = '#4a2c0a', radius = LAMP_R, z = SW_Z) => {
  const L = P.at(z), px = L.ux(cx), py = L.uy(cy), r = L.len(radius);
  const bezel = new THREE.Mesh(new THREE.TorusGeometry(r, L.len(radius * 0.22), 10, 32), lit(SW_BASE));
  const dome = new THREE.Mesh(new THREE.SphereGeometry(r * 0.94, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), lit(lens));
  dome.rotation.x = Math.PI / 2; dome.scale.set(1, 0.6, 1);
  const g = new THREE.Group();
  g.add(bezel, dome);
  g.position.set(px, py, z);
  for (const m of [bezel, dome]) { m.castShadow = true; m.receiveShadow = true; }
  P.g.add(g);
};
const rockers = ROCKERS.map(([x0, , x1]) => {
  const cx = (x0 + x1) / 2, L = P.at(SW_Z);
  lampDome(cx - ON_HALF_W - LAMP_GAP - LAMP_R, (ON_ROW[0] + ON_ROW[1]) / 2);
  const at = new THREE.Vector3(L.ux(cx), L.uy(SW_CENTER_Y), SW_Z);
  const toggle = buildToggle({ len: L.len.bind(L), at, eye: EYE_UNITS, scale: SW_SCALE, leverScale: SW_LEVER_SCALE });
  P.g.add(...toggle.parts);
  return { set: toggle.set, cx, box: [cx - SW_W / 2, SW_CENTER_Y - SW_HALF_H, cx + SW_W / 2, SW_CENTER_Y + SW_HALF_H] };
});
rockers.forEach((r) => r.set(false));
const HEAT_LAMP_R = 3.2;
const HEAT_LAMP = { x: HEAT.pts[0][0] + GLASS_INSET + (HEAT.pts[2][0] - HEAT.pts[0][0] - 2 * GLASS_INSET) * 0.83, y: HEAT.pts[2][1] - GLASS_INSET - 5.4 };
lampDome(HEAT_LAMP.x, HEAT_LAMP.y, RED_LENS, HEAT_LAMP_R, GLASS_Z + 0.004);

const view = frame({ scene, root, facePanel: { g: P.g, w: L0.len(FACE[2] - FACE[0]), z: 0 }, eye: P.eye(), faceWidthPx: (FACE[2] - FACE[0] + 3) * K });

const zoneFor = (box, z = 0) => ({ quad: P.quad(view, box, z), size: P.size(box) });
const DIAL_ZONE = [DIAL.cx - 76, DIAL.cy - 76, DIAL.cx + 76, DIAL.cy + 76];
const FUEL_ZONE = bounds(insetPoly(FUEL.pts, GLASS_INSET));
const HEAT_ZONE = bounds(insetPoly(HEAT.pts, GLASS_INSET));
const LABEL_HALF_W = 22;
const LABEL_Z = Z_PANEL + 0.01;
const COOL_TEXT = [COOL.box[0] + 4.8, COOL.box[1] + 4.4, COOL.box[2] - 6.5, COOL.box[3] - 7.1];
const zones = {
  dial: zoneFor(DIAL_ZONE, Z_PANEL + 0.012),
  fuel: zoneFor(FUEL_ZONE, GLASS_Z),
  heat: zoneFor(HEAT_ZONE, GLASS_Z),
  coolText: zoneFor(COOL_TEXT, Z_PANEL + KEY_H - COOL_SINK + 0.004),
  coolTextDown: zoneFor(COOL_TEXT, Z_PANEL + KEY_H - COOL_SINK - KEY_PRESS + 0.004),
  coolHit: zoneFor(COOL.box, Z_PANEL + KEY_H - COOL_SINK),
  heatLamp: zoneFor([HEAT_LAMP.x - HEAT_LAMP_R, HEAT_LAMP.y - HEAT_LAMP_R, HEAT_LAMP.x + HEAT_LAMP_R, HEAT_LAMP.y + HEAT_LAMP_R], GLASS_Z + 0.008),
};
rockers.forEach((r, i) => {
  const rowBox = (row, half) => [r.cx - half, row[0], r.cx + half, row[1]];
  zones[['manual', 'lights', 'overdrive'][i]] = zoneFor(rowBox(LABEL_ROW, LABEL_HALF_W), LABEL_Z);
  zones[`on${i}`] = zoneFor(rowBox(ON_ROW, ON_HALF_W), LABEL_Z);
  zones[`off${i}`] = zoneFor(rowBox(OFF_ROW, PRINT_HALF_W), LABEL_Z);
  const lampX = r.cx - ON_HALF_W - LAMP_GAP - LAMP_R, lampY = (ON_ROW[0] + ON_ROW[1]) / 2;
  zones[`lamp${i}`] = zoneFor([lampX - LAMP_R, lampY - LAMP_R, lampX + LAMP_R, lampY + LAMP_R], SW_Z + 0.004);
});
const sprites = { cool: { crop: view.cropAround(P.quad(view, COOL.box, Z_PANEL + 0.03), 8), frames: ['cool-up', 'cool-down'] } };
rockers.forEach((r, i) => {
  zones[`rockerHit${i}`] = zoneFor(r.box, Z_PANEL + 0.05);
  sprites[`rocker${i}`] = { crop: view.cropAround(P.quad(view, expand(r.box, 3), Z_PANEL + 0.04), 8), frames: [`rocker${i}-off`, `rocker${i}-on`] };
});
const meta = { width: view.IW, height: view.IH, face: P.quad(view, FACE, 0), zones, sprites };

installBake((scale) => {
  const files = {};
  coolKey.position.z = -COOL_SINK;
  rockers.forEach((r) => r.set(false));
  view.render(scale);
  files.housing = view.shot();
  files['cool-up'] = view.crop(scale, sprites.cool.crop);
  rockers.forEach((r, i) => { files[`rocker${i}-off`] = view.crop(scale, sprites[`rocker${i}`].crop); });
  coolKey.position.z = -COOL_SINK - KEY_PRESS; view.render(scale);
  files['cool-down'] = view.crop(scale, sprites.cool.crop);
  coolKey.position.z = -COOL_SINK;
  rockers.forEach((r, i) => {
    r.set(true); view.render(scale);
    files[`rocker${i}-on`] = view.crop(scale, sprites[`rocker${i}`].crop);
    r.set(false);
  });
  return { files, meta };
});
