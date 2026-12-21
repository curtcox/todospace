// Local-mode helpers (PLAN §6.3): read what the provider stand-ins recorded, clear it, and set a
// pretend balance. Answer 404 outside local and test environments. These are developer tools, not
// operations: nothing an agent needs in a deployment.
import type { Hono } from "hono";
import { PROVIDER_KINDS, type ProviderKind } from "@todospace/spec";
import { allowsLocalDev } from "./env.ts";
import { ApiError, errorResponse } from "./errors.ts";
import type { AppEnv } from "./env.ts";
import { localLedgerAdmin } from "./providers/local.ts";
import { d1Recorder } from "./providers/recorder.ts";

export function registerDevRoutes(app: Hono<AppEnv>): void {
  app.use("/dev/*", async (c, next) => {
    if (!allowsLocalDev(c.env)) return errorResponse(new ApiError("not_found", "only in local mode", { reason: "no_route" }));
    await next();
  });

  app.get("/dev/recordings", async (c) => {
    const provider = c.req.query("provider");
    if (provider !== undefined && !(PROVIDER_KINDS as string[]).includes(provider)) {
      return errorResponse(new ApiError("validation_failed", `provider must be one of ${PROVIDER_KINDS.join(", ")}`));
    }
    return c.json({ recordings: await d1Recorder(c.env.DB).list(provider as ProviderKind | undefined) });
  });

  // Clears what the stand-ins recorded and the pretend ledger: a fresh start for a local run.
  app.delete("/dev/recordings", async (c) => {
    await d1Recorder(c.env.DB).clear();
    await localLedgerAdmin(c.env.DB).reset();
    return c.json({ cleared: true });
  });

  app.put("/dev/ledger/:payer", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { microdollars?: unknown } | null;
    const amount = body?.microdollars;
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) {
      return errorResponse(new ApiError("validation_failed", "microdollars must be a whole, non-negative number"));
    }
    await localLedgerAdmin(c.env.DB).setBalance(c.req.param("payer"), amount);
    return c.json({ payer: c.req.param("payer"), balance: amount });
  });
}
