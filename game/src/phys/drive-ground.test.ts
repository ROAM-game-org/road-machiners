import { beforeAll, describe, expect, it } from 'vitest';
import { RULES } from '../data/rules';
import { emptyWorld, uniformGround } from '../sim/testkit';
import type { MoveOrder, World } from '../sim/types';
import { angleDiff, dist } from '../sim/vec';
import { TERRAIN_TYPES } from '../data/terrain';
import { endTurn, setMoveOrder } from '../sim/world';
import { PHYSICS } from '../data/physics';
import { buildDrive, freeDrive, initPhysics, type Drive } from './drive';
import { physicsMove } from './turn';
import type { VehicleFrame } from './frames';
import { budget } from '../test/budget';
import { groundSpeed, vehicleStats } from '../sim/stats';
import { me, ordered, play, playYielding } from '../test/drive-kit';

beforeAll(async () => {
  await initPhysics();
});


describe('physics turns on slippery ground', () => {
  describe('mud driving', () => {
    const order: MoveOrder = { kind: 'through', dest: { x: 60, y: 30 } };
    let mudSkill0: World;
    let roadSkill0: World;
    let mudSkill5: World;

    beforeAll(async () => {
      const w = emptyWorld();
      uniformGround(w, 'mud');
      const mud = await playYielding(setMoveOrder(w, order), 3);
      mudSkill0 = mud.w;
      freeDrive(mud.d);
      const road = await playYielding(ordered(order), 3);
      roadSkill0 = road.w;
      freeDrive(road.d);
      w.player.ranks.driving = 5;
      mudSkill5 = w;
    }, budget(120_000));

    it('mud covers less ground than road at the same order', () => {
      expect(me(mudSkill0).pos.x - 30).toBeLessThan(me(roadSkill0).pos.x - 30);
    });

    it('a player at driving rank 5 keeps more of the mud grip than at rank 0', () => {
      const mud = TERRAIN_TYPES.mud.speed;
      expect(groundSpeed(vehicleStats(mudSkill5, me(mudSkill5)), mud)).toBeGreaterThan(groundSpeed(vehicleStats(mudSkill0, me(mudSkill0)), mud));
    });
  });

  describe('glass grip', () => {
    const SPEED = 6;

    function onGround(type: 'sand' | 'glass', order: MoveOrder, turns: number): World {
      const w = emptyWorld({ x: 20, y: 40 });
      uniformGround(w, type);
      w.vehicles[0].speed = SPEED;
      const { w: after, d } = play(setMoveOrder(w, order), turns);
      freeDrive(d);
      return after;
    }

    it('only glass and the mud grounds have less than full grip', () => {
      const slippery = Object.values(TERRAIN_TYPES).filter((t) => t.grip !== 1 || t.sideGrip !== 1).map((t) => t.id);
      expect(slippery).toEqual(['mud', 'dirtyWater', 'toxic', 'glass', 'blackMud']);
    });

    function meanSkid(type: 'sand' | 'glass'): number {
      let w = emptyWorld({ x: 20, y: 40 });
      uniformGround(w, type);
      w.vehicles[0].speed = SPEED;
      w = setMoveOrder(w, { kind: 'through', dest: { x: 30, y: 70 } });
      let d = buildDrive(w);
      const frames: VehicleFrame[] = [];
      for (let i = 0; i < 3; i++) {
        let next: Drive | null = null;
        w = endTurn(w, physicsMove(d, (r) => {
          next = r.next;
          frames.push(...r.frames[w.vehicles[0].id]);
        }));
        freeDrive(d);
        d = next!;
      }
      freeDrive(d);
      const skids = frames.slice(1).flatMap((f, i) => {
        const [a, b, q] = [frames[i].pos, f.pos, f.rot];
        if (Math.hypot(b.x - a.x, b.z - a.z) * PHYSICS.stepsPerSecond < 2) return [];
        const nose = Math.atan2(2 * (q.x * q.z - q.w * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
        return [Math.abs(angleDiff(Math.atan2(b.z - a.z, b.x - a.x), nose)) * (180 / Math.PI)];
      });
      return skids.reduce((s, x) => s + x, 0) / skids.length;
    }

    it('a turning truck skids sideways on glass and holds its line on sand', () => {
      expect(meanSkid('sand')).toBeLessThan(3);
      expect(meanSkid('glass')).toBeGreaterThan(10);
    });

    it('a braking truck slides further on glass, losing only the grip share of the speed it loses on sand', () => {
      const sand = onGround('sand', { kind: 'brake' }, 1);
      const glass = onGround('glass', { kind: 'brake' }, 1);
      expect(me(glass).pos.x).toBeGreaterThan(me(sand).pos.x);
      expect((SPEED - me(glass).speed) / (SPEED - me(sand).speed)).toBeCloseTo(TERRAIN_TYPES.glass.grip / TERRAIN_TYPES.sand.grip, 1);
    });

    it('a truck turns wider on glass than on sand with the same click', () => {
      const click: MoveOrder = { kind: 'through', dest: { x: 20, y: 80 } };
      const sand = onGround('sand', click, 1);
      const glass = onGround('glass', click, 1);
      expect(Math.abs(angleDiff(me(glass).heading, Math.PI / 2))).toBeGreaterThan(Math.abs(angleDiff(me(sand).heading, Math.PI / 2)));
    });

    it('a truck takes a side click slower on glass than on sand once its weak brakes have bitten', () => {
      const click: MoveOrder = { kind: 'through', dest: { x: 24, y: 60 } };
      const sand = onGround('sand', click, 2);
      const glass = onGround('glass', click, 2);
      expect(me(glass).speed).toBeLessThan(me(sand).speed * 0.8);
    });

    it('a truck sent to a point on glass still arrives and stops', () => {
      const dest = { x: 60, y: 40 };
      const after = onGround('glass', { kind: 'stopAt', dest }, 14);
      expect(dist(me(after).pos, dest)).toBeLessThan(RULES.arriveRadius * 2);
      expect(me(after).speed).toBeLessThan(0.5);
    });
  });
});
