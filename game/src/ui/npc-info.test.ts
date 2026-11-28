import { describe, expect, it } from 'vitest';
import { chooseOn } from '../sim/tracks';
import { STATE_TURNS } from '../data/npcs';
import { addVehicle, emptyWorld, npcBrain, sizedUp } from '../sim/testkit';
import { playerVehicle } from '../sim/damage';
import { corePart, hasLoot, isLoot } from '../sim/grid';
import type { GameEvent } from '../sim/types';
import { addState } from '../sim/states';
import { refreshVision } from '../sim/vision';
import { eventText, formatCardState, formatNpcActivity, formatNpcCargo, formatNpcMarked, formatNpcPass, formatNpcStates, formatNpcTraits, formatVehicleState } from './format';
import { PERK_NUMBERS } from '../data/skills';
import { makePart } from '../sim/factory';
import { addGoods, stowPart } from '../sim/inventory';
import { resetSeeAll, toggleSeeAll } from './see-all';
import type { World } from '../sim/types';
import { cloneWorld } from '../sim/world';
import type { Msg } from '../text/msg';
import { resolve } from '../text/resolve';

function en(msg: Msg): string;
function en(msg: Msg | null | undefined): string | null;
function en(msg: Msg | null | undefined): string | null {
  return msg ? resolve(msg, 'en') : null;
}

function lineEn(w: World, e: GameEvent): { text: string; cls: string } | null {
  const line = eventText(w, e);
  return line && { text: en(line.text), cls: line.cls };
}

it('shows a visible NPC goal as its reason in a sentence, without naming its target', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  const target = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 58, y: 58 });
  npc.brain = { ...npcBrain('scavenger', npc.pos, ['scavenger']), goals: [{ kind: 'flee', targetId: target.id, destination: target.pos, phase: 'travel', reason: 'avoidCostlyFight' }] };
  refreshVision(w);
  expect(en(formatNpcActivity(w, npc))).toBe('Avoid a costly fight');
  npc.pos = { x: 58, y: 55 };
  expect(en(formatNpcActivity(w, npc))).toBeNull();
});

it('shows a knocked-out NPC as knocked out instead of its last goal', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 32, y: 30 });
  npc.brain = { ...npcBrain('buggy', npc.pos, ['raider']), goals: [{ kind: 'fight', targetId: w.player.vehicleId, destination: null, phase: 'act', reason: 'robCargo' }] };
  npc.defeat = { phase: 'out', turns: 0, unseen: 0, foes: [], gaveUp: false };
  corePart(npc, 'cab').hp = 0;
  refreshVision(w);
  expect(en(formatNpcActivity(w, npc))).toBe('Knocked out');
});

it('shows an NPC that lies out with a working cab as having given up', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 32, y: 30 });
  npc.brain = npcBrain('buggy', npc.pos, ['raider']);
  npc.defeat = { phase: 'out', turns: 0, unseen: 0, foes: [], gaveUp: true };
  refreshVision(w);
  expect(en(formatNpcActivity(w, npc))).toBe('Gave up');
});

it('shows a seen NPC goal and its reason, and logs goal changes only with the full log flag', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  npc.brain = { ...npcBrain('scavenger', npc.pos, ['scavenger']), goals: [{ kind: 'flee', targetId: null, destination: null, phase: 'act', reason: 'avoidCostlyFight' }] };
  refreshVision(w);
  const event: GameEvent = { t: 'activity', vehicle: npc.id, previous: null, activity: 'flee', reason: 'avoidCostlyFight' };
  expect(en(formatNpcActivity(w, npc))).toBe('Avoid a costly fight');
  expect(eventText(w, event)).toBeNull();
  w.player.fullLog = true;
  expect(en(eventText(w, event)?.text)).toContain('flee — Avoid a costly fight');
});

it('shows NPC traits as one line with the read the driver perk', () => {
  const w = emptyWorld();
  w.player.perks.push('readDriver');
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  npc.brain = npcBrain('scavenger', npc.pos, ['scavenger', 'scumbag']);
  expect(en(formatNpcTraits(w, npc))).toBe('Traits: scavenger, scumbag');
});

it('hides NPC traits without the read the driver perk', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  npc.brain = npcBrain('scavenger', npc.pos, ['scavenger', 'scumbag']);
  expect(en(formatNpcTraits(w, npc))).toBeNull();
});

