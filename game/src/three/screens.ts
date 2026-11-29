import { CharacterScreen, type PanelTab } from "../ui/character";
import type { UiHost } from "../ui/host";
import { FullShopScreen } from "../ui/full-shop";
import { InventoryScreen } from "../ui/inventory";
import { InventoryTime } from "./inventory-time";
import { JournalScreen } from "../ui/journal";
import { OutpostScreen } from "../ui/outpost";
import { QuestScreen } from "../ui/quest-screen";
import { TownScreen, TruckTradeScreen } from "../ui/town";

const OVER_SCENE = 'over-scene';

type ScrollMark = { key: string; top: number };

function scrollKeys(root: HTMLElement): [string, HTMLElement][] {
  const seen = new Map<string, number>();
  return [...root.querySelectorAll<HTMLElement>('*')].map((node) => {
    const name = node.className.toString();
    const nth = seen.get(name) ?? 0;
    seen.set(name, nth + 1);
    return [`${name}#${nth}`, node];
  });
}

function keptScroll(root: HTMLElement): ScrollMark[] {
  return scrollKeys(root).filter(([, node]) => node.scrollTop > 0).map(([key, node]) => ({ key, top: node.scrollTop }));
}

function restoreScroll(root: HTMLElement, marks: readonly ScrollMark[]): void {
  if (marks.length === 0) return;
  const nodes = new Map(scrollKeys(root));
  for (const mark of marks) {
    const node = nodes.get(mark.key);
    if (node) node.scrollTop = mark.top;
  }
}


type Toggled = CharacterScreen | JournalScreen | InventoryScreen;

export class ModalScreens {
  readonly town: TownScreen;
  readonly outpost: OutpostScreen;
  readonly fullShop: FullShopScreen;
  readonly trade: TruckTradeScreen;
  readonly character: CharacterScreen;
  readonly journal: JournalScreen;
  readonly inventory: InventoryScreen;
  readonly inventoryTime: InventoryTime;
  readonly quest: QuestScreen;
  private readonly scrolls = new Map<PanelTab, ScrollMark[]>();

  constructor(private readonly host: UiHost, private moved: () => void = () => {}) {
    this.town = new TownScreen(host);
    this.outpost = new OutpostScreen(host);
    this.fullShop = new FullShopScreen(host);
    this.trade = new TruckTradeScreen(host);
    const press = (tab: PanelTab) => this.pressKey(tab);
    this.character = new CharacterScreen(host, press);
    this.journal = new JournalScreen(host, press);
    this.inventory = new InventoryScreen(host, press);
    this.inventoryTime = new InventoryTime(this.inventory);
    this.quest = new QuestScreen(host, () => this.lookOver() || host.menuOpen(), () => (this.town.isOpen() ? this.town.frame() : null));
  }

  private all(): (TownScreen | OutpostScreen | FullShopScreen | TruckTradeScreen | Toggled)[] {
    return [this.town, this.outpost, this.fullShop, this.trade, this.character, this.journal, this.inventory];
  }

  anyOpen(): boolean {
    return this.quest.isOpen() || this.all().some((s) => s.isOpen());
  }

  closeKey(): HTMLElement | null {
    const open = this.all().find((s) => s.isOpen());
    return open ? open.root.querySelector<HTMLElement>(".close") : null;
  }

  blockingOpen(): boolean {
    return this.quest.isOpen() || this.all().some((s) => s !== this.inventory && s.isOpen() && !(s === this.journal && this.journal.sideForm()));
  }

  render(): void {
    for (const s of this.all()) s.render();
    for (const s of this.looks()) if (!s.isOpen()) s.root.classList.remove(OVER_SCENE);
    this.quest.render();
    this.moved();
  }

  closeAll(keep: Toggled | null): void {
    for (const s of this.all()) if (s !== keep) s.close();
    if (keep === null) for (const s of this.looks()) s.root.classList.remove(OVER_SCENE);
    this.moved();
  }

  private looks(): Toggled[] {
    return [this.character, this.journal, this.inventory];
  }

  lookOver(): boolean {
    return this.quest.isOpen() && this.looks().some((s) => s.isOpen() && s.root.classList.contains(OVER_SCENE));
  }

  pinOutpost(): void {
    if (this.outpost.isOpen()) return;
    this.closeAll(null);
    this.outpost.open();
  }

  shownTab(): PanelTab | null {
    if (this.inventory.isOpen()) return "truck";
    if (this.journal.isOpen()) return "journal";
    return this.character.shownTab();
  }

  panelTab(): PanelTab | null {
    const tab = this.shownTab();
    return tab === "journal" && !this.journal.inPanelForm() ? null : tab;
  }

  pressKey(tab: PanelTab): void {
    if (this.shownTab() === tab || (tab === "journal" && this.panelTab() === null && this.journal.sideForm())) return this.pressTab(tab);
    this.host.whenTurnEnds(() => this.pressTab(tab));
  }

  pressTab(tab: PanelTab): void {
    if (this.shownTab() === tab) this.closeAll(null);
    else this.showTab(tab);
    if (this.quest.isOpen() && !this.lookOver()) this.quest.focus();
  }

  private showTab(tab: PanelTab): void {
    const from = this.panelTab();
    if (from === null) this.scrolls.clear();
    else this.leave(from);
    const screen = this.screenOf(tab);
    this.closeAll(screen);
    screen.root.classList.toggle(OVER_SCENE, this.quest.isOpen());
    this.enter(tab, from !== null);
    restoreScroll(screen.root, this.scrolls.get(tab) ?? []);
    this.moved();
  }

  private leave(tab: PanelTab): void {
    const screen = this.screenOf(tab);
    this.scrolls.set(tab, keptScroll(screen.root));
    if (screen === this.inventory) this.inventory.close();
  }

  private enter(tab: PanelTab, switching: boolean): void {
    if (tab === "truck") return switching ? this.inventory.reopen() : this.inventory.open();
    if (tab === "journal") return this.journal.open(switching ? "panel" : "side");
    if (this.character.shownTab() !== tab) this.character.open(tab, !switching);
  }

  private screenOf(tab: PanelTab): Toggled {
    if (tab === "truck") return this.inventory;
    return tab === "journal" ? this.journal : this.character;
  }
}
