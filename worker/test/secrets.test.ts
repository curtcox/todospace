// Credentials in task text (worker/src/analysis/secrets.ts). The samples are made up, and joined
// here so that no scanner takes this file for a leak.
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { withoutSecrets } from "../src/analysis/secrets.ts";

const x = (n: number) => "aB3".repeat(n).slice(0, n);
const SAMPLES: Record<string, string> = {
  "private key": ["-----BEGIN RSA PRIV", "ATE KEY-----\nMII\n-----END RSA PRIV", "ATE KEY-----"].join(""),
  "GitHub token": ["gh", "p_", x(36)].join(""),
  "AWS access key": ["AK", "IA", "ABCDEFGHIJKLMNOP"].join(""),
  "Slack token": ["xo", "xb-", "1".repeat(24)].join(""),
  "Google API key": ["AI", "za", x(35)].join(""),
  "npm token": ["np", "m_", x(36)].join(""),
  "Stripe key": ["sk", "_live_", x(24)].join(""),
  "model API key": ["sk", "-ant-", x(40)].join(""),
  "signed token": ["ey", "J", x(20), ".ey", "J", x(20), ".", x(30)].join(""),
  "invitation code": `inv_${"A1".repeat(16)}`,
};

describe("text that looks like a credential", () => {
  it("is found whatever is around it, and marked", () => {
    for (const [kind, secret] of Object.entries(SAMPLES)) {
      expect(withoutSecrets({ a: ["", `use "${secret}", please`] }), kind).toEqual({ value: { a: ["", `use "[${kind} removed]", please`] }, found: [{ path: "a[1]", kind }] });
    }
    const two = withoutSecrets(`${SAMPLES["npm token"]!} ${SAMPLES["AWS access key"]!}`);
    expect(two.found.map((f) => f.kind)).toEqual(["npm token", "AWS access key"]);
    // Cut short, the rest of a key is still one.
    expect(withoutSecrets(SAMPLES["private key"]!.slice(0, 40)).value).toBe("[private key removed]");
  });

  it("is not a hash, an id, a branch, or talk of keys", () => {
    for (const text of ["a".repeat(40), "tsk_01JFM3Z8Q4T5V6W7X8Y9ZABCDE", "ivt_01JFM3Z8Q4T5V6W7X8Y9ZABCDE", "sk-learn-pipeline-with-a-long-branch-name", "task-0123456789abcdef0123456789abcdef", "rotate the npm_token and the PRIVATE KEY", "crypto.randomUUID()", crypto.randomUUID()]) {
      expect(withoutSecrets(text), text).toEqual({ value: text, found: [] });
    }
  });
});

describe("a call with a credential in its text", () => {
  const call = async (path: string, body: unknown) => {
    const res = await SELF.fetch(`https://todospace.test/v1/organizations${path}`, { method: "POST", headers: { authorization: "LocalDev ana" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const secret = SAMPLES["GitHub token"]!;

  it("is refused when it reports work, without repeating it", async () => {
    const { body: org } = await call("", { name: "Ops" });
    const r = await call(`/${org.id}/tasks`, { tasks: [{ title: "A" }, { title: "B", body: `log in with ${secret}` }] });
    expect(r).toMatchObject({ status: 422, body: { error: { code: "validation_failed", reason: "contains_secret", problems: [{ path: "tasks[1].body" }] } } });
    expect(JSON.stringify(r.body)).not.toContain(secret);
    // Looking for one that leaked keeps nothing.
    const found = await SELF.fetch(`https://todospace.test/v1/organizations/${org.id}/search?text=${secret}`, { headers: { authorization: "LocalDev ana" } });
    expect([found.status, await found.json()]).toEqual([200, { tasks: [] }]);
  });

  it("is kept with the credential removed when it is about a lease, so finished work is not lost", async () => {
    const { body: org } = await call("", { name: "Ops" });
    await call(`/${org.id}/tasks`, { tasks: [{ title: "Whole" }] });
    const { body: asked } = await call(`/${org.id}/work/ask`, {});
    const done = await call(`/${org.id}/leases/${asked.lease.id}/report`, { fence: asked.lease.fence, outcome: "decomposed", parts: [{ title: `Rotate ${secret}` }] });
    expect(done.status).toBe(200);
    const { body: part } = await call(`/${org.id}/work/ask`, {});
    expect(part.task.title).toBe("Rotate [GitHub token removed]");
  });
});