function loadedHauler() {
  const w = emptyWorld();
  const npc = addVehicle(w, 'independent', 'hauler', ['stockEngine'], { x: 32, y: 30 });
  npc.brain = npcBrain('trader', npc.pos, ['trader']);
  expect(addGoods(w, npc, 'salt', 2) + addGoods(w, npc, 'scrap', 1)).toBe(3);
  if (!stowPart(w, npc, makePart(w, 'mg', 0))) throw new Error('No room for the spare gun');
  return { w, npc };
}

it('shows the goods and spare parts of an NPC truck with the cargo eye perk', () => {
  const { w, npc } = loadedHauler();
  w.player.perks.push('cargoEye');
  expect(en(formatNpcCargo(w, npc))).toBe('Cargo: Salt ×2, Scrap metal ×1. Spares: MG turret');
});

it('shows an empty NPC truck as empty with the cargo eye perk', () => {
  const w = emptyWorld();
  w.player.perks.push('cargoEye');
  const npc = addVehicle(w, 'independent', 'hauler', ['stockEngine'], { x: 32, y: 30 });
  expect(en(formatNpcCargo(w, npc))).toBe('Cargo: empty');
});

it('hides NPC cargo without the cargo eye perk', () => {
  const { w, npc } = loadedHauler();
  expect(en(formatNpcCargo(w, npc))).toBeNull();
});

it('shows NPC traits and cargo without the perks under see all, and hides them again after it', () => {
  const { w, npc } = loadedHauler();
  resetSeeAll();
  toggleSeeAll();
  expect(en(formatNpcTraits(w, npc))).toBe('Traits: trader');
  expect(en(formatNpcCargo(w, npc))).toBe('Cargo: Salt ×2, Scrap metal ×1. Spares: MG turret');
  expect(en(formatNpcMarked(w, npc))).toBeNull();
  toggleSeeAll();
  expect(formatNpcTraits(w, npc)).toBeNull();
  expect(formatNpcCargo(w, npc)).toBeNull();
});

it('shows no mark line on an unmarked truck with the spotter perk', () => {
  const w = emptyWorld();
  w.player.perks.push('spotter');
  const npc = addVehicle(w, 'independent', 'hauler', ['stockEngine'], { x: 32, y: 30 });
  expect(en(formatNpcMarked(w, npc))).toBeNull();
});

it('shows the turns a mark has left', () => {
  const w = emptyWorld();
  w.player.perks.push('spotter');
  const npc = addVehicle(w, 'independent', 'hauler', ['stockEngine'], { x: 32, y: 30 });
  w.player.marked = [{ vehicleId: npc.id, until: w.turn + PERK_NUMBERS.spotter.turns }];
  expect(en(formatNpcMarked(w, npc))).toBe(`Marked: ${PERK_NUMBERS.spotter.turns} seconds left`);
});

it('shows no mark line without the spotter perk', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'independent', 'hauler', ['stockEngine'], { x: 32, y: 30 });
  expect(en(formatNpcMarked(w, npc))).toBeNull();
});

it('fails loudly for a vehicle with no NPC brain', () => {
  const w = emptyWorld();
  expect(() => en(formatNpcTraits(w, playerVehicle(w)))).toThrow('has no NPC brain');
});

it('lists every state toward the player, with turns left', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  const other = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 40, y: 40 });
  npc.brain = npcBrain('scavenger', npc.pos, ['scavenger']);
  addState(w, 'feud', npc.id, me.id, { kind: 'feud', robbery: true }).turnsLeft = 7;
  addState(w, 'turnedDown', npc.id, me.id, { kind: 'none' });
  addState(w, 'revenge', npc.id, me.id, { kind: 'none' });
  addState(w, 'truce', npc.id, me.id, { kind: 'none' }).turnsLeft = 3;
  addState(w, 'feud', npc.id, other.id, { kind: 'feud', robbery: false });
  expect(formatNpcStates(w, npc).map(en)).toEqual(['Feud with you, 7 seconds', 'You turned down its tow', `Wants revenge on you, ${STATE_TURNS.revenge!.toLocaleString('en-US')} seconds`, 'Truce with you, 3 seconds']);
});

it('shows one In combat line for combat held by the NPC toward the player', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 32, y: 30 });
  addState(w, 'combat', npc.id, me.id, { kind: 'none' }).turnsLeft = STATE_TURNS.combat;
  expect(formatNpcStates(w, npc).map(en)).toEqual([`In combat, ${STATE_TURNS.combat} seconds`]);
});

