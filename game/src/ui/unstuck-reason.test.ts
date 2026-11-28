import { describe, expect, it } from 'vitest';
import { addVehicle, emptyWorld } from '../sim/testkit';
import { addState } from '../sim/states';
import { playerVehicle } from '../sim/damage';
import { resolve } from '../text/resolve';
import { lookReason, unstuckReason } from './unstuck-reason';

const say = (reason: ReturnType<typeof unstuckReason>) => (reason === null ? null : resolve(reason, 'en'));

describe('the reason Get unstuck is off', () => {
  it('is none for a free player', () => {
    expect(unstuckReason(emptyWorld(), false)).toBeNull();
  });

  it('names a scene first, then a knockout', () => {
    const w = emptyWorld();
    w.player.state = 'knockedOut';
    expect(say(unstuckReason(w, true))).toBe('Not during a scene');
    expect(say(unstuckReason(w, false))).toBe('Knocked out');
  });

  it('names giving up for a player who gave up, on Get unstuck and on looking around', () => {
    const w = emptyWorld();
    w.player.state = 'knockedOut';
    playerVehicle(w).defeat = { phase: 'out', turns: 0, unseen: 0, foes: [], gaveUp: true };
    expect(say(unstuckReason(w, false))).toBe('Gave up');
    expect(say(lookReason(w))).toBe('Gave up');
    expect(resolve(lookReason(w)!, 'ru')).toBe('Сдался');
  });

  it('names a fight', () => {
    const w = emptyWorld();
    const raider = addVehicle(w, 'independent', 'scout', ['stockEngine'], { x: 50, y: 30 });
    addState(w, 'combat', raider.id, playerVehicle(w).id, { kind: 'none' });
    expect(say(unstuckReason(w, false))).toBe('In a fight and not stuck');
    expect(resolve(unstuckReason(w, false)!, 'ru')).toBe('Вы в бою и не застряли');
  });

  it('is none for a held truck in a fight', () => {
    const w = emptyWorld();
    const raider = addVehicle(w, 'independent', 'scout', ['stockEngine'], { x: 50, y: 30 });
    addState(w, 'combat', raider.id, playerVehicle(w).id, { kind: 'none' });
    playerVehicle(w).strandedTurns = 1;
    expect(unstuckReason(w, false)).toBeNull();
  });

  it('names a harpoon line', () => {
    const w = emptyWorld();
    const other = addVehicle(w, 'independent', 'scout', ['stockEngine'], { x: 40, y: 30 });
    w.lines.push({ id: 'l1', from: playerVehicle(w).id, fromPart: 'p', to: other.id, toPart: 'q', length: 10, turnsLeft: 3 });
    expect(say(unstuckReason(w, false))).toBe('On a harpoon line');
  });
});
