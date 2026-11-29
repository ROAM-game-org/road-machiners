
import { keyPress } from './control-sound';
import type { LineId } from '../data/dialogue';
import { HIRE } from '../data/npc-behavior';
import { playerVehicle, vehicleById } from '../sim/damage';
import { gaveUp, isKnockedOut } from '../sim/defeat';
import { callVehicle, chooseOption, currentOptions, hangUp, honk } from '../sim/dialogue';
import type { CallVar, CallVars, GameEvent, Vehicle, World } from '../sim/types';
import { playerSees } from '../sim/vision';
import { playerCanAct } from '../sim/world';
import { language, say } from '../text/language';
import { byId, concat, list, num, SPACE, t, type Msg } from '../text/msg';
import { fullName, goodLower, hoursSpan, lineKey, partName, refusalText, siteName, unitCount, vehicleTitle } from '../text/names';
import { schemaOf } from '../text/resolve';
import { modeRules } from '../sim/settings';
import { el, isBrowserChord, panel, topCenter } from './dom';
import { directionsText } from './directions-text';
import { gridSquareText, vehicleName, type LogLine } from './format';
import { renderLine } from './quest-text';
import { agoText, compassText, distanceText, fuelLiters, moneyM, moneyMsg } from './units';

const money = (amount: number): Msg => t('call.money', { amount: moneyM(amount) });

function dealText(v: Extract<CallVar, { kind: 'deal' }>): Msg {
  const parts = unitCount('part', v.parts);
  if (v.deal === 'free') return t(`deal.free.${v.patcher}`, { parts });
  return t(`deal.${v.deal}.${v.patcher}`, { price: money(v.price), parts });
}

function pricesText(v: Extract<CallVar, { kind: 'prices' }>): Msg {
  return list(v.goods.map((g) => t('call.price', { good: goodLower(g.good), buy: money(g.buy), sell: money(g.sell) })));
}

export function aidWords(fuel: number, supplies: number): Msg {
  const parts = [
    ...(fuel > 0 ? [t('call.fuel', { liters: fuelLiters(fuel) })] : []),
    ...(supplies > 0 ? [t('call.supplies', { n: supplies })] : []),
  ];
  if (parts.length === 0) throw new Error('Aid of no fuel and no supplies is never named in a line');
  return parts.length === 2 ? t('call.aid', { fuel: parts[0], supplies: parts[1] }) : parts[0];
}

export function tipText(v: Extract<CallVar, { kind: 'tip' }>): Msg {
  if (!v.tip) return t('tip.none');
  const words = { site: siteName(v.tip.shop), subject: byId(`good.${v.tip.good}.subject`) };
  return v.tip.dear ? t('tip.dear', words) : t('tip.cheap', words);
}

type Told = Extract<CallVar, { kind: 'sightings' }>['told'][number];

function toldText(v: Told): Msg {
  const driver = fullName(v.driver);
  if (!v.seen) return t('sighting.none', { driver });
  const { bearing, tiles, turns, heading } = v.seen;
  return t('sighting.seen', { driver, ago: agoText(turns), distance: distanceText(tiles), bearing: compassText(bearing), heading: compassText(heading) });
}

export function sightingsText(v: Extract<CallVar, { kind: 'sightings' }>): Msg {
  return concat(v.told.flatMap((x, i) => (i === 0 ? [toldText(x)] : [SPACE, toldText(x)])));
}

export function haulText(v: Extract<CallVar, { kind: 'haul' }>): Msg {
  const names = [
    ...Object.entries(v.goods).map(([good, n]) => t('call.haulGood', { n, good: goodLower(good) })),
    ...v.parts.map((id) => t('call.haulPart', { part: partName(id) })),
  ];
  if (names.length === 0) throw new Error('An empty haul is never named in a line');
  return list(names);
}

type VarText = { [K in CallVar['kind']]: (v: Extract<CallVar, { kind: K }>) => Msg };

const VAR_TEXT: VarText = {
  town: (v) => siteName(v.id),
  site: (v) => siteName(v.id),
  money: (v) => money(v.amount),
  distance: (v) => distanceText(v.tiles),
  bearing: (v) => compassText(v.rad),
  square: (v) => gridSquareText(v),
  count: (v) => unitCount(v.unit, v.n),
  deal: dealText,
  prices: pricesText,
  aid: (v) => aidWords(v.fuel, v.supplies),
  haul: haulText,
  tip: tipText,
  sightings: sightingsText,
  line: (v) => lineText(v.line, {}),
  directions: (v) => directionsText(v.steps),
  answer: () => { throw new Error('A rolled answer is never shown in a line'); },
};

