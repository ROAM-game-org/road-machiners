
import { keyPress } from "./control-sound";
import { runCommand } from "./run-command";
import { GOOD_IDS } from "../data/goods";
import { CONTRACTS, shopDef, type ShopDef } from "../data/market";
import { RULES } from "../data/rules";
import type { TruckPaint } from "../data/chassis";
import { playerVehicle } from "../sim/damage";
import {
  buyChassis,
  paintPrice,
  repaint,
  buyGood,
  buyStockPart,
  buySupply,
  buyTruckGood,
  buyTruckPart,
  buyTruckSupply,
  chassisPrice,
  endTrade,
  enterTown,
  getLotTradePrice,
  partTradePrice,
  repairAll,
  repairBasics,
    sellGood,
  sellPart,
  sellPrice,
  sellTruckGood,
  sellTruckPart,
  supplyRoom,
  fillableUnits,
  truckSupplyRate,
  rationing,
  serviceRoom,
  canTradeWith,
  garageChassis,
  truckGoodPrice,
  truckPartPrice,
  truckGoodsForSale,
  truckSupplyForSale,
  truckSupplyPrice,
  type Supply,
} from "../sim/economy";
import { freeCells, goodsCount, mountCellsOf } from "../sim/grid";
import { canStowPart, cargoRoom, spareParts, tradedSpares } from "../sim/inventory";
import { fitsClaim } from "../sim/claims";
import { acceptContract, deliverContract, goodStock, handInSite, haulShort, isMet, onOrder, spareGoods, searchRefusal, shopAt, shopState, type Contract, type SearchRefusal, type ShopState } from "../sim/market";
import { escortBlocked, escortFit } from "../sim/escort-job";
import type { PartInstance, Vehicle, World } from "../sim/types";
import { compareBase, createIcon, createItemTipIcon, itemTip, type IconName } from "./cards";
import { PartRows, type PartRow } from "./part-rows";
import { filteredStock, garageHead, garagePartRow, GARAGE_TABS, goodSellCell, paintBody, partList, sellPartsBody, stockFilterChips, type GarageList, type GarageTab, type StockFilter } from "./garage-tabs";
import { RowSlots, type SlotRow } from "./row-slots";
import { buyButton, caption, countCell, deskBody, goodsClass, goodsHead, keepFocus, lotLabel, marketHints, newsWell, owedTitle, priceHead, profitCell, recipeLine, stockedGoodName, untradedHeld, suppliesHead, tradeEstimate, limitedSupplyRow, serviceSupplyRow, reasonButton, rowButton, screenButton, repairBar, shortBy, supplyAmount, supplyCap, supplyLine, truckRows, sellButton, type PriceHint } from "./shop-rows";
import { chipEl, truckChips } from "./chip";
import { el, isBrowserChord, panel } from "./dom";
import { ArtBand } from "./art-band";
import { callError } from "./dialogue";
import { TOWN_ART } from "../data/quest-art";
import type { TownSection } from "../data/quests";
import { barDrivers, pickTownSection, townPlaces } from "../sim/quests";
import { callVehicle } from "../sim/dialogue";
import { hostileToPlayer } from "../sim/world";
import { escortStatusText, gameHours, GOODS_COLUMNS, surveyPlacesLeft } from "./format";
import { InventoryView } from "./inventory";
import { boardHeldRow, offerRow } from "./contract-row";
import { acceptRefusal, boardFull, fullBoardReason, needCell } from "./contract-board";
import { buyChart, chartsOnSale, type SheetOffer } from "../sim/charts";
import { gridSquareArea, gridSquareOf, sameGridSquare, type GridSquare } from "../sim/map-grid";
import { REGION } from "../data/region";
import { mapScene, MapView, observeBox } from "./map-view";
import { toPx, type Viewport } from "./map-geometry";
import { token } from "./tokens";
import { QUESTS, startQuest } from "../sim/quests";
import { localsAt, localsIn } from "../sim/dialogue-rules";
import type { UiHost } from "./host";
import { moneyEl, moneyMsg } from "./units";
import { ODD_JOBS } from "../data/odd-jobs";
import { oddJobsBlock, oddJobsPay, startOddJobs } from "../sim/odd-jobs";
import { list, num, t, type Msg } from "../text/msg";
import { canteenName, driverName, factionName, goodName, localName, localRole, placeProse, refusalText, siteName, templateName, townHeading, vehicleTitle } from "../text/names";
import { commandFailure, stanceTag } from "./format";
import { seesAll } from "./see-all";
import { ESCAPE, keyTip } from "./input-mode";
import { deskAt } from "../sim/crime";

export type Tab = "people" | "market" | "buyParts" | "sellParts" | "trucks" | "paint" | "contracts";

type ShopColumn = { head: HTMLElement[]; body: HTMLElement; screen: boolean };




export const GARAGE_ONLY: GarageTab[] = ["trucks", "paint"];

const CHARTS_SIZE = 640;

const CHOICE_KEYS = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"];

type TownPage = TownSection | null;

type ClosedAt = { shopId: string; turn: number };

export type TownChoice = { id: string; label: Msg; reason: Msg | null; pay?: number; go: () => void };

export type TownFrame = { band: HTMLElement; picture: HTMLElement; heading: Msg; art: string | null };

export function townPageOnOpen(kept: TownPage, closedAt: ClosedAt | null, shopId: string, turn: number): TownPage {
  if (kept === null || closedAt === null) return null;
  return closedAt.shopId === shopId && closedAt.turn === turn && townPlaces(shopId).includes(kept) ? kept : null;
}

export class TownScreen {
  readonly root = panel("modal dialog");
  private page: TownPage = null;
  private closedAt: ClosedAt | null = null;
  private garageTab: GarageTab = "buyParts";
  private stockFilter: StockFilter = "all";
  private error: Msg | null = null;
  private choices: TownChoice[] = [];
  private paintPlan: TruckPaint | null = null;
  private slots = new RowSlots();
  private rows = new PartRows(() => this.render(), this.slots);
  private band = new ArtBand();
  private square: GridSquare | null = null;
  private hoverSquare: GridSquare | null = null;
  private chartOffers: SheetOffer[] = [];
  private chartsBox: HTMLElement | null = null;
  private chartsView = new MapView({ kind: "fit" }, CHARTS_SIZE, CHARTS_SIZE, (ctx, view) => this.drawSquares(ctx, view));

