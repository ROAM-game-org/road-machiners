import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endWhenDetached } from "./gesture-host";

type Watcher = { callback: () => void; connected: boolean };

const watchers: Watcher[] = [];
const root = { contains: (node: { inside?: boolean }) => node.inside === true };

class FakeObserver {
  private readonly watcher: Watcher;
  constructor(callback: () => void) {
    this.watcher = { callback, connected: false };
    watchers.push(this.watcher);
  }
  observe(): void {
    this.watcher.connected = true;
  }
  disconnect(): void {
    this.watcher.connected = false;
  }
}

function flush(): void {
  for (const watcher of watchers) if (watcher.connected) watcher.callback();
}

function panel(): { isConnected: boolean; inside: boolean } {
  return { isConnected: true, inside: true };
}

beforeEach(() => {
  watchers.length = 0;
  vi.stubGlobal("MutationObserver", FakeObserver);
  vi.stubGlobal("document", { getElementById: () => root });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("endWhenDetached", () => {
  it("does not end while the host stays on the page after a batch of changes", () => {
    const end = vi.fn();
    endWhenDetached(panel() as unknown as Element, end);
    flush();
    flush();
    expect(end).not.toHaveBeenCalled();
  });

  it("ends once when the host leaves and stops watching", () => {
    const end = vi.fn();
    const host = panel();
    endWhenDetached(host as unknown as Element, end);
    host.isConnected = false;
    flush();
    flush();
    expect(end).toHaveBeenCalledTimes(1);
    expect(watchers[0].connected).toBe(false);
  });

  it("never ends once disarmed, and disarming twice is safe", () => {
    const end = vi.fn();
    const host = panel();
    const disarm = endWhenDetached(host as unknown as Element, end);
    disarm();
    disarm();
    host.isConnected = false;
    flush();
    expect(end).not.toHaveBeenCalled();
    expect(watchers[0].connected).toBe(false);
  });

  it("ends a host that is already detached on the next microtask", async () => {
    const end = vi.fn();
    endWhenDetached({ isConnected: false } as unknown as Element, end);
    expect(end).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("does not end a detached host that was disarmed first", async () => {
    const end = vi.fn();
    const disarm = endWhenDetached({ isConnected: false } as unknown as Element, end);
    disarm();
    await Promise.resolve();
    expect(end).not.toHaveBeenCalled();
  });

  it("refuses a host connected outside the ui root", () => {
    const outside = { isConnected: true, inside: false };
    expect(() => endWhenDetached(outside as unknown as Element, vi.fn())).toThrow("ui root");
  });
});