function formatVar<K extends CallVar['kind']>(v: Extract<CallVar, { kind: K }>): Msg {
  return (VAR_TEXT[v.kind as K] as (x: typeof v) => Msg)(v);
}

export const DERIVED_VARS: Record<string, () => Msg> = { span: () => hoursSpan(HIRE.turns) };

export function lineText(id: LineId, vars: CallVars): Msg {
  const key = lineKey(id);
  const params = Object.keys(schemaOf(key)).map((name) => {
    const derived = DERIVED_VARS[name];
    if (derived) return [name, derived()] as const;
    const v = vars[name];
    if (!v) throw new Error(`Line ${id} needs the call value ${name}`);
    return [name, formatVar(v)] as const;
  });
  return byId(key, Object.fromEntries(params));
}

function isTyping(): boolean {
  return document.activeElement?.matches('input, select, textarea') ?? false;
}

export function callError(w: World, id: string): Msg | null {
  const v = w.vehicles.find((x) => x.id === id);
  if (!playerCanAct(w)) return refusalText(w, { id: 'cannotAct' });
  if (!v?.brain) return refusalText(w, { id: 'noTruck' });
  const downed = downedCallText(v);
  if (downed) return downed;
  return playerSees(w, v.pos) ? null : refusalText(w, { id: 'unseen' });
}

function downedCallText(v: Vehicle): Msg | null {
  if (!isKnockedOut(v)) return null;
  return t(gaveUp(v) ? 'call.gaveUp' : 'call.knockedOut');
}

export function canCall(w: World, id: string): boolean {
  return modeRules(w).radio && callError(w, id) === null;
}

export type DialogueHost = {
  world(): World;
  talk(next: World): void;
  inspected(): string | null;
  busy(): boolean;
  sceneBusy(): boolean;
  whenTurnEnds(action: () => void, key?: string): void;
  menuOpen(): boolean;
  commit(next: World): void;
  log(next: World): void;
  playHorn(vehicleId: string, delayMs: number): void;
};

const HONK_REPLY_MS = 500;

class Horn {
  private queued = false;

  constructor(private readonly host: DialogueHost) {}

  sound(): void {
    if (!this.host.busy()) return this.send(false);
    if (this.queued) return;
    this.queued = true;
    this.host.playHorn(playerVehicle(this.host.world()).id, 0);
  }

  flush(): void {
    if (this.queued && playerCanAct(this.host.world())) this.send(true);
    this.queued = false;
  }

  private send(ownHornPlayed: boolean): void {
    const before = this.host.world();
    const next = honk(before);
    this.host.log(next);
    this.host.commit({ ...next, events: [...before.events, ...next.events], removed: before.removed });
    const honks = next.events.filter((e): e is Extract<GameEvent, { t: "honk" }> => e.t === "honk");
    honks.forEach((e, i) => {
      if (i > 0 || !ownHornPlayed) this.host.playHorn(e.vehicle, i * HONK_REPLY_MS);
    });
  }
}


const KEY_DIGITS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9'];

export class DialoguePanel {
  private readonly root = panel('dialogue notice hud-panel', topCenter());
  private readonly horn: Horn;
  private drawn = '';

  constructor(private readonly host: DialogueHost, private readonly callKey: () => HTMLElement | null = () => null) {
    this.horn = new Horn(host);
    this.root.style.display = 'none';
    this.root.setAttribute('role', 'dialog');
    this.root.addEventListener('click', () => this.root.classList.add('qt-done'));
    window.addEventListener('keydown', (e) => this.onKey(e), true);
  }