  private inventory: InventoryView;

  constructor(private host: UiHost) {
    this.root.classList.add("town-screen", "town-page", "ink-page");
    this.root.style.display = "none";
    window.addEventListener("resize", () => this.render());
    window.addEventListener("keydown", (e) => this.onKey(e), true);
    this.inventory = new InventoryView(host, () => this.render(), false);
    this.chartsView.canvas.addEventListener("click", (e) => {
      this.square = this.squareAt(e.clientX, e.clientY);
      this.render();
    });
    this.chartsView.canvas.addEventListener("pointermove", (e) => {
      const over = this.squareAt(e.clientX, e.clientY);
      if (over && this.hoverSquare && sameGridSquare(over, this.hoverSquare)) return;
      if (!over && !this.hoverSquare) return;
      this.hoverSquare = over;
      this.chartsView.update(mapScene(this.host.world()), null);
    });
    this.chartsView.canvas.addEventListener("pointerleave", () => {
      this.hoverSquare = null;
      this.chartsView.update(mapScene(this.host.world()), null);
    });
  }

  isOpen(): boolean {
    return this.root.style.display !== "none";
  }

  private fresh(): void {
    this.rows.collapse();
    this.slots.forget();
  }

  open(): void {
    const shopId = shopAt(this.host.world());
    if (shopId) this.host.apply(enterTown(this.host.world()));
    this.inventory.resetZoom();
    this.root.style.display = "";
    this.error = null;
    this.paintPlan = null;
    this.fresh();
    const w = this.host.world();
    this.page = shopId ? townPageOnOpen(this.page, this.closedAt, shopId, w.turn) : null;
    this.normalizeGarageTab();
    const page = this.page;
    if (page === null) return this.render();
    this.run((x) => pickTownSection(x, null, page), true);
  }

  close(): void {
    if (this.isOpen()) {
      const w = this.host.world();
      const shopId = shopAt(w);
      this.closedAt = shopId ? { shopId, turn: w.turn } : null;
    }
    this.slots.forget();
    this.inventory.clearSelection();
    this.band.clear();
    this.root.style.display = "none";
    this.root.classList.remove("under-quest", "front-page");
    this.root.replaceChildren();
  }

  backKey(): HTMLElement | null {
    return this.root.querySelector<HTMLElement>('[data-town-go="back"], [data-town-go="leave"]');
  }

  private choiceKey(index: number): HTMLElement | null {
    return this.root.querySelectorAll<HTMLElement>("[data-town-go]")[index] ?? null;
  }

  back(): void {
    if (!this.isOpen()) return;
    const from = this.page;
    if (from === null) return this.close();
    this.page = null;
    this.fresh();
    if (!shopAt(this.host.world())) return this.render();
    this.run((x) => pickTownSection(x, from, null), true);
  }

  frame(): TownFrame {
    if (!this.isOpen()) throw new Error("The town page is closed, so a quest cannot borrow its frame");
    const w = this.host.world();
    const shopId = shopAt(w);
    const place = shopId ?? deskAt(w);
    if (!place) throw new Error("The town page is open away from a shop and the desk");
    const art = shopId ? this.artKey(shopId) : (TOWN_ART[place]?.band ?? null);
    const band = this.bandOf(w, art);
    const picture = band.querySelector<HTMLElement>(".art-band");
    if (!picture) throw new Error("The town band has no picture strip");
    return { band, picture, heading: this.heading(place), art };
  }

  render(): void {
    if (!this.isOpen()) return;
    this.rows.keepPlace(this.root, () => this.draw());
  }