it('shows In combat when only the player holds the combat state', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 32, y: 30 });
  addState(w, 'combat', me.id, npc.id, { kind: 'none' }).turnsLeft = 4;
  expect(formatNpcStates(w, npc).map(en)).toEqual(['In combat, 4 seconds']);
});

it('merges combat in both directions into one line with the most turns left', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 32, y: 30 });
  addState(w, 'combat', npc.id, me.id, { kind: 'none' }).turnsLeft = 3;
  addState(w, 'combat', me.id, npc.id, { kind: 'none' }).turnsLeft = 8;
  expect(formatNpcStates(w, npc).map(en)).toEqual(['In combat, 8 seconds']);
});

it('ignores combat between the NPC and a third truck', () => {
  const w = emptyWorld();
  const npc = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 32, y: 30 });
  const other = addVehicle(w, 'independent', 'hauler', [], { x: 40, y: 40 });
  addState(w, 'combat', npc.id, other.id, { kind: 'none' });
  expect(formatNpcStates(w, npc).map(en)).toEqual([]);
});

it('reads In combat, 1 second at one turn left', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 32, y: 30 });
  addState(w, 'combat', npc.id, me.id, { kind: 'none' }).turnsLeft = 1;
  expect(formatNpcStates(w, npc).map(en)).toEqual(['In combat, 1 second']);
});

it('tells a tow offer from a running tow', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  npc.brain = npcBrain('trader', npc.pos, ['trader']);
  const tow = addState(w, 'tow', npc.id, me.id, { kind: 'tow', site: 'x', fee: 10, waived: 0, hitched: false });
  expect(formatNpcStates(w, npc).map(en)).toEqual(['Tow offer to you']);
  tow.data = { kind: 'tow', site: 'x', fee: 10, waived: 0, hitched: true };
  expect(formatNpcStates(w, npc).map(en)).toEqual(['Towing you']);
});

it('keeps hostility and feud changes with the player out of the log', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  const feud = addState(w, 'feud', npc.id, me.id, { kind: 'feud', robbery: true });
  const backedOff = addState(w, 'backedOff', npc.id, me.id, { kind: 'none' });
  expect(eventText(w, { t: 'hostile', vehicle: npc.id, against: me.id })).toBeNull();
  for (const ending of ['expired', 'fulfilled', 'broken'] as const) expect(eventText(w, { t: 'stateEnded', state: feud, ending })).toBeNull();
  expect(eventText(w, { t: 'stateEnded', state: backedOff, ending: 'expired' })).toBeNull();
  expect(eventText(w, { t: 'patch', patcher: npc.id, client: me.id, outcome: 'lapsed' })).toBeNull();
});

it('logs no state ending for tow states or states between NPCs', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  const other = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 40, y: 40 });
  const tow = addState(w, 'tow', npc.id, me.id, { kind: 'tow', site: 'x', fee: 10, waived: 0, hitched: true });
  const feud = addState(w, 'feud', npc.id, other.id, { kind: 'feud', robbery: false });
  expect(eventText(w, { t: 'stateEnded', state: tow, ending: 'fulfilled' })).toBeNull();
  expect(eventText(w, { t: 'stateEnded', state: feud, ending: 'expired' })).toBeNull();
});

describe('events far from the player', () => {
  const setup = () => {
    const w = emptyWorld();
    const a = addVehicle(w, 'independent', 'scout', [], { x: 58, y: 55 });
    const b = addVehicle(w, 'scrapjaw', 'buggy', [], { x: 58, y: 57 });
    refreshVision(w);
    w.player.contacts = [];
    const cab = corePart(a, 'cab');
    const events: GameEvent[] = [
      { t: 'partDisabled', vehicle: a.id, part: cab.id },
      { t: 'destroyed', vehicle: a.id, by: b.id },
      { t: 'towHitched', by: a.id, client: b.id, site: 'kiln' },
      { t: 'towDone', by: a.id, client: b.id, fee: 12 },
      { t: 'towDropped', by: a.id, client: b.id, reason: 'danger' },
    ];
    return { w, a, events };
  };

  it('give no line when the player does not see them', () => {
    const { w, events } = setup();
    for (const e of events) expect(eventText(w, e)).toBeNull();
  });

  it('give no line when the player only detects a vehicle in them', () => {
    const { w, a, events } = setup();
    w.player.contacts = [{ vehicleId: a.id, center: a.pos, radius: 3, sources: ['sound'], loudness: 10 }];
    for (const e of events) expect(eventText(w, e)).toBeNull();
  });

  it('give a line when the player sees a vehicle in them', () => {
    const { w, a, events } = setup();
    a.pos = { x: 32, y: 30 };
    for (const e of events) expect(eventText(w, e)).not.toBeNull();
  });

  it('give a line with the full log on', () => {
    const { w, events } = setup();
    w.player.fullLog = true;
    for (const e of events) expect(eventText(w, e)).not.toBeNull();
  });
});