  render(w: World, shown = true): void {
    const call = shown ? w.player.call : null;
    this.root.style.display = call ? '' : 'none';
    if (!call) {
      this.drawn = '';
      return this.root.replaceChildren();
    }
    const offered = currentOptions(w);
    const key = JSON.stringify([call, offered.map((o) => [o.line, o.seen === true]), language()]);
    if (key === this.drawn) return;
    this.drawn = key;
    const npc = vehicleById(w, call.with);
    this.root.classList.remove('qt-done');
    const options = offered.map((o, i) => {
      const short = o.short ? t('trade.needMore', { price: moneyMsg(o.short) }) : null;
      return el('button', { class: o.seen ? 'screen-line dialogue-option seen' : 'screen-line dialogue-option', 'aria-disabled': short ? 'true' : undefined, title: short ?? undefined, onclick: () => short || this.choose(i) }, el('span', { class: 'option-key' }, num(i + 1, 'int')), el('span', { class: 'option-line' }, lineText(o.line, call.vars)));
    });
    const line = renderLine(`“${say(lineText(call.line.line, call.line.vars))}”`, ['reveal:word'], 0).el;
    line.classList.add('dialogue-line', 'screen-block');
    this.root.replaceChildren(el('div', { class: 'hud-panel-head' }, el('h3', { class: 'tape' }, vehicleTitle(w, npc))), line, el('div', { class: 'dialogue-options screen-block' }, ...options));
  }

  private onKey(e: KeyboardEvent): void {
    if (isBrowserChord(e) || isTyping() || this.host.menuOpen()) return;
    if (this.host.busy()) return this.onBusyKey(e);
    const handled = this.host.world().player.call ? this.onCallKey(e.code) : this.onFreeKey(e.code);
    if (handled) e.stopImmediatePropagation();
  }

  private onFreeKey(code: string): boolean {
    if (code === 'KeyT') return this.callInspected(true);
    return code === 'KeyH' && this.honk();
  }

  flushHorn(): void {
    this.horn.flush();
  }

  private onBusyKey(e: KeyboardEvent): void {
    if (e.code === 'KeyH' && this.honk()) e.stopImmediatePropagation();
    if (e.code === 'KeyT' && !this.host.sceneBusy()) {
      this.host.whenTurnEnds(() => this.callInspected(true));
      e.stopImmediatePropagation();
    }
  }

  honk(): boolean {
    if (!playerCanAct(this.host.world()) || !modeRules(this.host.world()).radio) return false;
    this.horn.sound();
    return true;
  }

  private onCallKey(code: string): boolean {
    if (code === 'Escape') {
      this.host.talk(hangUp(this.host.world()));
      return true;
    }
    const index = KEY_DIGITS.indexOf(code);
    const offered = currentOptions(this.host.world());
    if (index >= 0 && index < offered.length && !offered[index].short) this.chooseByKey(index);
    return index >= 0;
  }

  private chooseByKey(index: number): void {
    keyPress(this.root.querySelectorAll<HTMLElement>('.dialogue-option')[index] ?? null);
    this.choose(index);
  }

  private choose(index: number): void {
    this.host.talk(chooseOption(this.host.world(), index));
  }

  callInspected(byKey = false): boolean {
    const id = this.host.inspected();
    if (!id || !canCall(this.host.world(), id)) return false;
    if (byKey) keyPress(this.callKey());
    this.host.talk(callVehicle(this.host.world(), id));
    return true;
  }
}

type Name = (id: string) => Msg;

export function cargoHandedLine(e: Extract<GameEvent, { t: 'holdUp' }>, me: string, name: Name): LogLine | null {
  const value = moneyMsg(e.value);
  if (e.victim === me) return { text: t('log.cargoHandedOver', { who: name(e.robber), value }), cls: 'bad' };
  if (e.robber === me) return { text: t('log.cargoHandedYou', { who: name(e.victim), value }), cls: 'good' };
  return null;
}

export function truceLine(e: Extract<GameEvent, { t: 'truce' }>, me: string, name: Name): LogLine | null {
  if (e.a !== me && e.b !== me) return null;
  const who = name(e.a === me ? e.b : e.a);
  return { text: e.fee > 0 ? t('log.trucePaid', { who, fee: moneyMsg(e.fee) }) : t('log.truce', { who }), cls: '' };
}

export function standDownLine(e: Extract<GameEvent, { t: 'standDown' }>, me: string, name: Name): LogLine | null {
  if (e.loser === me) return { text: t('log.standDownYou', { who: name(e.winner) }), cls: 'bad' };
  if (e.winner === me) return { text: t('log.standDownThem', { who: name(e.loser) }), cls: 'good' };
  return null;
}

export function pleaText(world: World, e: Extract<GameEvent, { t: 'plea' }>): LogLine | null {
  const me = world.player.vehicleId;
  if (e.from === me || e.to === me) return null;
  const who = { who: vehicleName(world, e.from), to: vehicleName(world, e.to) };
  return { text: t(`log.plea.${e.plea}.${e.accepted ? 'granted' : 'refused'}`, who), cls: 'dim' };
}