  private onKey(e: KeyboardEvent): void {
    const index = CHOICE_KEYS.indexOf(e.code);
    if (index < 0 || !this.takesKeys(e)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    this.pickChoice(index);
  }

  private takesKeys(e: KeyboardEvent): boolean {
    if (!this.isOpen() || isBrowserChord(e) || e.repeat || this.host.menuOpen()) return false;
    const w = this.host.world();
    return !w.player.call && !w.player.quests.live;
  }

  private pickChoice(index: number): void {
    const choice = this.choices[index];
    if (!choice) return;
    keyPress(this.choiceKey(index));
    if (!choice.reason) return choice.go();
    this.error = choice.reason;
    this.render();
  }

  private normalizeGarageTab(): void {
    const shopId = shopAt(this.host.world());
    const def = shopId ? shopDef(shopId) : null;
    if (def && def.kind !== "garage" && GARAGE_ONLY.includes(this.garageTab)) this.garageTab = "buyParts";
  }

  private go(to: TownSection): void {
    if (!shopAt(this.host.world())) throw new Error("A town page choice was picked away from a shop");
    this.page = to;
    this.fresh();
    this.run((x) => pickTownSection(x, null, to), true);
    this.rows.toTop(this.root);
  }

  private draw(): void {
    const w = this.host.world();
    const shopId = shopAt(w);
    if (!shopId) {
      const desk = deskAt(w);
      return desk ? this.drawDesk(w, desk) : this.close();
    }
    const underQuest = w.player.quests.live !== null;
    this.root.classList.toggle("under-quest", underQuest);
    this.root.classList.toggle("front-page", !underQuest && this.page === null);
    if (!underQuest) this.drawPage(w, shopId, this.page);
  }

  private drawPage(w: World, shopId: string, page: TownPage): void {
    const truckBody = el("div", { class: "truck-body" }, this.inventory.render());
    const truck = page === "garage" || page === "market" ? el("div", { class: "town-truck" }, el("div", { class: "town-band" }, this.inventory.keysEl, this.inventory.storageKeysEl), truckBody) : null;
    this.choices = page === null ? this.frontChoices(w, shopId) : this.sectionChoices(shopId, page);
    this.root.replaceChildren(
      this.bandOf(w, this.artKey(shopId)),
      this.bodyOf(
        this.headOf(w, shopId, page),
        page === null ? this.suppliesPanel(w, shopId) : this.sectionPanel(w, shopId, shopDef(shopId), page, truck),
      ),
    );
    if (truck) this.inventory.fitTo(truckBody);
  }

  private headOf(w: World, shopId: string, page: TownPage): HTMLElement {
    const title = el("h2", { class: this.namedPlace(page) ? "quest-place tape" : "quest-place" }, this.heading(shopId));
    const bar = page === "garage" ? this.garageBar(w, shopId) : null;
    return el("div", { class: "ink-head" }, el("div", { class: "ink-head-line" }, title, bar), proseEl(proseOf(shopId, page)));
  }

  private suppliesPanel(w: World, shopId: string): HTMLElement | null {
    const supplies = shopDef(shopId).supplies;
    if (supplies.length === 0) return null;
    return el("div", { class: "ink-panel supplies" }, el("div", { class: "goods stocked" }, ...supplies.map((k) => this.shopSupplyRow(w, shopId, k))));
  }

  private artKey(shopId: string): string | null {
    const art = TOWN_ART[shopId];
    return (this.page === null ? null : art?.sections[this.page]) ?? art?.band ?? null;
  }

  private drawDesk(w: World, desk: string): void {
    const underQuest = w.player.quests.live !== null;
    this.root.classList.toggle("under-quest", underQuest);
    this.root.classList.remove("front-page");
    if (underQuest) return;
    this.choices = this.deskChoices(desk);
    const people = this.page === "people";
    this.root.replaceChildren(
      this.bandOf(w, TOWN_ART[desk]?.band ?? null),
      this.bodyOf(
        deskHead(desk, people),
        people ? null : el("div", { class: "ink-panel" }, deskBody(w, (cmd) => this.run(cmd), this.slots)),
      ),
    );
  }

  private bodyOf(head: HTMLElement, panel: HTMLElement | null): HTMLElement {
    const buttons = this.choices.map((c, i) => choiceButton(c, i));
    const exit = buttons.pop();
    const status = el("div", { class: "ink-status bad", ...(this.error ? { title: this.error } : {}) }, this.error);
    return el(
      "div",
      { class: "ink-body" },
      el("div", { class: "ink-scroll" }, head, panel, el("div", { class: buttons.length > 0 ? "ink-choices quest-choices screen-block" : "ink-choices quest-choices" }, ...buttons)),
      el("div", { class: "ink-foot" }, exit ?? null, status),
    );
  }

  private deskChoices(desk: string): TownChoice[] {
    if (this.page === "people") return this.sectionChoices(desk, "people");
    const people: TownChoice[] = localsAt(desk).length === 0 ? [] : [{ id: "people", label: t("town.go.people"), reason: null, go: () => this.goDeskPeople() }];
    return [...people, { id: "leave", label: t("town.go.leave"), reason: null, go: () => this.close() }];
  }

  private goDeskPeople(): void {
    this.page = "people";
    this.fresh();
    this.render();
    this.rows.toTop(this.root);
  }

  private bandOf(w: World, art: string | null): HTMLElement {
    const chips = truckChips(w, { feature: false });
    return el("div", { class: "ink-band" }, this.band.frame(art), el("div", { class: "ink-chips" }, chips));
  }

  private namedPlace(page: TownPage): boolean {
    return page === null || page === "people";
  }

  private heading(shopId: string): Msg {
    return this.page === null ? townHeading(shopId) : placeName(shopId, this.page);
  }

  private frontChoices(w: World, shopId: string): TownChoice[] {
    const places = townPlaces(shopId).map((section): TownChoice => ({ id: section, label: placeName(shopId, section), reason: null, go: () => this.go(section) }));
    return [...places, this.oddJobsChoice(w), { id: "leave", label: t("town.go.leave"), reason: null, go: () => this.back() }];
  }

  private oddJobsChoice(w: World): TownChoice {
    const block = oddJobsBlock(w);
    return {
      id: "oddJobs",
      label: t("town.go.oddJobs", { h: gameHours(ODD_JOBS.shiftTurns) }),
      reason: block ? refusalText(w, block) : null,
      pay: oddJobsPay(ODD_JOBS.shiftTurns),
      go: () => this.startShift(),
    };
  }

  private startShift(): void {
    this.run(startOddJobs);
    if (this.error === null) this.close();
  }

  private sectionChoices(shopId: string, page: TownSection): TownChoice[] {
    const locals = page === "people" || page === "maps" ? localsIn(shopId, page).map((l): TownChoice => ({
      id: `local:${l.id}`,
      label: list([localName(l.id), localRole(l.id)]),
      reason: null,
      go: () => this.run((w) => startQuest(w, QUESTS, l.quest, "start"), true),
    })) : [];
    return [...locals, { id: "back", label: t("town.back"), reason: null, go: () => this.back() }];
  }

  private sectionPanel(w: World, shopId: string, def: ShopDef, page: TownSection, truck: HTMLElement | null): HTMLElement | null {
    if (truck) {
      const { head, body, screen } = page === "garage" ? this.garage(w, shopId, def) : this.market(w, shopId, def);
      return el("div", { class: "ink-panel wide" }, el("div", { class: "town-split banded" }, truck, el("div", { class: "town-shop" }, el("div", { class: "town-band" }, ...head), shopBody(body, screen))));
    }
    if (page === "board") return el("div", { class: "ink-panel wide" }, this.contracts(w, shopId));
    if (page === "people") return el("div", { class: "ink-panel fit screen-block" }, this.parkedDrivers(w, shopId));
    return page === "maps" ? el("div", { class: "ink-panel fit" }, this.charts(w, shopId)) : null;
  }

  private garage(w: World, shopId: string, def: ShopDef): ShopColumn {
    const tabs = GARAGE_TABS.filter((tab) => def.kind === "garage" || !GARAGE_ONLY.includes(tab));
    const buttons = tabs.map((tab) =>
      el(
        "button",
        {
          class: this.garageTab === tab ? "on" : "",
          "data-garage-tab": tab,
          onclick: () => {
            this.garageTab = tab;
            this.paintPlan = null;
            this.showList();
          },
        },
        createIcon(TAB_ICON[tab]),
        t(`trade.tab.${tab}`),
      ),
    );
    const column = {
      buyParts: () => this.buyParts(w, shopId),
      sellParts: () => ({ head: [], body: this.sellParts(w), screen: true }),
      trucks: () => ({ head: [], body: this.trucks(w, shopId), screen: true }),
      paint: () => ({ head: [], body: this.paint(w), screen: true }),
    }[this.garageTab]();
    return { head: garageHead(buttons, column.head[0]), body: column.body, screen: column.screen };
  }

  private parkedDrivers(w: World, shopId: string): HTMLElement {
    const drivers = barDrivers(w, shopId);
    if (drivers.length === 0) return el("div", { class: "dim" }, t("town.reason.noDrivers"));
    return el("div", { class: "bar-list" }, ...drivers.map((v) => this.barRow(w, v)));
  }

  private barRow(w: World, v: Vehicle): HTMLElement {
    const quiet = list([v.brain ? templateName(v.brain.templateId) : null, factionName(v.faction)].filter((part) => part !== null));
    const reason = w.player.call ? t("town.reason.onCall") : callError(w, v.id);
    return el(
      "div",
      { class: "bar-row row", "data-driver": v.id },
      createIcon("driver"),
      el("span", { class: "bar-name" }, driverName(v)),
      el("span", { class: "bar-quiet", title: quiet }, quiet),
      el("span", { class: "tag dim" }, stanceTag(w, v, hostileToPlayer(w, v))),
      screenButton(reasonButton([t("town.bar.radio")], () => this.run((x) => callVehicle(x, v.id), true), reason)),
    );
  }

  private showList(): void {
    this.fresh();
    this.render();
    this.rows.toTop(this.root);
  }

  private run(cmd: (w: World) => World, announce = false): void {
    keepFocus(this.root, () => {
      try {
        const failed = runCommand(this.host.world(), cmd, (next) => (announce ? this.host.announce(next) : this.host.apply(next)));
        this.error = failed === null ? null : commandFailure(this.host.world(), failed);
        if (failed === null) this.rows.collapse();
      } finally {
        this.render();
      }
    });
  }

  button(label: Msg, cmd: (w: World) => World, reason: Msg | null = null, key = "", title: Msg | null = null): HTMLElement {
    return reasonButton([label], () => this.run(cmd), reason, key, title);
  }

  priceButton(w: World, verb: Msg, price: number, cmd: (w: World) => World, reason: Msg | null = null, key = "", title: Msg | null = null): HTMLElement {
    return buyButton(w.player.money, verb, price, () => this.run(cmd), reason, key, title);
  }

  private hintMounts(defId: string): (on: boolean) => void {
    return (on) => this.inventory.hintMounts(on ? mountCellsOf(defId) : null);
  }

  private market(w: World, shopId: string, def: ShopDef): ShopColumn {
    const state = shopState(w, shopId);
    return {
      head: [],
      screen: true,
      body: el(
        "div",
        {},
        seesAll() ? recipeLine(w, shopId) : null,
        el(
          "div",
          { class: goodsClass(w, "stocked") },
          goodsHead(w, false, true),
          ...def.goods.map((g) => this.goodRow(w, shopId, def, state, g)),
          ...untradedHeld(shopId, goodsCount(playerVehicle(w))).map(([g, held]) => this.untradedRow(w, g, held)),
        ),
        newsWell(w),
      ),
    };
  }

  private shopSupplyRow(w: World, shopId: string, k: Supply, row: typeof limitedSupplyRow = limitedSupplyRow): HTMLElement {
    const short = rationing(w, shopId, k);
    const tag = short ? el("span", { class: "tag bad", title: rationingTip(k) }, t("trade.rationing")) : null;
    return row(w, k, this, buySupply, playerVehicle(w), { room: serviceRoom(w, shopId, k), tag });
  }

  private stockedBuyCell(w: World, shopId: string, g: string, hint: PriceHint | null, stock: number): HTMLElement {
    const held = onOrder(w, shopId, g);
    const buyReason = (n: number) => (held ? t("trade.onOrder") : stock < n ? stockReason(stock) : this.lotReason(w, shopId, g, n));
    const lot = (n: number) => {
      const price = stock >= n && !held ? getLotTradePrice(w, playerVehicle(w), shopId, g, n, "buy") : null;
      return rowButton([lotLabel(t("trade.plus", { n }), price, price === null || w.player.money >= price, hint)], () => this.run((x) => buyGood(x, g, n)), buyReason(n), `${g}:buy${n}`);
    };
    return el("div", { class: "trade buy" }, caption(GOODS_COLUMNS.buy), lot(1), lot(5));
  }

  private lotReason(w: World, shopId: string, g: string, n: number): Msg | null {
    const me = playerVehicle(w);
    return shortBy(w.player.money, getLotTradePrice(w, me, shopId, g, n, "buy")) ?? (cargoRoom(me) < n ? t("trade.noRoom") : null);
  }

  private goodRow(w: World, shopId: string, def: ShopDef, state: ShopState, g: string): HTMLElement {
    const me = playerVehicle(w);
    const held = goodsCount(me)[g] ?? 0;
    const sell = sellPrice(w, shopId, g);
    const stock = goodStock(state, g);
    const spare = spareGoods(w, me, g);
    const sellReason = held === 0 ? t("trade.nothingToSell") : spare === 0 ? refusalText(w, { id: "cargoOwed" }) : null;
    const hints = marketHints(w, def, state, g);
    return el(
      "div",
      { class: "good-row row" },
      stockedGoodName(w, shopId, g),
      this.stockedBuyCell(w, shopId, g, hints.price, stock),
      goodSellCell({
        good: g,
        one: sell,
        all: spare ? getLotTradePrice(w, me, shopId, g, spare, "sell") : null,
        reason: sellReason,
        sellOne: () => this.run((x) => sellGood(x, g, 1)),
        sellAll: () => this.run((x) => sellGood(x, g, spare)),
      }),
      countCell("stock", stock, num(stock, "int"), hints.stock?.title ?? null, hints.stock?.tone ?? ""),
      countCell("held", held, num(held, "int"), owedTitle(held - spare)),
      profitCell(tradeEstimate(w, held, sell, g)),
    );
  }

  private untradedRow(w: World, g: string, held: number): HTMLElement {
    const reason = refusalText(w, { id: "notTraded" });
    return el(
      "div",
      { class: "good-row row" },
      el("div", { class: "good-name" }, createItemTipIcon(g), el("b", { title: itemTip(g) }, goodName(g))),
      el("div", { class: "trade buy" }, caption(GOODS_COLUMNS.buy)),
      el(
        "div",
        { class: "trade sell" },
        caption(GOODS_COLUMNS.sell),
        rowButton([lotLabel(t("trade.minus", { n: 1 }), null)], () => this.run((x) => sellGood(x, g, 1)), reason, `${g}:sell1`),
        rowButton([lotLabel(t("trade.all"), null)], () => this.run((x) => sellGood(x, g, held)), reason, `${g}:sellAll`),
      ),
      el("div", { class: "count stock" }),
      countCell("held", held, num(held, "int")),
      el("div", { class: "profit" }),
    );
  }

  private partLists(): GarageList {
    return { rows: this.rows, slots: this.slots, inventory: this.inventory };
  }

  private buyParts(w: World, shopId: string): ShopColumn {
    const me = playerVehicle(w);
    const stock = shopState(w, shopId).stock;
    const rows = filteredStock(stock, this.stockFilter).map((p) =>
      this.partRow(w, p, screenButton(this.priceButton(w, t("goods.buy"), partTradePrice(w, me, p, "buy"), (x) => buyStockPart(x, p.id))), t("trade.done.bought")),
    );
    return {
      screen: true,
      head: [
        stockFilterChips(stock, this.stockFilter, (f) => {
          this.stockFilter = f;
          this.showList();
        }),
      ],
      body: partList(this.partLists(), `buy:${this.stockFilter}`, rows, stock.length ? t("trade.noneOfKind") : t("trade.noStock")),
    };
  }

  private partRow(w: World, p: PartInstance, action: HTMLElement, done: Msg): PartRow {
    return garagePartRow(w, this.partLists(), p, action, done);
  }

  private sellParts(w: World): HTMLElement {
    const me = playerVehicle(w);
    return sellPartsBody({ w, truck: me, list: this.partLists(), price: (p) => partTradePrice(w, me, p, "sell"), sell: (p) => this.run((x) => sellPart(x, p.id)) });
  }

  private garageBar(w: World, shopId: string): HTMLElement {
    return el("div", { class: "town-services" }, repairBar(w, this, { basics: repairBasics, all: repairAll }), ...shopDef(shopId).supplies.map((k) => this.shopSupplyRow(w, shopId, k, serviceSupplyRow)));
  }

  private trucks(w: World, shopId: string): HTMLElement {
    return truckRows(w, garageChassis(shopId), (id) => ({
      reason: chassisPrice(w, id) < 0 ? null : shortBy(w.player.money, chassisPrice(w, id)),
      swap: () => this.run((x) => buyChassis(x, id)),
    }), this.rows, "trucks");
  }

  private paint(w: World): HTMLElement {
    return paintBody({
      w,
      plan: this.paintPlan,
      setPlan: (plan) => {
        this.paintPlan = plan;
        this.render();
      },
      buy: (plan) => (plan ? this.priceButton(w, t("goods.buy"), paintPrice(w), (x) => repaint(x, plan), null, "repaint") : null),
    });
  }

  private charts(w: World, shopId: string): HTMLElement {
    const offers = chartsOnSale(w, shopId);
    const picked = offers.find((o) => this.square && sameGridSquare(o.square, this.square)) ?? null;
    if (!picked) this.square = null;
    this.chartOffers = offers;
    this.chartsView.update(mapScene(w), null);
    return el("div", { class: "charts" }, this.chartsMap(), picked ? this.chartBuy(w, picked) : null);
  }

  private chartBuy(w: World, offer: SheetOffer): HTMLElement {
    const short = shortBy(w.player.money, offer.price);
    return el(
      "div",
      { class: "charts-buy" },
      this.button(t("goods.buy"), (x) => buyChart(x, offer.square), short, "buy-chart"),
      el("span", { class: short === null ? "cost screen-block" : "cost screen-block bad", title: short ?? undefined }, moneyEl(offer.price)),
    );
  }

  private chartsMap(): HTMLElement {
    if (this.chartsBox) return this.chartsBox;
    const box = el("div", { class: "charts-map screen-block" }, this.chartsView.canvas);
    observeBox(box, this.chartsView);
    this.chartsBox = box;
    return box;
  }

  private squareAt(clientX: number, clientY: number): GridSquare | null {
    const p = this.chartsView.pick(clientX, clientY);
    if (!p || p.x < 0 || p.y < 0 || p.x > REGION.size || p.y > REGION.size) return null;
    const square = gridSquareOf(p);
    return this.chartOffers.some((o) => sameGridSquare(o.square, square)) ? square : null;
  }

  private drawSquares(ctx: CanvasRenderingContext2D, view: Viewport): void {
    const trace = (square: GridSquare) => {
      const b = gridSquareArea(square);
      const corners = [
        { x: b.x0, y: b.y0 },
        { x: b.x1, y: b.y0 },
        { x: b.x1, y: b.y1 },
        { x: b.x0, y: b.y1 },
      ].map((corner) => toPx(view, corner));
      ctx.beginPath();
      corners.forEach((corner, i) => (i === 0 ? ctx.moveTo(corner.x, corner.y) : ctx.lineTo(corner.x, corner.y)));
      ctx.closePath();
    };
    ctx.lineWidth = 1;
    ctx.strokeStyle = token("--line-strong");
    for (const o of this.chartOffers) {
      trace(o.square);
      ctx.stroke();
    }
    const mark = (square: GridSquare | null, stroke: string, fill: string | null) => {
      if (!square) return;
      trace(square);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    };
    mark(this.hoverSquare, token("--ink-bright"), null);
    mark(this.square, token("--accent"), token("--accent-wash"));
  }

  private contracts(w: World, shopId: string): HTMLElement {
    const board = shopState(w, shopId).contracts;
    const full = boardFull(w);
    const offer = (c: Contract): SlotRow => {
      const accept = this.button(t("contract.accept"), (x) => acceptContract(x, c.id), acceptRefusal(w, c, full));
      accept.classList.add("screen-btn");
      return { id: c.id, row: offerRow(w, c, accept, needCell(w, c)), action: accept, done: t("trade.done.taken") };
    };
    const held = (c: Contract): SlotRow => {
      const cell = this.deliverCell(w, shopId, c);
      return { id: c.id, row: boardHeldRow(w, c, cell), action: cell.tagName === "BUTTON" ? cell : null, done: t("trade.done.delivered") };
    };
    const offers = this.slots.place("board", board.map(offer));
    const yours = this.slots.place("yours", w.player.contracts.map(held));
    return el(
      "div",
      { class: "board" },
      el(
        "div",
        { class: "board-offers shop-body" },
        full ? el("div", { class: "dim" }, fullBoardReason()) : null,
        offers.length ? el("div", { class: "jobs" }, ...offers) : el("div", { class: "dim" }, t("contract.noOffers")),
      ),
      el(
        "div",
        { class: "well board-held shop-body" },
        el("h3", {}, t("contract.yours", { n: w.player.contracts.length, max: CONTRACTS.maxActive })),
        el("div", { class: "jobs", style: `--slots:${CONTRACTS.maxActive}` }, ...heldSlots(yours)),
      ),
    );
  }

  private deliverCell(w: World, shopId: string, c: Contract): HTMLElement {
    if (c.kind === "escort" && !isMet(c)) return el("span", { class: "dim" }, escortStatusText(w, c));
    const destination = handInSite(c);
    const verb = DELIVER_VERBS[c.kind];
    if (destination !== shopId) return el("span", { class: "dim" }, t(verb.at, { site: siteName(destination) }));
    const deliver = this.button(t(verb.now), (x) => deliverContract(x, c.id), canDeliver(w, c) ? null : notReady(w, c));
    deliver.classList.add("screen-btn");
    return deliver;
  }
}

const DELIVER_VERBS = {
  haul: { now: "contract.deliver", at: "contract.deliverAt" },
  procure: { now: "contract.deliver", at: "contract.deliverAt" },
  rescue: { now: "contract.claim", at: "contract.claimAt" },
  search: { now: "contract.claim", at: "contract.claimAt" },
  survey: { now: "contract.report", at: "contract.reportAt" },
  claim: { now: "contract.deliver", at: "contract.deliverAt" },
  escort: { now: "contract.report", at: "contract.reportAt" },
} as const;

function notReady(w: World, c: Contract): Msg {
  if (c.kind === "survey") return surveyPlacesLeft(c);
  if (c.kind === "haul" || c.kind === "procure") return t("contract.needMore", { n: c.units - (goodsCount(playerVehicle(w))[c.good] ?? 0), good: goodName(c.good) });
  if (c.kind === "search") return t("contract.handOverFirst");
  if (c.kind === "claim") return playerVehicle(w).items.some((it) => it.kind === "part" && it.part.id === c.partId) ? t("contract.unmountFirst") : t("contract.needsPart");
  if (c.kind === "rescue") return t("contract.notMet");
  throw new Error(`An ${c.kind} contract is never handed in at a counter`);
}

export const TAB_ICON: Record<Tab, IconName> = {
  people: "driver",
  market: "salt",
  buyParts: "parts",
  sellParts: "trade",
  trucks: "truck",
  paint: "paint",
  contracts: "clock",
};

function theyHave(have: number, n: number, amount: (n: number) => Msg): Msg | null {
  if (have >= n) return null;
  return have < 1 ? t("trade.theyNone") : t("trade.theyHave", { amount: amount(have) });
}

function theyLack(npc: Vehicle, price: number): Msg | null {
  const money = npc.resources!.money;
  return money >= price ? null : t("trade.theyLack", { price: moneyMsg(price - money) });
}

function deskHeading(desk: string, people: boolean): Msg {
  return people ? t("town.section.people") : siteName(desk);
}

function placeName(shopId: string, section: TownSection): Msg {
  return section === "people" ? canteenName(shopId) : t(`town.section.${section}`);
}

function rationingTip(k: Supply): Msg {
  const pct = Math.round(RULES.scrapPatch * 100);
  return k === "fuel" ? t("trade.rationingTip.fuel", { pct }) : t("trade.rationingTip.supplies", { pct });
}

function stockReason(stock: number): Msg {
  return stock === 0 ? t("trade.noGoodStock") : t("contract.noStock", { n: stock });
}


function canDeliver(w: World, c: Contract): boolean {
  const me = playerVehicle(w);
  if (c.kind === "haul" || c.kind === "procure") return (goodsCount(me)[c.good] ?? 0) >= c.units;
  if (c.kind === "claim") return spareParts(me).some((p) => fitsClaim(c, p)) || w.player.storage.some((p) => fitsClaim(c, p));
  return isMet(c);
}

type TradeTab = "goods" | "parts" | "supplies";

const TRADE_TABS: TradeTab[] = ["goods", "parts", "supplies"];

const TRADE_TAB_ICON: Record<TradeTab, IconName> = { goods: "salt", parts: "parts", supplies: "fuel" };

const SUPPLY_STEP = 10;

export class TruckTradeScreen {
  readonly root = panel("modal dialog");
  private tab: TradeTab = "goods";
  private npcId: string | null = null;
  private error: Msg | null = null;
  private slots = new RowSlots();
  private rows = new PartRows(() => this.render(), this.slots);
  private inventory: InventoryView;

