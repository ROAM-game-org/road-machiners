import * as THREE from 'three';
import { memory } from '../../memory-ledger';
import { gameTap, GL } from '../gl-tap';

type HeldImage = { data?: ArrayBufferView | null; width?: number; height?: number; getContext?: unknown };

function targetOf(texture: THREE.Texture): number {
  if (texture instanceof THREE.DataArrayTexture) return GL.TEXTURE_2D_ARRAY;
  if (texture instanceof THREE.Data3DTexture) return GL.TEXTURE_3D;
  return GL.TEXTURE_2D;
}

export function copyBytes(image: HeldImage): number {
  if (image.data) return image.data.byteLength;
  return (image.width ?? 0) * (image.height ?? 0) * 4;
}

function copyOf(texture: THREE.Texture): object | null {
  const image = texture.image as HeldImage | null;
  if (!image) return null;
  return image.data ?? image;
}

function heldAlready(copy: object): boolean {
  return memory.isHeld(copy) || (ArrayBuffer.isView(copy) && memory.isHeld(copy.buffer));
}

function holdCopy(texture: THREE.Texture, owner: string): void {
  const copy = copyOf(texture);
  if (copy && !heldAlready(copy)) memory.hold(`${owner}.copy`, 'arrays', copy, copyBytes(texture.image as HeldImage));
}

const uploadedVersion = new WeakMap<THREE.Texture, number>();

export function isUploaded(texture: THREE.Texture): boolean {
  const version = uploadedVersion.get(texture);
  return version !== undefined && version === texture.version;
}

export function ownTexture<T extends THREE.Texture>(texture: T, owner: string): T {
  const target = targetOf(texture);
  texture.onUpdate = () => {
    uploadedVersion.set(texture, texture.version);
    gameTap()?.nameBound(owner, target);
  };
  holdCopy(texture, owner);
  return texture;
}

export type Refill = () => object;

type Dropped = { owner: string; refill: Refill };

const kept = new WeakSet<THREE.Texture>();
const droppable = new WeakMap<THREE.Texture, Dropped>();
const emptied = new Set<WeakRef<THREE.Texture>>();
const empty = new WeakSet<THREE.Texture>();

function emptiedImage(image: HeldImage): HeldImage {
  if (!image.getContext) return { ...image, data: null };
  image.width = 0;
  image.height = 0;
  return image;
}

function dropCopy(texture: THREE.Texture): void {
  if (kept.has(texture) || empty.has(texture)) return;
  const copy = copyOf(texture);
  if (copy && memory.isHeld(copy)) memory.release(copy);
  texture.image = emptiedImage(texture.image as HeldImage);
  empty.add(texture);
  emptied.add(new WeakRef(texture));
}

export type Uploader = (texture: THREE.Texture) => void;

let uploader: Uploader | null = null;

export function installUploader(upload: Uploader): () => void {
  uploader = upload;
  return () => {
    if (uploader === upload) uploader = null;
  };
}

export function uploadOnce<T extends THREE.Texture>(texture: T, owner: string, refill: Refill): T {
  ownTexture(texture, owner);
  const name = texture.onUpdate;
  droppable.set(texture, { owner, refill });
  texture.addEventListener('dispose', () => droppable.delete(texture));
  texture.onUpdate = () => {
    name?.(texture);
    dropCopy(texture);
  };
  uploader?.(texture);
  return texture;
}

export function keepUntil<T extends THREE.Texture>(texture: T): T {
  kept.add(texture);
  return texture;
}

export function releaseCopy(texture: THREE.Texture): void {
  if (!droppable.has(texture)) throw new Error('releaseCopy was given a texture that uploadOnce never saw');
  kept.delete(texture);
  if (!uploader) return;
  if (isUploaded(texture)) dropCopy(texture);
  else uploader(texture);
}

function refillOne(ref: WeakRef<THREE.Texture>): void {
  emptied.delete(ref);
  const texture = ref.deref();
  if (!texture) return;
  const dropped = droppable.get(texture);
  if (!dropped) return;
  empty.delete(texture);
  texture.image = dropped.refill();
  holdCopy(texture, dropped.owner);
  texture.needsUpdate = true;
}

export function refillCopies(): void {
  [...emptied].forEach(refillOne);
}
