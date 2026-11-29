import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = new URL("./styles/", import.meta.url);
const css = readdirSync(styles).filter((f) => f.endsWith(".css")).map((f) => readFileSync(new URL(f, styles), "utf8")).join("\n");

function declarationsFor(selector: string): string[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(",").some((s) => s.trim() === selector))
    .map(([, , body]) => body);
}

describe("the kit lamp glow", () => {
  it("fills its piece, so it never collapses to zero height", () => {
    const positions = declarationsFor("#ui .kit-lamp-piece > .lamp-glow").flatMap((body) => [...body.matchAll(/position:\s*(\w+)/g)].map((m) => m[1]));
    expect(positions).toEqual(["absolute"]);
  });
});