  constructor(private host: UiHost) {
    this.root.classList.add("town-screen");
    this.root.style.display = "none";
    window.addEventListener("resize", () => this.render());
    this.inventory = new InventoryView(host, () => this.render(), true);
  }

  isOpen(): boolean {
    return this.npcId !== null;
  }

  private fresh(): void {
    this.rows.collapse();
    this.slots.forget();
  }

  openWith(npcId: string): boolean {
    if (!canTradeWith(this.host.world(), npcId)) return false;
    this.npcId = npcId;
    this.inventory.resetZoom();
    this.root.style.display = "";
    this.error = null;
    this.fresh();
    this.render();
    return true;
  }

  close(): void {
    if (!this.npcId) return;
    const npcId = this.npcId;
    this.slots.forget();
    this.inventory.clearSelection();
    this.npcId = null;
    this.root.style.display = "none";
    this.root.replaceChildren();
    this.host.apply(endTrade(this.host.world(), npcId));
  }

  render(): void {
    if (!this.npcId) return;
    this.rows.keepPlace(this.root, () => this.draw());
  }

  private draw(): void {
    const w = this.host.world();
    const npc = w.vehicles.find((v) => v.id === this.npcId);
    if (!npc) throw new Error(`Trade partner ${this.npcId} is gone`);
    const truckBody = el("div", { class: "truck-body" }, this.inventory.render());
    const truck = el("div", { class: "town-truck" }, el("div", { class: "town-band" }, this.inventory.keysEl, this.inventory.storageKeysEl), truckBody);
    const shop = el("div", { class: "town-shop" }, el("div", { class: "town-band" }, el("div", { class: "tabs" }, ...this.tabButtons())), el("div", { class: "shop-body screen-block" }, this.tabBody(w, npc)));
    this.root.replaceChildren(
      el("button", { class: "close", title: keyTip(t("trade.leave"), ESCAPE.key), onclick: () => this.close() }, t("trade.leave")),
      el("h3", {}, vehicleTitle(w, npc), truckChips(w), partnerChips(npc)),
      el("div", { class: "town-split banded" }, truck, shop),
      el("div", { class: "outpost-foot" }, el("div", { class: "bad" }, this.error)),
    );
    this.inventory.fitTo(truckBody);
  }

