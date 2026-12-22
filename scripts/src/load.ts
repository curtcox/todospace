// How fast one organization hands out work (^load-tests): workers asking and reporting done as fast
// as they can, against a fresh local-mode `wrangler dev`, with more and more tasks ready. Run with
// `pnpm run load`, or `pnpm run load -- <ready tasks>...`. It takes about a minute. The numbers are
// this computer's, so compare them with each other and with earlier runs here, not with a deployment.
import { LOCALDEV_SCHEME, createClient, type TodospaceClient } from "@todospace/spec";
import { startLocalWorker } from "./local-worker.ts";

const READY = [100, 2000, 10_000];
const WORKERS = 16;
const RUN_MS = 6000;
const REPORT_AT_ONCE = 100;

const given = process.argv.slice(2).filter((a) => a !== "--").map(Number);
if (given.some((n) => !Number.isInteger(n) || n < 1)) throw new Error("say how many tasks are ready, as whole numbers");

const at = (sorted: readonly number[], share: number): string => (sorted[Math.floor(sorted.length * share)] ?? 0).toFixed(0);

/** One client's work until the time is up: ask, report done, again. Answers how long each ask took, in ms. */
async function work(client: TodospaceClient, organization: string, until: number, asks: number[]): Promise<void> {
  while (Date.now() < until) {
    const started = performance.now();
    const asked = await client.call("ask_for_work", { organization });
    asks.push(performance.now() - started);
    if (asked.outcome !== "task") throw new Error("ran out of tasks: start with more ready");
    // A new task for each one done, so as many stay ready.
    await Promise.all([
      client.call("report_done", { organization, lease: asked.lease.id, fence: asked.lease.fence, outcome: "done" }),
      client.call("report_needed", { organization, tasks: [{ title: "Load" }] }),
    ]);
  }
}

const worker = await startLocalWorker();
try {
  const clientOf = (name: string) => createClient({ baseUrl: worker.base, headers: { authorization: `${LOCALDEV_SCHEME} ${name}` } });
  const owner = clientOf("load");
  const rows: Record<string, string | number>[] = [];
  for (const ready of given.length ? given : READY) {
    const { id: organization } = await owner.call("create_organization", { name: `Load ${String(ready)}` });
    const clients = await Promise.all(
      Array.from({ length: WORKERS }, async (_, i) => {
        const client = clientOf(`load-${String(i)}`);
        const { code } = await owner.call("invite_member", { organization, roles: ["worker"] });
        await client.call("accept_invitation", { code });
        return client;
      }),
    );
    for (let left = ready; left > 0; left -= REPORT_AT_ONCE) {
      await owner.call("report_needed", { organization, tasks: Array.from({ length: Math.min(left, REPORT_AT_ONCE) }, () => ({ title: "Load" })) });
    }
    const asks: number[] = [];
    const started = Date.now();
    await Promise.all(clients.map((c) => work(c, organization, started + RUN_MS, asks)));
    const seconds = (Date.now() - started) / 1000;
    asks.sort((a, b) => a - b);
    rows.push({ "ready tasks": ready, "claims/s": Math.round(asks.length / seconds), "ask p50 ms": at(asks, 0.5), "ask p95 ms": at(asks, 0.95) });
  }
  console.table(rows);
} finally {
  worker.stop();
}
