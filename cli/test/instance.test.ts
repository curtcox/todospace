import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";
import { parseJsonc } from "@todospace/spec";
import { INSTANCE_SCHEMA_PATH, instanceSchemaText, REPO_ROOT } from "../src/instance.ts";

const EXAMPLE = join(REPO_ROOT, "examples/instance.example.json");

function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  return main(args, { out: (l) => out.push(l), err: (l) => err.push(l) }).then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
}

describe("todospace instance", () => {
  it("checks the example", async () => {
    expect(await run(["instance", "check", EXAMPLE])).toMatchObject({ code: 0, out: `${EXAMPLE}: production, staging` });
  });

  it("renders an environment to a Wrangler config pointing into the checkout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "todospace-render-"));
    const r = await run(["instance", "render", EXAMPLE, "--env", "staging", "--out", dir]);
    expect(r).toMatchObject({ code: 0, out: join(dir, "wrangler.jsonc") });
    const config = parseJsonc(readFileSync(join(dir, "wrangler.jsonc"), "utf8")) as { name: string; main: string; vars: Record<string, string>; d1_databases: { migrations_dir: string }[] };
    expect(config).toMatchObject({ name: "todospace-staging", vars: { ENVIRONMENT: "staging", PUBLIC_URL: "https://tasks-staging.example.com" } });
    expect(join(dir, config.main)).toBe(join(REPO_ROOT, "worker/src/index.ts"));
    expect(join(dir, config.d1_databases[0]!.migrations_dir)).toBe(join(REPO_ROOT, "worker/migrations"));
  });

  it("reports bad environments, files and usage", async () => {
    expect(await run(["instance", "render", EXAMPLE, "--env", "nope", "--out", tmpdir()])).toMatchObject({ code: 1, err: expect.stringContaining("no environment nope") });
    expect(await run(["instance", "check", join(REPO_ROOT, "package.json")])).toMatchObject({ code: 1, err: expect.stringContaining("is not a valid instance file") });
    expect((await run(["instance"])).code).toBe(2);
  });

  it("keeps spec/instance.schema.json in step (regenerate with `pnpm todospace instance schema --write`)", () => {
    expect(readFileSync(INSTANCE_SCHEMA_PATH, "utf8")).toBe(instanceSchemaText());
  });

  it("reads JSON with comments", () => {
    expect(parseJsonc('// a\n{ "a": "x // not a comment", /* b */ "b": [1, 2,], }')).toEqual({ a: "x // not a comment", b: [1, 2] });
  });
});