  private tabButtons(): HTMLElement[] {
    return TRADE_TABS.map((tab) =>
      el(
        "button",
        { class: this.tab === tab ? "on" : "", "data-tab": tab, onclick: () => {
          this.tab = tab;
          this.fresh();
          this.render();
          this.rows.toTop(this.root);
        } },
        createIcon(TRADE_TAB_ICON[tab]),
        t(`trade.tradeTab.${tab}`),
      ),
    );
  }

  private tabBody(w: World, npc: Vehicle): HTMLElement {
    if (this.tab === "goods") return this.goods(w, npc);
    if (this.tab === "parts") return this.parts(w, npc);
    return el("div", { class: "goods truck" }, suppliesHead(), this.supplyRow(w, npc, "fuel"), this.supplyRow(w, npc, "supplies"));
  }

  private run(cmd: (w: World) => World): void {
    keepFocus(this.root, () => {
      try {
        const failed = runCommand(this.host.world(), cmd, (next) => this.host.apply(next));
        this.error = failed === null ? null : commandFailure(this.host.world(), failed);
        if (failed === null) this.rows.collapse();
      } finally {
        this.render();
      }
    });
  }

  button(label: Msg, cmd: (w: World) => World, reason: Msg | null = null, key = "", title: Msg | null = null): HTMLElement {
    return reasonButton([label], () => this.run(cmd), reason, key, title);
  }

