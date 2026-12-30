// `todospace export --check`: which audit snapshots an export's events are those of.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeCid, snapshotText } from "@todospace/spec";
import vectors from "@todospace/spec/vectors/audit.json" with { type: "json" };
import { main } from "../src/cli.ts";

const events = vectors.events.map((v) => v.event);
const links = await Promise.all(vectors.events.map(async (v) => `t256:${await computeCid(snapshotText(v.hash))}`));
const [first = "", second = ""] = links;

async function check(whole: object, args: string[] = []) {
  const file = join(mkdtempSync(join(tmpdir(), "todospace-check-")), "export.json");
  writeFileSync(file, JSON.stringify({ organization: { id: vectors.organization }, events, snapshots: links.map((ref) => ({ ref })), ...whole }));
  const [out, err]: [string[], string[]] = [[], []];
  const code = await main(["export", "--check", file, ...args], { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("todospace export --check", () => {
  it("finds every snapshot in an export that nobody changed", async () => {
    const r = await check({});
    expect(r).toMatchObject({ code: 0, err: expect.stringContaining("your HashBin account") });
    expect(r.out.split("\n")).toEqual([expect.stringContaining(`ok: ${first} is of the events up to 1`), expect.stringContaining(`ok: ${second} is of the events up to 3`)]);
    expect(await check({ snapshots: [] }, [second])).toMatchObject({ code: 0, err: "" });
  });

  it("does not find those after an event that was changed or taken away, nor another organization's", async () => {
    const changed = await check({ events: events.map((e, i) => (i === 1 ? { ...e, actor: "dba:user_2" } : e)) });
    expect(changed.code).toBe(1);
    expect(changed.out).toContain(`ok: ${first}`);
    expect(changed.out).toContain(`NOT FOUND: ${second}`);
    for (const whole of [{ events: events.slice(1) }, { organization: { id: "org_2" } }]) expect((await check(whole)).out).not.toContain("ok:");
  });

  it("says when there is nothing to check, or no export", async () => {
    expect(await check({ snapshots: [] })).toMatchObject({ code: 1, err: expect.stringContaining("lists no audit snapshots") });
    expect(await check({}, ["https://example.com"])).toMatchObject({ code: 1, err: expect.stringContaining("is not a link to an audit snapshot") });
    expect(await check({ events: "none" })).toMatchObject({ code: 1, err: expect.stringContaining("not an export") });
  });
});
