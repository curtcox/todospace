// `todospace export`, against a stand-in server.
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyPage, type ExportPage } from "@todospace/spec";
import { main } from "../src/cli.ts";
import { EXPORT_SCHEMA_PATH, exportSchemaText } from "../src/export.ts";

const ORG = "org_test";
const AT = "2026-12-24T00:00:00.000Z";
const budget = (principal: string) => ({ principal, monthly_microdollars: 1 });
const PAGES: Record<string, ExportPage> = {
  "": { ...emptyPage(AT), budgets: [budget("a")], next: "two" },
  two: { ...emptyPage("2026-12-24T00:00:09.000Z"), budgets: [budget("b")], organization: { id: ORG, name: "Garden", visibility: "private", created_by: "a", created_at: AT, payer: null } },
};

async function cli(args: string[], pages = PAGES, env: Record<string, string> = { TODOSPACE_ORG: ORG }) {
  const [out, err]: [string[], string[]] = [[], []];
  const fetch = async (url: string | URL | Request) => {
    const page = pages[new URL(String(url)).searchParams.get("after") ?? ""];
    return new Response(JSON.stringify(page ?? { error: { code: "forbidden", message: "not yours" } }), { status: page ? 200 : 403, headers: { "content-type": "application/json" } });
  };
  const code = await main(["export", ...args], { out: (l) => out.push(l), err: (l) => err.push(l), env: { TODOSPACE_URL: "https://todospace.test", TODOSPACE_AS: "ana", ...env }, fetch });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("todospace export", () => {
  it("prints the pages as one document", async () => {
    const r = await cli([]);
    expect(r).toMatchObject({ code: 0, err: "" });
    const { next: _next, ...whole } = { ...PAGES.two!, at: AT, budgets: [budget("a"), budget("b")] };
    expect(JSON.parse(r.out)).toEqual(whole);
  });

  it("writes a file only its owner can read, in place of the one before", async () => {
    const dir = mkdtempSync(join(tmpdir(), "todospace-export-"));
    const file = join(dir, "garden.json");
    writeFileSync(file, "before");
    expect(await cli([file])).toEqual({ code: 0, out: "", err: `${file}: 2 items` });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ organization: { name: "Garden" } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // One that does not finish leaves the copy there was.
    const { "": first } = PAGES;
    expect(await cli([file], { "": first! })).toMatchObject({ code: 1, err: "forbidden: not yours" });
    expect(JSON.parse(readFileSync(file, "utf8")).budgets.length).toBe(2);
    expect(readdirSync(dir)).toEqual(["garden.json"]);
  });

  it("refuses flags it does not know, two files and no organization", async () => {
    expect(await cli(["--all"])).toMatchObject({ code: 2, err: expect.stringContaining("no --all") });
    expect((await cli(["a", "b"])).code).toBe(2);
    expect(await cli([], PAGES, {})).toMatchObject({ code: 2, err: expect.stringContaining("TODOSPACE_ORG") });
  });

  it("keeps spec/export.schema.json in step (regenerate with `pnpm --silent todospace export --schema > spec/export.schema.json`)", async () => {
    expect((await cli(["--schema"])).out).toBe(exportSchemaText());
    expect(readFileSync(EXPORT_SCHEMA_PATH, "utf8")).toBe(`${exportSchemaText()}\n`);
  });
});