  private hintMounts(defId: string): (on: boolean) => void {
    return (on) => this.inventory.hintMounts(on ? mountCellsOf(defId) : null);
  }

  private goods(w: World, npc: Vehicle): HTMLElement {
    const mine = goodsCount(playerVehicle(w));
    const listed = GOOD_IDS.filter((g) => truckGoodsForSale(npc, g) > 0 || (mine[g] ?? 0) > 0);
    if (listed.length === 0) return el("div", { class: "dim" }, t("trade.noGoods"));
    return el("div", { class: goodsClass(w, "truck") }, goodsHead(w, true), ...listed.map((g) => this.goodRow(w, npc, g, mine[g] ?? 0)));
  }

  private goodRow(w: World, npc: Vehicle, g: string, held: number): HTMLElement {
    const theirs = truckGoodsForSale(npc, g);
    const me = playerVehicle(w);
    const buy = truckGoodPrice(w, g, "buy");
    const sell = truckGoodPrice(w, g, "sell");
    const buyReason = (n: number) =>
      theyHave(theirs, n, (v) => num(v, "int")) ?? shortBy(w.player.money, buy * n) ?? (cargoRoom(me) < n ? t("trade.noRoom") : null);
    const spare = spareGoods(w, me, g);
    const sellReason = (n: number) => {
      if (held < Math.max(n, 1)) return t("trade.nothingToSell");
      if (spare < n) return refusalText(w, { id: "cargoOwed" });
      if (cargoRoom(npc) < n) return t("trade.noRoomThem");
      return theyLack(npc, sell * n);
    };
    return el(
      "div",
      { class: "good-row row" },
      el(
        "div",
        { class: "good-name" },
        createItemTipIcon(g),
        el("b", { title: itemTip(g) }, goodName(g)),
      ),
      countCell("theirs", theirs),
      el(
        "div",
        { class: "trade buy" },
        caption(GOODS_COLUMNS.buy),
        rowButton([lotLabel(t("trade.plus", { n: 1 }), theirs ? buy : null, w.player.money >= buy)], () => this.run((x) => buyTruckGood(x, npc.id, g, 1)), buyReason(1), `${g}:buy1`),
        rowButton([lotLabel(t("trade.all"), theirs ? truckGoodPrice(w, g, "buy", theirs) : null, w.player.money >= truckGoodPrice(w, g, "buy", Math.max(theirs, 1)))], () => this.run((x) => buyTruckGood(x, npc.id, g, theirs)), buyReason(Math.max(theirs, 1)), `${g}:buyAll`),
      ),
      el(
        "div",
        { class: "trade sell" },
        caption(GOODS_COLUMNS.sell),
        rowButton([lotLabel(t("trade.minus", { n: 1 }), sell)], () => this.run((x) => sellTruckGood(x, npc.id, g, 1)), sellReason(1), `${g}:sell1`),
        rowButton([lotLabel(t("trade.all"), spare ? truckGoodPrice(w, g, "sell", spare) : null)], () => this.run((x) => sellTruckGood(x, npc.id, g, spare)), sellReason(spare), `${g}:sellAll`),
      ),
      countCell("held", held, num(held, "int"), owedTitle(held - spare)),
      profitCell(tradeEstimate(w, held, sell, g)),
    );
  }

