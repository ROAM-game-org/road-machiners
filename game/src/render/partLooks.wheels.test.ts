import { describe, expect, it } from 'vitest';
import { CHASSIS } from '../data/chassis';
import { wheelMounts } from '../phys/body';
import { bodyOf, unitsOf } from '../sim/body';
import { TRUCK_LOOK, drawnWheelPoints, dualWheelPoints } from './partLooks';

describe('drawnWheelPoints', () => {
  it.each(Object.keys(CHASSIS))('%s: keeps the physics wheel order and height and pushes each wheel outward', (id) => {
    for (const unit of unitsOf(id)) {
      const physics = wheelMounts(unit.body, unit.index);
      const drawn = drawnWheelPoints(unit.body, unit.index);
      const tandem = unit.body.tandem ?? 0;
      expect(drawn).toHaveLength(physics.length + (unit.body.tandem === null ? 0 : 2));
      drawn.forEach((d, i) => {
        const own = physics[d.follows];
        expect(d.follows).toBe(i < physics.length ? i : d.follows);
        expect(d.x).toBe(i < physics.length ? own.x : own.x + tandem);
        expect(d.y).toBe(own.y);
        expect(Math.sign(d.z)).toBe(Math.sign(own.z));
        expect(Math.abs(d.z) - Math.abs(own.z)).toBeCloseTo(TRUCK_LOOK.wheelPush, 9);
      });
    }
  });

  it('draws the semi a second rear axle on each unit, ahead of its physics rear axle, that follows the rear wheel on its side', () => {
    for (const unit of unitsOf('semi')) {
      const physics = wheelMounts(unit.body, unit.index);
      const twins = drawnWheelPoints(unit.body, unit.index).slice(physics.length);
      expect(twins.map((t) => physics[t.follows].x < 0)).toEqual([true, true]);
      expect(twins.map((t) => Math.sign(t.z))).toEqual(twins.map((t) => Math.sign(physics[t.follows].z)));
    }
  });

  it('leaves the physics wheel points alone', () => {
    const body = bodyOf('scout');
    const before = JSON.stringify(wheelMounts(body, 0));
    drawnWheelPoints(body, 0);
    expect(JSON.stringify(wheelMounts(body, 0))).toBe(before);
  });
});

describe('dualWheelPoints', () => {
  const tires = (id: string) => unitsOf(id).reduce((sum, u) => sum + drawnWheelPoints(u.body, u.index).length + dualWheelPoints(u.body, u.index).length, 0);

  it('draws the tires the longbed, the semi and the sorokonoga models drew before', () => {
    expect(tires('longbed')).toBe(6);
    expect(tires('semi')).toBe(18);
    expect(tires('sorokonoga')).toBe(10);
  });

  it.each(Object.keys(CHASSIS))('%s: puts each dual beside a drawn wheel behind the centre, on its own side, clear of it, following the same physics wheel', (id) => {
    for (const unit of unitsOf(id)) {
      const drawn = drawnWheelPoints(unit.body, unit.index);
      const physics = wheelMounts(unit.body, unit.index);
      for (const dual of dualWheelPoints(unit.body, unit.index)) {
        const outer = drawn[dual.beside];
        expect(outer).toBeDefined();
        expect(dual.follows).toBe(outer.follows);
        expect(physics[dual.follows]).toBeDefined();
        expect(dual.x).toBe(outer.x);
        expect(outer.x).toBeLessThan(0);
        expect(Math.sign(dual.z)).toBe(Math.sign(outer.z));
        expect(Math.abs(outer.z) - Math.abs(dual.z)).toBeGreaterThanOrEqual(2 * unit.body.wheelHalfWidth);
      }
    }
  });

  it('gives a chassis with no dual step no duals', () => {
    expect(dualWheelPoints(bodyOf('scout'), 0)).toEqual([]);
  });
});
