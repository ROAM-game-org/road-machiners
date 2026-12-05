import * as THREE from "three";
import { frameSamples, graphics } from "../../ui/graphics-settings";
import { sessionShape } from "../memory-tier";

export const FRAME_SAMPLES = 4;

export interface FrameTargetOptions {
  depthRead: boolean;
  depthTexture?: THREE.DepthTexture;
}

export function frameTarget(options: FrameTargetOptions): THREE.WebGLRenderTarget {
  if (options.depthRead && !options.depthTexture) throw new Error("A per-frame target that resolves depth needs a depth texture to read it");
  const target = new THREE.WebGLRenderTarget(1, 1, {
    samples: frameSamples(graphics().antialias.value(), FRAME_SAMPLES, sessionShape().multisample),
    type: THREE.UnsignedByteType,
    colorSpace: THREE.SRGBColorSpace,
    depthBuffer: true,
    stencilBuffer: true,
    resolveDepthBuffer: options.depthRead,
    resolveStencilBuffer: false,
    ...(options.depthTexture ? { depthTexture: options.depthTexture } : {}),
  });
  graphics().antialias.subscribe((antialias) => {
    target.samples = frameSamples(antialias, FRAME_SAMPLES, sessionShape().multisample);
    target.dispose();
  });
  return target;
}
