import { uiSize } from "./ui-size";

const CARDS_ACROSS = 4;

export function widenShortCard(card: HTMLElement, room: number): void {
  const style = getComputedStyle(card);
  const size = (name: string): number => parseFloat(style.getPropertyValue(name));
  const fitsBeside = uiSize().layerSize().width >= CARDS_ACROSS * size("--hud-panel-m");
  card.classList.toggle("wide", fitsBeside && room < size("--hud-info-h"));
}
