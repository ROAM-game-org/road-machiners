import { CharacterScreen, type CharacterTab } from "../ui/character";
import type { UiHost } from "../ui/host";
import { FullShopScreen } from "../ui/full-shop";
import { InventoryScreen } from "../ui/inventory";
import { InventoryTime } from "./inventory-time";
import { JournalScreen } from "../ui/journal";
import { OutpostScreen } from "../ui/outpost";
import { QuestScreen } from "../ui/quest-screen";
import { TownScreen, TruckTradeScreen } from "../ui/town";

const OVER_SCENE = 'over-scene';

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

  constructor(host: UiHost, private moved: () => void = () => {}) {
    this.town = new TownScreen(host);
    this.outpost = new OutpostScreen(host);
    this.fullShop = new FullShopScreen(host);
    this.trade = new TruckTradeScreen(host);
    this.character = new CharacterScreen(host);
    this.journal = new JournalScreen(host);
    this.inventory = new InventoryScreen(host);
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

  toggle(screen: Toggled): void {
    this.closeAll(screen);
    screen.toggle();
    const over = this.quest.isOpen() && screen.isOpen();
    screen.root.classList.toggle(OVER_SCENE, over);
    if (screen === this.journal) this.journal.render();
    this.settle();
  }

  showContract(id: string): void {
    this.closeAll(this.journal);
    this.journal.focus(id, this.quest.isOpen());
    this.moved();
    this.journal.revealFocus();
    this.focusQuest();
  }

  private settle(): void {
    this.moved();
    this.focusQuest();
  }

  private focusQuest(): void {
    if (this.quest.isOpen() && !this.lookOver()) this.quest.focus();
  }

  openCharacter(tab: CharacterTab): void {
    this.closeAll(this.character);
    this.character.open(tab);
  }

  toggleCharacter(tab: CharacterTab): void {
    this.closeAll(this.character);
    this.character.toggle(tab);
  }
}
