import { afterEach, expect, it } from 'vitest';
import { START_KITS } from '../data/start';
import { TEST_MAP } from '../test/map';
import { defaultSetup } from './settings';
import { setLoadoutMemo } from './loadout-memo';
import { testDrive } from './testkit';
import { endTurn, newWorld } from './world';

afterEach(() => setLoadoutMemo(true));

function play(turns: number): { world: string; events: string } {
  let w = newWorld(1337, START_KITS.standard, TEST_MAP, defaultSetup('roaming'));
  const events: unknown[] = [];
  for (let i = 0; i < turns; i++) {
    w = endTurn(w, testDrive);
    events.push(w.events);
  }
  return { world: JSON.stringify(w), events: JSON.stringify(events) };
}

const played = new Map<boolean, { world: string; events: string }>();

function playWithMemo(on: boolean): { world: string; events: string } {
  setLoadoutMemo(on);
  const result = play(6);
  played.set(on, result);
  return result;
}

it('plays six turns of seed 1337 with the memo on', () => {
  expect(playWithMemo(true).world).not.toBe('');
});

it('plays six turns of seed 1337 to the same world and events with the memo off', () => {
  const off = playWithMemo(false);
  const on = played.get(true);
  if (!on) throw new Error('The memo-on run has not played');
  expect(off.events).toBe(on.events);
  expect(off.world).toBe(on.world);
});