  private parts(w: World, npc: Vehicle): HTMLElement {
    const me = playerVehicle(w);
    const row = (p: PartInstance, action: HTMLElement, done: Msg): PartRow => ({
      part: p,
      base: compareBase(this.inventory.selectedPart(), p),
      world: w,
      action,
      done,
      onHover: this.hintMounts(p.defId),
    });
    const theirs = tradedSpares(npc).map((p) => {
      const price = truckPartPrice(w, p, "buy");
      const reason = canStowPart(me, p) ? null : t("trade.noRoom");
      return row(p, screenButton(buyButton(w.player.money, t("goods.buy"), price, () => this.run((x) => buyTruckPart(x, npc.id, p.id)), reason)), t("trade.done.bought"));
    });
    const mine = tradedSpares(me).map((p) => {
      const price = truckPartPrice(w, p, "sell");
      return row(p, sellButton(t("goods.sell"), price, () => this.run((x) => sellTruckPart(x, npc.id, p.id)), theyLack(npc, price)), t("trade.done.sold"));
    });
    return el(
      "div",
      {},
      el("h3", {}, t("trade.theirSpares")),
      this.partList("theirs", theirs),
      el("h3", {}, t("trade.yourSpares")),
      this.partList("mine", mine),
    );
  }

  private partList(key: string, rows: PartRow[]): HTMLElement {
    return rows.length || this.slots.has(key) ? this.rows.list(key, rows) : el("div", { class: "dim" }, t("trade.nothingSpare"));
  }

