import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";

function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  return main(args, { out: (l) => out.push(l), err: (l) => err.push(l) }).then((code) => ({ code, out, err }));
}

describe("cli", () => {
  it("prints help", async () => {
    const r = await run([]);
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).toContain("Usage: todospace");
  });
  it("refuses unknown commands", async () => {
    const r = await run(["nope"]);
    expect(r.code).toBe(2);
  });
});
