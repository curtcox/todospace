// `todospace cronly`: what it says to save at cronly.
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";

async function cli(args: string[], env: Record<string, string> = { TODOSPACE_URL: "https://tasks.example.com", TODOSPACE_ORG: "org_01ABC" }, namespace = "todospace") {
  const [out, err]: [string[], string[]] = [[], []];
  const code = await main(["cronly", ...args], { out: (l) => out.push(l), err: (l) => err.push(l), env, fetch: async () => Response.json({ methods: ["devicebasedauth"], issuer: "https://devicebasedauth.org", audience: "tasks.example.com", namespace }) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("todospace cronly", () => {
  it("is the call, its schedule, and a credential for that call alone", async () => {
    const r = await cli(["--cron", "30 7 * * 1-5", "--timezone", "Europe/Paris", "--monthly-usd", "0.5"]);
    expect(r.code).toBe(0);
    const name = "todospace-org-01abc";
    expect(JSON.parse(r.out)).toEqual([
      {
        method: "PUT",
        path: `/api/actions/${name}`,
        body: { type: "http", method: "POST", url: "https://tasks.example.com/v1/organizations/org_01ABC/system/run", headers: { Authorization: "{{dba.tasks.example.com}}", "Idempotency-Key": "{{run.id}}" }, timeout_seconds: 30 },
      },
      { method: "PUT", path: `/api/jobs/${name}`, body: { action: name, cron: "30 7 * * 1-5", timezone: "Europe/Paris", overlap: "skip", missed: "run_once", retries: 2 } },
      {
        method: "POST",
        path: `/api/jobs/${name}/dba`,
        body: { access: { aud: ["tasks.example.com"], grants: [{ actions: ["todospace:system:run"], resources: ["org:org_01ABC"], limits: { spend_usd_per_month: 0.5 } }] } },
      },
    ]);
    expect(JSON.parse((await cli([])).out)[1].body).toMatchObject({ cron: "0 6 * * *", timezone: "UTC" });
    expect((await cli([], undefined, "mytasks")).out).toContain('"mytasks:system:run"');
  });

  it("refuses what cronly could not call or keep to", async () => {
    for (const [args, why] of [
      [["--url", "http://localhost:8787"], "https"],
      [["--cron", "daily"], "five fields"],
      [["--monthly-usd", "lots"], "US dollars"],
      [["--daily"], "no --daily"],
      [["now"], "only flags"],
    ] as const) {
      const r = await cli([...args]);
      expect(r.code, why).toBe(2);
      expect(r.err).toContain(why);
    }
    expect((await cli([], { TODOSPACE_URL: "https://tasks.example.com" })).err).toContain("TODOSPACE_ORG");
    expect((await cli([], { TODOSPACE_ORG: "org_1" })).err).toContain("TODOSPACE_URL");
  });
});
