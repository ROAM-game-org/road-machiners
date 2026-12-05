import * as THREE from "three";
import { finishSteps } from '../../perf';
import { uploadOnce } from './upload-once';
import { holdArray } from '../../memory-ledger';
import { blurredHeights } from "../../sim/surface";

export const LANDFORM_BLUR_TILES = 1.5;
export const LANDFORM_DETAIL_BLUR_TILES = 0.5;
const HALF_BAND = 1 << 21;

export function landformSlopes(form: Float32Array, side: number, metersPerTile: number): Float32Array {
  const slopes = new Float32Array(side * side * 2);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const k = y * side + x;
      slopes[k * 2] = centralDifference(form, x, side, metersPerTile, (i) => y * side + i);
      slopes[k * 2 + 1] = centralDifference(form, y, side, metersPerTile, (j) => j * side + x);
    }
  return slopes;
}

function centralDifference(form: Float32Array, at: number, side: number, metersPerTile: number, index: (n: number) => number): number {
  const before = Math.max(0, at - 1);
  const after = Math.min(side - 1, at + 1);
  return (form[index(after)] - form[index(before)]) / ((after - before) * metersPerTile);
}

export type LandformUniforms = {
  groundLandform: { value: THREE.Texture };
  groundLandformSide: { value: number };
  groundLandformTileMeters: { value: number };
};

export function* halfFloatSteps(values: Float32Array): Generator<void, Uint16Array> {
  const half = new Uint16Array(values.length);
  for (let k = 0; k < values.length; k++) {
    if (k > 0 && k % HALF_BAND === 0) yield;
    half[k] = THREE.DataUtils.toHalfFloat(values[k]);
  }
  return half;
}

function* halfSlopeSteps(heights: ArrayLike<number>, side: number, metersPerTile: number): Generator<void, Uint16Array> {
  const detail = blurredHeights(heights, side, LANDFORM_DETAIL_BLUR_TILES);
  yield;
  const slopes = landformSlopes(detail, side, metersPerTile);
  yield;
  return yield* halfFloatSteps(slopes);
}

export function* groundLandformSteps(heights: ArrayLike<number>, side: number, metersPerTile: number): Generator<void, GroundLandform> {
  const form = blurredHeights(heights, side, LANDFORM_BLUR_TILES);
  yield;
  const halfSlopes = yield* halfSlopeSteps(heights, side, metersPerTile);
  const refill = () => ({ data: finishSteps(halfSlopeSteps(heights, side, metersPerTile)), width: side, height: side });
  return new GroundLandform(form, halfSlopes, { side, metersPerTile }, refill);
}

export class GroundLandform {
  readonly uniforms: LandformUniforms;

  constructor(
    readonly form: Float32Array,
    halfSlopes: Uint16Array,
    grid: { side: number; metersPerTile: number },
    refill: () => object,
  ) {
    holdArray('ground.landformForm', form);
    const texture = new THREE.DataTexture(halfSlopes, grid.side, grid.side, THREE.RGFormat, THREE.HalfFloatType);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    this.uniforms = {
      groundLandform: { value: uploadOnce(texture, 'ground.halfslopes', refill) },
      groundLandformSide: { value: grid.side },
      groundLandformTileMeters: { value: grid.metersPerTile },
    };
  }
}

export const LANDFORM_GLSL = `
uniform sampler2D groundLandform;
uniform float groundLandformSide;
uniform float groundLandformTileMeters;
vec2 groundLandformAt(vec2 corner) {
  return texture(groundLandform, (corner + 0.5) / groundLandformSide).rg;
}
vec2 groundLandformSlope(vec2 at) {
  vec2 corner = at / groundLandformTileMeters;
  vec2 base = floor(corner);
  vec2 f = corner - base;
  vec2 g = 1.0 - f;
  vec2 w0 = g * g * g / 6.0;
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f * f - 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 low = w0 + w1;
  vec2 high = w2 + w3;
  vec2 lowAt = base - 1.0 + w1 / low;
  vec2 highAt = base + 1.0 + w3 / high;
  return low.y * (low.x * groundLandformAt(lowAt) + high.x * groundLandformAt(vec2(highAt.x, lowAt.y)))
    + high.y * (low.x * groundLandformAt(vec2(lowAt.x, highAt.y)) + high.x * groundLandformAt(highAt));
}
`;