  private supplyRow(w: World, npc: Vehicle, k: Supply): HTMLElement {
    const offer = truckSupplyForSale(npc, k);
    const most = Math.min(offer, fillableUnits(w.player.money, supplyRoom(w, k), truckSupplyRate(w, k)));
    const room = supplyRoom(w, k);
    const fillProbe = room > 0 ? Math.min(1, room) : 1;
    const have = w.player[k];
    const cap = supplyCap(w, k);
    const amount = (n: number) => supplyAmount(k, n);
    const reasonFor = (n: number) =>
      theyHave(offer, n, amount) ?? (supplyRoom(w, k) < n ? t("trade.full") : null) ?? shortBy(w.player.money, truckSupplyPrice(w, k, n));
    return supplyLine(k, have, cap, countCell("theirs", offer, amount(offer)), [
      screenButton(buyButton(w.player.money, t("trade.plusAmount", { amount: amount(SUPPLY_STEP) }), truckSupplyPrice(w, k, SUPPLY_STEP), () => this.run((x) => buyTruckSupply(x, npc.id, k, SUPPLY_STEP)), reasonFor(SUPPLY_STEP))),
      screenButton(
        most > 0
          ? buyButton(w.player.money, t("trade.fillBare"), truckSupplyPrice(w, k, most), () => this.run((x) => buyTruckSupply(x, npc.id, k, most)), reasonFor(fillProbe), "", t("trade.fill", { amount: amount(most) }))
          : this.button(t("trade.fillBare"), (x) => x, reasonFor(fillProbe)),
      ),
    ], null, true);
  }
}

function partnerChips(npc: Vehicle): HTMLElement {
  const money = npc.resources!.money;
  return el(
    "span",
    { class: "chips" },
    el("span", { class: "dim" }, t("trade.them")),
    chipEl(moneyEl(money), { title: t("trade.theirMoney") }),
    chipEl(t("inv.freeCells", { n: freeCells(npc) }), { icon: "cells", title: t("trade.theirCells") }),
  );
}

function deskHead(desk: string, people: boolean): HTMLElement {
  const title = el("h2", { class: people ? "quest-place" : "quest-place tape" }, deskHeading(desk, people));
  return el("div", { class: "ink-head" }, title, people ? proseEl(t("town.line.people")) : null);
}

function shopBody(body: HTMLElement, screen: boolean): HTMLElement {
  return el("div", { class: screen ? "shop-body screen-block" : "shop-body" }, body);
}

function proseEl(text: Msg): HTMLElement {
  return el("p", { class: "qt-line" }, text);
}

function proseOf(shopId: string, page: TownPage): Msg {
  return page === null ? placeProse(shopId) : t(`town.line.${page}`);
}

export function heldSlots(placed: HTMLElement[]): HTMLElement[] {
  const empty = Math.max(0, CONTRACTS.maxActive - placed.length);
  return [...placed, ...Array.from({ length: empty }, () => el("div", { class: "job slot" }, t("save.empty")))];
}

function wayOutKey(c: TownChoice, i: number): HTMLElement {
  const key = reasonButton([c.label], c.go, c.reason, "", keyTip(c.label, String(i + 1)));
  key.className = "quest-choice compact";
  return key;
}

function choiceLine(c: TownChoice, i: number): HTMLElement {
  const slot = c.reason ?? (c.pay === undefined ? null : moneyEl(c.pay));
  const check = slot ? el("span", { class: "quest-check" }, slot) : null;
  const line = reasonButton([check, t("quest.choice", { n: i + 1, text: c.label })], c.go, c.reason);
  line.className = "quest-choice screen-line";
  return line;
}

export function choiceButton(c: TownChoice, i: number): HTMLElement {
  const button = c.id === "back" || c.id === "leave" ? wayOutKey(c, i) : choiceLine(c, i);
  button.dataset.townGo = c.id;
  return button;
}
