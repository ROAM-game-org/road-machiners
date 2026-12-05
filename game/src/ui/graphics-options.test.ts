import { beforeEach, describe, expect, it, vi } from "vitest";
import { graphicsRows } from "./graphics-options";
import { graphics, installGraphicsSettings } from "./graphics-settings";

class FakeNode {
  attrs = new Map<string, string>();
  className = "";
  hidden = false;
  children: FakeNode[] = [];
  listeners = new Map<string, (() => void)[]>();
  constructor(readonly tag: string) {}
  append(...c: (FakeNode | string)[]) { for (const n of c) if (typeof n !== "string") this.children.push(n); }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener() {}
  click() { for (const f of this.listeners.get("click") ?? []) f(); }
}

function find(node: FakeNode, test: (n: FakeNode) => boolean): FakeNode[] {
  return [...(test(node) ? [node] : []), ...node.children.flatMap((c) => find(c, test))];
}

beforeEach(() => {
  vi.stubGlobal("document", { createElement: (tag: string) => new FakeNode(tag), createTextNode: () => new FakeNode("#text") });
  installGraphicsSettings({ getItem: () => null, setItem: () => undefined }, "full");
});

describe("graphics rows in Options", () => {
  it("builds one row per setting with the default pressed and a pick calling set", () => {
    const rows = graphicsRows();
    expect(rows.sections).toHaveLength(5);
    const shadows = rows.sections[0] as unknown as FakeNode;
    const buttons = find(shadows, (n) => n.tag === "button");
    expect(buttons.map((b) => b.attrs.get("data-shadows"))).toEqual(["full", "low", "off"]);
    expect(buttons[0].attrs.get("aria-pressed")).toBe("true");
    buttons[1].click();
    expect(graphics().shadows.value()).toBe("low");
    expect(buttons[1].attrs.get("aria-pressed")).toBe("true");
    rows.dispose();
  });

  it("shows the next-start caption only while the antialiasing pick differs from the running canvas", () => {
    const rows = graphicsRows();
    const caption = find(rows.sections[1] as unknown as FakeNode, (n) => n.className === "option-caption")[0];
    expect(caption.hidden).toBe(true);
    graphics().antialias.set("off");
    expect(caption.hidden).toBe(false);
    graphics().antialias.set("on");
    expect(caption.hidden).toBe(true);
    rows.dispose();
  });
});
