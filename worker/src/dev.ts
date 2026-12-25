// Local-mode helpers (PLAN §6.3): read what the provider stand-ins recorded, clear it, and set a
// pretend balance. Answer 404 outside local and test environments. These are developer tools, not
// operations: nothing an agent needs in a deployment.
import type { Hono } from "hono";
import { CONTENT_TYPE_HEADER, PROVIDER_KINDS, isProviderKind, isRecord } from "@todospace/spec";
import { allowsLocalDev } from "./env.ts";
import { ApiError, errorResponse, noRoute } from "./errors.ts";
import type { AppEnv } from "./env.ts";
import { answerLocally } from "./providers/dba-local.ts";
import { acknowledgeLocally, localLedgerAdmin, streamLocally } from "./providers/local.ts";
import { d1Recorder } from "./providers/recorder.ts";
import { apiJson } from "./respond.ts";

export function registerDevRoutes(app: Hono<AppEnv>): void {
  app.use("/dev/*", async (c, next) => {
    if (!allowsLocalDev(c.env)) return errorResponse(noRoute("only in local mode"));
    await next();
  });

  app.get("/dev/recordings", async (c) => {
    const provider = c.req.query("provider");
    if (provider !== undefined && !isProviderKind(provider)) {
      return errorResponse(new ApiError("validation_failed", `provider must be one of ${PROVIDER_KINDS.join(", ")}`));
    }
    return apiJson({ recordings: await d1Recorder(c.env.DB).list(provider) });
  });

  // Clears what the stand-ins recorded and the pretend ledger: a fresh start for a local run.
  app.delete("/dev/recordings", async (c) => {
    await d1Recorder(c.env.DB).clear();
    await localLedgerAdmin(c.env.DB).reset();
    return apiJson({ cleared: true });
  });

  // The stand-in for devicebasedauth.org, for browsers, devices and tests.
  app.all("/dev/dba/*", (c) => answerLocally(c.env, c.req.raw));

  // Acknowledge a message the messaging stand-in recorded, as whoever got it would.
  app.post("/dev/messages/:id/ack", async (c) => {
    await acknowledgeLocally(d1Recorder(c.env.DB), c.req.param("id"), c.req.query("via") ?? "sms");
    return apiJson({ acked: true });
  });

  // Listen at a topic, as at SubEtha's own address for it.
  app.get("/dev/subetha/:handle/:name/json", (c) => {
    const topic = `${c.req.param("handle")}/${c.req.param("name")}`;
    return new Response(streamLocally(d1Recorder(c.env.DB), topic, (c.req.query("tags_any") ?? "").split(","), Number(c.req.query("since") ?? 0)), { headers: { [CONTENT_TYPE_HEADER]: "application/x-ndjson" } });
  });

  app.put("/dev/ledger/:payer", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const amount = isRecord(body) ? body.microdollars : undefined;
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) {
      return errorResponse(new ApiError("validation_failed", "microdollars must be a whole, non-negative number"));
    }
    await localLedgerAdmin(c.env.DB).setBalance(c.req.param("payer"), amount);
    return apiJson({ payer: c.req.param("payer"), balance: amount });
  });
}
