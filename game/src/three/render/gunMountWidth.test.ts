import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PAINT } from '../../data/chassis';
import { UNPRICED_WEAPONS } from '../../data/weapons';
import { ICON_WEAPON_PICKS, WEAPON_POOLS } from '../../render/partLooks';
import { cellRect } from '../../sim/body';
import { makePart } from '../../sim/factory';
import { MOUNT_CELLS, baseGrid, facingOf, itemCells, mountSpots, type Cell } from '../../sim/grid';
import { SLOW, bare } from '../../test/gun-clearance-kit';
import { footprint, laneAxis, VehicleView } from './vehicle';
import { plateOf } from './gunStand';
import type { ModelName } from './models';

const SLACK = 0.01;
const CHASSIS = 'bus';

function gunAt(defId: string, rot: 0 | 1) {
  const { world, v } = bare(CHASSIS);
  const part = { ...makePart(world, defId, 0), id: `mount-width-${defId}` };
  const probe = { id: 'gun', kind: 'part' as const, x: 0, y: 0, rot, part };
  const spot = mountSpots(baseGrid(CHASSIS), v.items, probe, MOUNT_CELLS.weapon as Cell[]).find((s) => s.rot === rot);
  if (!spot) throw new Error(`No ${rot} spot for ${defId} on ${CHASSIS}`);
  const gun = { ...probe, ...spot };
  v.items.push(gun);
  return { v, gun };
}

function mountsOf(defId: string): string[] {
  const picks = [...(WEAPON_POOLS[defId]?.mount ?? [])];
  const icon = ICON_WEAPON_PICKS[defId]?.mount;
  if (icon) picks.push(icon);
  return [...new Set(picks)];
}

describe('a gun mount stands within its gun cells', () => {
  it('is no wider across than the gun, for every mount a gun can roll', () => {
    const problems: string[] = [];
    for (const defId of Object.keys(UNPRICED_WEAPONS)) {
      for (const rot of [0, 1] as const) {
        const { v, gun } = gunAt(defId, rot);
        const cells = cellRect(CHASSIS, itemCells(gun));
        const acrossZ = laneAxis(facingOf(gun)) === 'z';
        const lane = acrossZ ? cells.z1 - cells.z0 : cells.x1 - cells.x0;
        for (const mount of mountsOf(defId)) {
          const plate = plateOf(mount as ModelName, cells.unit, footprint(v, gun, 0));
          const width = acrossZ ? plate.z1 - plate.z0 : plate.x1 - plate.x0;
          if (width > lane + SLACK) problems.push(`${defId} r${rot} on ${mount}: ${width.toFixed(2)} m across ${lane.toFixed(2)} m`);
        }
      }
    }
    expect(problems).toEqual([]);
  }, SLOW);

  it('draws the rifle mount inside its column and its head along the facing', () => {
    for (const rot of [0, 1] as const) {
      const { v, gun } = gunAt('amRifle', rot);
      const view = new VehicleView(v, true, PAINT.standard, 'portrait');
      view.root.updateMatrixWorld(true);
      const cells = cellRect(CHASSIS, itemCells(gun));
      const acrossZ = laneAxis(facingOf(gun)) === 'z';
      const box = new THREE.Box3();
      view.root.traverse((o) => {
        if (o instanceof THREE.Mesh && o.userData.partId === gun.part.id) box.union(new THREE.Box3().setFromObject(o));
      });
      expect(box.isEmpty(), `rot ${rot} stand`).toBe(false);
      const [lo, hi] = acrossZ ? [box.min.z, box.max.z] : [box.min.x, box.max.x];
      const [from, to] = acrossZ ? [cells.z0, cells.z1] : [cells.x0, cells.x1];
      expect(lo).toBeGreaterThanOrEqual(from - SLACK);
      expect(hi).toBeLessThanOrEqual(to + SLACK);
      const turn = (facingOf(gun) * Math.PI) / 180;
      const dir = view.muzzle(gun.part.id).dir;
      expect(dir.x * Math.cos(turn) + dir.z * Math.sin(turn)).toBeGreaterThan(0.9);
      view.dispose();
    }
  }, SLOW);
});
