import * as THREE from "three";

const detailAcross = new THREE.Vector3();
const detailDown = new THREE.Vector3();
const detailBack = new THREE.Vector3();

export function holdGroundDetail(uniforms: Record<string, THREE.IUniform>, camera: THREE.Camera, drawWidth: number, drawHeight: number): void {
  const detail = uniforms.drawnDetailPx;
  if (!detail) throw new Error("Ground uniforms have no drawnDetailPx to hold the detail level");
  detail.value = camera instanceof THREE.PerspectiveCamera ? lensDetailPx(camera, drawHeight) : orthoDetailPx(camera, drawWidth, drawHeight);
  const toward = uniforms.drawnToward;
  if (!toward) throw new Error("Ground uniforms have no drawnToward to turn the ground marks with the view");
  detailBack.setFromMatrixColumn(camera.matrixWorld, 2);
  (toward.value as THREE.Vector2).set(detailBack.x, detailBack.z).normalize();
}

function orthoDetailPx(camera: THREE.Camera, drawWidth: number, drawHeight: number): number {
  if (!(camera instanceof THREE.OrthographicCamera)) throw new Error("Ground detail reads meters per pixel from an orthographic or a perspective camera only");
  return groundDetailPx(camera, drawWidth, drawHeight);
}

function lensDetailPx(camera: THREE.PerspectiveCamera, drawHeight: number): number {
  if (!(camera.focus > 0)) throw new Error(`Ground detail needs the perspective camera's focus distance, got ${camera.focus}`);
  const pixel = (2 * camera.focus * Math.tan((camera.fov * Math.PI) / 360)) / drawHeight;
  return 2 ** Math.floor(Math.log2(pixel));
}

export function groundDetailPx(camera: THREE.OrthographicCamera, drawWidth: number, drawHeight: number): number {
  camera.updateMatrixWorld();
  const p = camera.projectionMatrix.elements;
  detailBack.setFromMatrixColumn(camera.matrixWorld, 2);
  if (Math.abs(detailBack.y) < 1e-3) throw new Error("Ground detail needs a camera that looks down at the ground");
  const across = onGround(detailAcross.setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(2 / (p[0] * drawWidth)));
  const down = onGround(detailDown.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(2 / (p[5] * drawHeight)));
  const pixel = Math.max(across.length(), down.length());
  return 2 ** Math.floor(Math.log2(pixel));
}

function onGround(step: THREE.Vector3): THREE.Vector3 {
  return step.addScaledVector(detailBack, -step.y / detailBack.y);
}
