import { expect, it, vi } from 'vitest';
import { emptyWorld, addVehicle, npcBrain } from '../sim/testkit';
import { callVehicle } from '../sim/dialogue';
import { refreshVision } from '../sim/vision';
import type { World } from '../sim/types';
import { REGION } from '../data/region';
import { closeBenchCall, finishBenchDrive, mountainTown, noseApproach } from './bench';

function fixture() {
  const input = emptyWorld({ x: 30, y: 30 });
  const npc = addVehicle(input, 'independent', 'scout', ['stockEngine'], { x: 31, y: 30 });
  npc.brain = npcBrain('trader', npc.pos, ['trader']);
  refreshVision(input);
  let world = callVehicle(input, npc.id);
  const game = { get state() { return world; }, busy: false, apply: vi.fn((next: World) => { world = next; }) };
  return { game, npc };
}

it('ends an incidental call through the normal game command before continuing the bench', () => {
  const { game, npc } = fixture();
  const before = game.state;

  expect(closeBenchCall(game)).toBe(true);

  expect(game.state.player.call).toBe(null);
  expect(game.state.events).toContainEqual({ t: 'call', with: npc.id, outcome: 'ended' });
  expect(before.player.call?.with).toBe(npc.id);
  expect(game.apply).toHaveBeenCalledOnce();
  expect(closeBenchCall(game)).toBe(false);
  expect(game.apply).toHaveBeenCalledOnce();
});

it('leaves a playing turn untouched until playback ends', () => {
  const { game, npc } = fixture();
  game.busy = true;

  expect(closeBenchCall(game)).toBe(false);

  expect(game.state.player.call?.with).toBe(npc.id);
  expect(game.apply).not.toHaveBeenCalled();
});

it('stops automatic travel at the requested turn before waiting for playback', () => {
  const game = { state: emptyWorld(), busy: true };
  const target = game.state.turn + 6;
  const travel = { stopAuto: vi.fn(() => true) };
  expect(finishBenchDrive(game, target, travel)).toBe(false);
  expect(travel.stopAuto).not.toHaveBeenCalled();

  game.state.turn = target;
  expect(finishBenchDrive(game, target, travel)).toBe(false);
  expect(travel.stopAuto).toHaveBeenCalledWith(game.state);

  game.busy = false;
  expect(finishBenchDrive(game, target, travel)).toBe(true);
});

it('rejects a drive pass that advanced beyond the requested turn', () => {
  const game = { state: emptyWorld(), busy: false };
  const travel = { stopAuto: vi.fn(() => true) };
  expect(() => finishBenchDrive(game, game.state.turn - 1, travel)).toThrow('overshot');
});

it('drives the Nose scene past the mountain town on the full map', () => {
  const world = { terrain: { size: REGION.size } } as World;
  expect(mountainTown(world).def.id).toBe('nose');
});

it('refuses the Nose scene on a map too small to hold the town', () => {
  expect(() => mountainTown({ terrain: { size: 64 } } as World)).toThrow(/lies off/);
});

it('starts the two Nose passes on opposite sides of the town, each on the map', () => {
  const { def } = mountainTown({ terrain: { size: REGION.size } } as World);
  const west = noseApproach(def, 1);
  const east = noseApproach(def, -1);
  expect(west.x).toBeLessThan(def.pos.x);
  expect(east.x).toBeGreaterThan(def.pos.x);
  expect(east.x).toBeLessThan(REGION.size);
  expect(west.x).toBeGreaterThan(0);
});
