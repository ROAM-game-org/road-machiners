import { t, type Msg } from "../text/msg";
import { el } from "./dom";
import { antialiasPending, contextAntialias, graphics, type ChoiceSetting } from "./graphics-settings";
import { OptionSwitch } from "./option-switch";

const CHOICE_LABELS: Record<string, Msg> = {
  full: t("setting.full"),
  low: t("setting.low"),
  light: t("setting.light"),
  on: t("setting.on"),
  off: t("setting.off"),
};

export interface GraphicsRows {
  sections: HTMLElement[];
  dispose: () => void;
}

export function graphicsRows(): GraphicsRows {
  const settings = graphics();
  const rows = [
    row("shadows", t("options.shadows"), settings.shadows),
    row("antialias", t("options.antialias"), settings.antialias, true),
    row("dust", t("options.dust"), settings.dust),
    row("clouds", t("options.clouds"), settings.clouds),
    row("blur", t("options.blur"), settings.blur),
  ];
  return { sections: rows.map((r) => r.section), dispose: () => rows.forEach((r) => r.dispose()) };
}

function row<T extends string>(key: string, label: Msg, setting: ChoiceSetting<T>, pending = false): { section: HTMLElement; dispose: () => void } {
  const section = el("section", { class: `options-graphics options-${key}` }, el("h4", {}, label));
  const choice = new OptionSwitch<T>(section, {
    label,
    choices: setting.list().map((value) => ({ value, label: CHOICE_LABELS[value], hook: value })),
    current: () => setting.value(),
    pick: (value) => setting.set(value),
    off: () => null,
    subscribe: (fn) => setting.subscribe(fn),
    rootClass: `${key}-switch`,
    dataKey: key,
  });
  const caption = pending ? pendingCaption(section, setting as unknown as ChoiceSetting<"on" | "off">) : null;
  return { section, dispose: () => (choice.dispose(), caption?.()) };
}

function pendingCaption(section: HTMLElement, setting: ChoiceSetting<"on" | "off">): () => void {
  const caption = el("p", { class: "option-caption" }, t("options.nextStart"));
  section.append(caption);
  const show = () => {
    caption.hidden = !antialiasPending(setting.value(), contextAntialias());
  };
  show();
  return setting.subscribe(show);
}

export function followInterfaceBlur(root: HTMLElement): () => void {
  const apply = () => root.classList.toggle("no-blur", graphics().blur.value() === "off");
  apply();
  return graphics().blur.subscribe(apply);
}
