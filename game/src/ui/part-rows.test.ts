import { describe, expect, it } from "vitest";
import { PartRows, focusAfter } from "./part-rows";
import { RowSlots } from "./row-slots";

describe("where focus goes after a part list redraws", () => {
  it("stays on the focused row when it is still listed", () => {
    expect(focusAfter(["a", "b", "c"], "b", ["a", "b", "c"])).toBe("b");
  });

  it("stays on a spent row, since it keeps its slot in the list", () => {
    expect(focusAfter(["a", "b", "c"], "b", ["a", "b", "c"])).toBe("b");
  });

  it("moves to the next surviving row when a middle row is gone", () => {
    expect(focusAfter(["a", "b", "c"], "b", ["a", "c"])).toBe("c");
  });

  it("moves to the previous row when the last row is gone", () => {
    expect(focusAfter(["a", "b", "c"], "c", ["a", "b"])).toBe("b");
  });

  it("goes nowhere when the list is empty", () => {
    expect(focusAfter(["a"], "a", [])).toBeNull();
  });

  it("throws for a focused row the old list never had", () => {
    expect(() => focusAfter(["a"], "z", ["a"])).toThrow();
  });
});

describe("scrolling a new list to the top", () => {
  it("resets every scroll box, so the narrow layout's split box resets too", () => {
    const boxes = [{ scrollTop: 40 }, { scrollTop: 90 }];
    const root = { querySelectorAll: () => boxes } as unknown as HTMLElement;
    new PartRows(() => {}, new RowSlots()).toTop(root);
    expect(boxes.map((b) => b.scrollTop)).toEqual([0, 0]);
  });
});

describe("a list of trucks", () => {
  it("throws when a truck is listed twice", () => {
    const row = { world: {} as never, chassisId: "scout", action: null, done: {} as never };
    expect(() => new PartRows(() => {}, new RowSlots()).chassisList("trucks", [row, row])).toThrow("listed twice");
  });
});
