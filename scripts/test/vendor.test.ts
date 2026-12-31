// Code copied from elsewhere is unchanged: each file has the hash its README lists.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const sumOf = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

it("tally's client in worker/vendor is as it was released", () => {
  const dir = join(import.meta.dirname, "../../worker/vendor/tally");
  const listed = [...readFileSync(join(dir, "README.md"), "utf8").matchAll(/^\| (\S+) \| `([0-9a-f]{64})` \|$/gm)].map(([, name, sum]) => [name, sum]);
  const found = readdirSync(dir).filter((f) => f !== "README.md").map((f) => [f, sumOf(join(dir, f))]);
  expect(listed.length).toBeGreaterThan(0);
  expect(found.sort()).toEqual(listed.sort());
});

it.each(["cli/vendor/todo-v0.2.0", "ui/vendor/fragment-kit-v0.12.2", "spec/vendor/subetha-reports-v0.1.0"])("%s is the files its SHA256SUMS lists, unchanged", (path) => {
  const dir = join(import.meta.dirname, "../..", path);
  const listed = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n").map((l) => l.split("  "));
  const code = readdirSync(join(dir, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".js")).map((f) => `src/${f}`);
  expect(listed).toEqual(["LICENSE", ...code].sort().map((f) => [sumOf(join(dir, f)), f]));
});
