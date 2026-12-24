// Code copied from elsewhere is unchanged: each file has the hash its README lists.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("tally's client in worker/vendor is as it was released", () => {
  const dir = join(import.meta.dirname, "../../worker/vendor/tally");
  const listed = [...readFileSync(join(dir, "README.md"), "utf8").matchAll(/^\| (\S+) \| `([0-9a-f]{64})` \|$/gm)].map(([, name, sum]) => [name, sum]);
  const found = readdirSync(dir).filter((f) => f !== "README.md").map((f) => [f, createHash("sha256").update(readFileSync(join(dir, f))).digest("hex")]);
  expect(listed.length).toBeGreaterThan(0);
  expect(found.sort()).toEqual(listed.sort());
});
