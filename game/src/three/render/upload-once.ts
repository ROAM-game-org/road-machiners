import * as THREE from 'three';
import { memory } from '../../memory-ledger';
import { gameTap, GL } from '../gl-tap';

type HeldImage = { data?: ArrayBufferView | null; width?: number; height?: number };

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

export function ownTexture<T extends THREE.Texture>(texture: T, owner: string): T {
  const target = targetOf(texture);
  texture.onUpdate = () => gameTap()?.nameBound(owner, target);
  const copy = copyOf(texture);
  if (copy && !memory.isHeld(copy)) memory.hold(`${owner}.copy`, 'arrays', copy, copyBytes(texture.image as HeldImage));
  return texture;
}

export function holdArray(owner: string, array: ArrayBufferView): void {
  if (!memory.isHeld(array)) memory.hold(owner, 'arrays', array, array.byteLength);
}