it('says a perk can be picked when a skill reaches a perk level', () => {
  const w = emptyWorld();
  expect(en(eventText(w, { t: 'skillUp', skill: 'driving', level: 2 })?.text)).toBe('Driving rank 2 bought. Perk ready.');
  expect(en(eventText(w, { t: 'skillUp', skill: 'driving', level: 3 })?.text)).toBe('Driving rank 3 bought.');
});

it('names both trucks, the destination and the fee in a tow between NPCs', () => {
  const w = emptyWorld();
  const tower = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
  const client = addVehicle(w, 'independent', 'hauler', [], { x: 34, y: 30 });
  tower.brain = { ...npcBrain('scavenger', tower.pos, ['scavenger']), driver: 'Gus Wick' };
  client.brain = { ...npcBrain('trader', client.pos, ['trader']), driver: 'Cal Rusk' };
  refreshVision(w);
  expect(lineEn(w, { t: 'towHitched', by: tower.id, client: client.id, site: 'kiln' })).toEqual({ text: 'Scavenger Gus Wick takes Trader Cal Rusk in tow to Kiln Camp.', cls: 'dim' });
  expect(lineEn(w, { t: 'towDone', by: tower.id, client: client.id, fee: 13 })).toEqual({ text: 'Scavenger Gus Wick tows Trader Cal Rusk in and takes 13 M\'s.', cls: 'dim' });
  expect(lineEn(w, { t: 'towDropped', by: tower.id, client: client.id, reason: 'danger' })).toEqual({ text: 'Scavenger Gus Wick drops the tow of Trader Cal Rusk.', cls: 'dim' });
  expect(lineEn(w, { t: 'towDone', by: tower.id, client: w.player.vehicleId, fee: 12 })).toEqual({ text: 'Scavenger Gus Wick tows you into town and takes 12 M\'s.', cls: 'bad' });
});

describe('vehicle state line', () => {
  it('says nothing about motion on the player card, since the dial shows speed', () => {
    const w = emptyWorld();
    expect(formatCardState(w, w.vehicles[0])).toBeNull();
  });

  it('reads Parked for a truck too slow to show on the dial', () => {
    const w = emptyWorld();
    const npc = addVehicle(w, 'independent', 'hauler', [], { x: 32, y: 30 });
    npc.brain = npcBrain('trader', npc.pos, ['trader']);
    npc.speed = 0.001;
    expect(en(formatVehicleState(w, npc))?.startsWith('Parked')).toBe(true);
  });

  it('reads Parked for a truck at rest', () => {
    const w = emptyWorld();
    const npc = addVehicle(w, 'independent', 'hauler', [], { x: 32, y: 30 });
    npc.brain = npcBrain('trader', npc.pos, ['trader']);
    npc.speed = 0;
    expect(en(formatVehicleState(w, npc))).toBe('Parked');
  });

  it('says nothing for a moving truck with no brain', () => {
    const w = emptyWorld();
    const npc = addVehicle(w, 'independent', 'hauler', [], { x: 32, y: 30 });
    npc.speed = 2;
    expect(formatVehicleState(w, npc)).toBeNull();
    expect(formatCardState(w, npc)).toBeNull();
  });

  it('reads the shut-down turns, the activity and the states of a moving truck, joined by full stops', () => {
    const w = emptyWorld();
    const me = playerVehicle(w);
    const npc = addVehicle(w, 'independent', 'scout', [], { x: 32, y: 30 });
    npc.brain = { ...npcBrain('scavenger', npc.pos, ['scavenger']), goals: [{ kind: 'flee', targetId: null, destination: null, phase: 'act', reason: 'avoidCostlyFight' }] };
    npc.speed = 2;
    npc.shutDown = { from: w.turn, until: w.turn + 2 };
    addState(w, 'turnedDown', npc.id, me.id, { kind: 'none' });
    refreshVision(w);
    expect(en(formatVehicleState(w, npc))).toBe('Shut down, 2 seconds. Avoid a costly fight. You turned down its tow');
  });

  it('leaves out the activity and states for a truck with no brain', () => {
    const w = emptyWorld();
    const npc = addVehicle(w, 'independent', 'hauler', [], { x: 32, y: 30 });
    npc.speed = 0;
    expect(en(formatVehicleState(w, npc))).toBe('Parked');
  });
});

