
import { isShield, partDef } from '../data/parts';
import { GOODS } from '../data/goods';
import { NPCS } from '../data/npcs';
import { skillEffect } from './progress';
import { REPAIR } from '../data/wear';
import { isJunk, maxHp, partValue, restorePart } from './wear';
import { mountedParts } from './grid';
import { spareGoods } from './market';
import { removeGoods } from './inventory';
import type { Job, PartInstance, Vehicle, World } from './types';

function findRepairPart(v: Vehicle, partId: string): PartInstance {
  const part = mountedParts(v).find((p) => p.id === partId);
  if (!part) throw new Error(`${partId} is not a mounted part on ${v.id}`);
  return part;
}

export function npcRepairReserve(v: Vehicle): number {
  if (!v.brain) throw new Error(`${v.id} has no driver template for a repair crate reserve`);
  const template = NPCS[v.brain.templateId];
  if (!template) throw new Error(`Unknown NPC template ${v.brain.templateId} on ${v.id}`);
  return template.loadout.repairParts;
}

export function machiningMult(world: World, v: Vehicle): number {
  return Math.max(0, 1 - skillEffect(world, v, 'machining', 'repair'));
}

export type RepairPlan = { turns: number; parts: number; hp: number; needed: number };

export function repairPlan(world: World, v: Vehicle, partId: string, maxParts = Infinity): RepairPlan {
  const part = findRepairPart(v, partId);
  return planPartRepair(part, partFieldCap(world, v, part), machiningMult(world, v), spareGoods(world, v, 'parts'), maxParts);
}

export function engineNeedsPatch(world: World, v: Vehicle): boolean {
  const engine = mountedParts(v).find((p) => partDef(p.defId).kind === 'engine');
  return engine !== undefined && !isJunk(engine) && repairPlan(world, v, engine.id).needed > 0;
}

function partFieldCap(world: World, v: Vehicle, part: PartInstance): number {
  const def = partDef(part.defId);
  if (!isShield(def) || def.fieldRepair === 'capped') return fieldCapShare(world, v);
  return def.fieldRepair === 'full' ? 1 : 0;
}

function fieldCapShare(world: World, v: Vehicle): number {
  return Math.min(1, REPAIR.fieldCapShare + skillEffect(world, v, 'machining', 'fieldCap'));
}

export function planPartRepair(part: PartInstance, capShare: number, mult: number, partsHeld: number, maxParts: number): RepairPlan {
  if (isJunk(part)) throw new Error(`${part.defId} is junk and cannot be rebuilt`);
  const max = maxHp(part);
  const cap = Math.min(max, max * capShare);
  const gap = Math.max(0, cap - part.hp);
  if (gap === 0) return { turns: 0, parts: 0, hp: 0, needed: 0 };
  const hpPerPart = mult > 0 ? (max * GOODS.parts.value) / (partValue(part) * mult) : Infinity;
  const needed = Math.max(1, Math.ceil(gap / hpPerPart - 1e-9));
  const parts = Math.min(needed, maxParts, partsHeld);
  if (parts === 0) return { turns: 0, parts: 0, hp: 0, needed };
  const hp = Math.min(gap, parts * hpPerPart);
  const turns = Math.max(1, Math.ceil(parts * REPAIR.turnsPerPart * mult));
  return { turns, parts, hp, needed };
}

export function repairTurn(world: World, v: Vehicle, job: Extract<Job, { kind: 'repair' }>): boolean {
  job.turnsLeft--;
  if (job.turnsLeft > 0) return false;
  finishRepair(world, v, job.partId, job.parts);
  return true;
}

export function finishRepair(world: World, v: Vehicle, partId: string, parts: number): void {
  const plan = repairPlan(world, v, partId, parts);
  if (plan.needed === 0) return;
  removeGoods(v, 'parts', plan.parts);
  const part = findRepairPart(v, partId);
  restorePart(part, part.hp + plan.hp);
}
