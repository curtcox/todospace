// Chooses each provider from the environment (LEDGER_PROVIDER and the like; default `local`).
// Local stand-ins are refused outside local and test environments, so a deployment can never
// silently run without billing or messaging (fail closed, PRINCIPLES §4.3.2).
import { PROVIDER_CHOICES, PROVIDER_KINDS, PROVIDER_VARS, type ProviderKind } from "@todospace/spec";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { localContent, localLedger, localMessaging, localScheduler } from "./local.ts";
import { d1Recorder } from "./recorder.ts";
import type { Providers } from "./types.ts";

export function providerChoice(env: Env, kind: ProviderKind): string {
  const value = (env as unknown as Record<string, string | undefined>)[PROVIDER_VARS[kind]] ?? "local";
  if (!(PROVIDER_CHOICES[kind] as readonly string[]).includes(value)) {
    throw new ApiError("unavailable", `${PROVIDER_VARS[kind]} must be one of ${PROVIDER_CHOICES[kind].join(", ")}`, { reason: "bad_provider_config", provider: kind });
  }
  if (value === "local" && !allowsLocalDev(env)) {
    throw new ApiError("unavailable", `${PROVIDER_VARS[kind]} is local, which is refused outside local mode`, { reason: "local_provider_refused", provider: kind });
  }
  if (value !== "local") {
    throw new ApiError("unavailable", `the ${value} provider is not built yet`, { reason: "provider_not_built", provider: kind });
  }
  return value;
}

export function providers(env: Env): Providers {
  for (const kind of PROVIDER_KINDS) providerChoice(env, kind);
  const rec = d1Recorder(env.DB);
  return {
    ledger: localLedger(env.DB, rec),
    messaging: localMessaging(rec),
    scheduler: localScheduler(rec),
    content: localContent(rec),
  };
}