describe('the pass line of a hunting raider', () => {
  function hunter() {
    const w = emptyWorld();
    const npc = addVehicle(w, 'scrapjaw', 'buggy', ['mg', 'stockEngine'], { x: 32, y: 30 });
    npc.brain = { ...npcBrain('buggy', npc.pos, ['raider']), goals: [{ kind: 'raid', targetId: null, destination: null, phase: 'act', reason: 'watchedRoad' }] };
    refreshVision(w);
    return { w, npc, player: playerVehicle(w) };
  }

  it('says why a raider that chose to keep on the player lets them pass', () => {
    const { w, npc, player } = hunter();
    addGoods(w, player, 'scrap', 2);
    chooseOn(w, npc, player.id, player.pos, 'keep', true);
    expect(en(formatNpcPass(w, npc))).toMatch(/^Lets you pass: /);
  });

  it('says there is nothing worth taking when the player has no loot', () => {
    const { w, npc, player } = hunter();
    player.items = player.items.filter((item) => !isLoot(player.chassisId, item));
    expect(hasLoot(player)).toBe(false);
    sizedUp(w, npc, player);
    expect(en(formatNpcPass(w, npc))).toBe('Lets you pass: nothing worth taking');
  });

  it('shows nothing for a raider that has not chosen, or is not hunting', () => {
    const { w, npc, player } = hunter();
    addGoods(w, player, 'scrap', 2);
    expect(formatNpcPass(w, npc)).toBeNull();
    chooseOn(w, npc, player.id, player.pos, 'keep', true);
    npc.brain!.goals = [{ kind: 'sell', targetId: null, destination: null, phase: 'travel', reason: 'sellCargo' }];
    expect(formatNpcPass(w, npc)).toBeNull();
  });

  it('draws no randomness and changes nothing', () => {
    const { w, npc, player } = hunter();
    addGoods(w, player, 'scrap', 2);
    chooseOn(w, npc, player.id, player.pos, 'keep', true);
    const before = cloneWorld(w);
    formatNpcPass(w, npc);
    expect(w).toEqual(before);
  });

  it('logs a passed prey only with the full log flag', () => {
    const { w, npc, player } = hunter();
    const event: GameEvent = { t: 'preyPassed', vehicle: npc.id, prey: player.id, reason: 'poorLoad' };
    expect(eventText(w, event)).toBeNull();
    w.player.fullLog = true;
    expect(lineEn(w, event)?.text).toContain('load not worth the risk');
  });
});

it('logs a driver joining a fight over the player and a standing band change, red when it goes against the player', () => {
  const w = emptyWorld();
  const me = playerVehicle(w);
  const npc = addVehicle(w, 'bowl', 'scout', [], { x: 32, y: 30 });
  npc.brain = npcBrain('bowlFarmer', npc.pos, ['lawman']);
  const victim = addVehicle(w, 'bowl', 'scout', [], { x: 34, y: 30 });
  const against = eventText(w, { t: 'joins', vehicle: npc.id, against: me.id, victim: victim.id })!;
  expect(en(against.text)).toMatch(/joins the fight$/);
  expect(against.cls).toBe('bad');
  const wary = eventText(w, { t: 'standing', faction: 'bowl', band: 'unfriendly', cause: { kind: 'drift', toward: 'up' } })!;
  expect(en(wary.text)).toBe('Bowl now treats you as wary. Old grudges fade with time.');
  expect(wary.cls).toBe('bad');
  const deed = eventText(w, { t: 'standing', faction: 'bowl', band: 'friendly', cause: { kind: 'deed', deed: 'towed' } })!;
  expect(en(deed.text)).toBe('Bowl now treats you as friendly. You towed one of their drivers.');
  expect(deed.cls).toBe('good');
  const settled = eventText(w, { t: 'standing', faction: 'bowl', band: 'unfriendly', cause: { kind: 'settled' } })!;
  expect(en(settled.text)).toBe('Bowl now treats you as wary');
});
