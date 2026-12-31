// `todospace report-problem`: only a person sends one, after seeing all of it (cli/src/report-problem.ts).
import { describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli.ts";

const KEY = { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" };
const REPORTS = { to: { topic: "@op/reports", key: KEY, days: 14 }, relay: "https://subetha.us", release: "abc123" };
const URL_ = "https://tasks.test";

function terminal(answers: string[] | null, said: object = { problem_reports: REPORTS }) {
  const seen = { out: "", err: "", asked: [] as string[], sent: [] as Record<string, unknown>[] };
  const io: Io = {
    out: (line) => (seen.out += line + "\n"),
    err: (line) => (seen.err += line + "\n"),
    env: { TODOSPACE_URL: URL_, TODOSPACE_AS: "ana" },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.url === "https://subetha.us/v1/reports") {
        const body = (await request.json()) as Record<string, unknown>;
        seen.sent.push(body);
        return Response.json({ id: body.id, expires: 2_000_000_000 });
      }
      if (request.url.endsWith("/v1/sign-in")) return Response.json({ methods: ["devicebasedauth"], issuer: "https://devicebasedauth.org", audience: "tasks.test", namespace: "todospace", ...said });
      const [status, code] = request.url.endsWith("/v1/me") ? [503, "unavailable"] : [404, "not_found"];
      return Response.json({ error: { code, message: "no" } }, { status: Number(status), headers: { "cf-ray": "9f0c-ORD" } });
    },
    ...(answers === null ? {} : { ask: async (question: string) => { seen.asked.push(question); return Promise.resolve(answers.shift() ?? ""); } }),
  };
  return { io, seen };
}

describe("report-problem", () => {
  it("shows all that would be sent, and sends it sealed after a yes", async () => {
    const { io, seen } = terminal(["The page is blank, my key is se_abcdefghijklmnopqrstuvwxyz0123456789", "y"]);
    expect(await main(["report-problem", "--code", "unavailable", "--request", "9f0c-ORD"], io)).toBe(0);
    expect(seen.err).toContain("The page is blank");
    expect(seen.err).toContain("unavailable");
    expect(seen.err).toContain("9f0c-ORD");
    expect(seen.err).toContain("deleted after 14 days");
    expect(seen.err).not.toContain("se_abcdef");
    expect(seen.sent).toHaveLength(1);
    expect(seen.sent[0]).toMatchObject({ topic: "@op/reports" });
    expect(JSON.stringify(seen.sent[0])).not.toContain("blank");
    expect(seen.out).toContain(String(seen.sent[0]?.id));
  });

  it("sends nothing without a yes, or a person, or an operator who takes them", async () => {
    const no = terminal(["Slow", ""]);
    expect(await main(["report-problem"], no.io)).toBe(1);
    const agent = terminal(null);
    expect(await main(["report-problem"], agent.io)).toBe(1);
    expect(agent.seen.err).toContain("needs a person at a terminal");
    // The second is an instance deployed before there were any.
    for (const none of [{ problem_reports: null }, {}]) {
      const off = terminal(["Slow", "y"], none);
      expect(await main(["report-problem"], off.io)).toBe(1);
      expect(off.seen.err).toContain("take no problem reports");
      expect(off.seen.asked).toEqual([]);
    }
    expect([no, agent].flatMap((t) => t.seen.sent)).toEqual([]);
  });

  it("refuses a flag that could carry anything else", async () => {
    const { io, seen } = terminal(["x", "y"]);
    expect(await main(["report-problem", "--code", "Fire Pat"], io)).toBe(2);
    expect(seen.asked).toEqual([]);
  });
});

describe("a call that fails", () => {
  it("says how to report a fault to a person, and only then", async () => {
    const person = terminal([]);
    expect(await main(["whoami"], person.io)).toBe(1);
    expect(person.seen.err).toContain("todospace report-problem --code unavailable --request 9f0c-ORD");
    expect(person.seen.asked).toEqual([]);
    const theirs = terminal([]);
    await main(["get-organization", "--organization", "org_1"], theirs.io);
    const agent = terminal(null);
    await main(["whoami"], agent.io);
    expect(theirs.seen.err + agent.seen.err).not.toContain("report-problem");
  });
});
