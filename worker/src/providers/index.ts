// Chooses each provider from the environment (LEDGER_PROVIDER and the like; default `local`) from
// one registry. Every choice @todospace/spec allows (PROVIDER_CHOICES) has a factory, so a new
// choice without an implementation does not compile. Local stand-ins are refused outside local and test environments, so a deployment can
// never silently run without billing or messaging (fail closed, PRINCIPLES §4.3.2).
import { LOCAL_PROVIDER, PROVIDER_CHOICES, PROVIDER_VARS, oneOf, type ProviderChoice, type ProviderKind } from "@todospace/spec";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError, NOT_SET_UP } from "../errors.ts";
import { hashbinContent } from "./hashbin.ts";
import { localContent, localLedger, localMessaging } from "./local.ts";
import { d1Recorder, type Recorder } from "./recorder.ts";
import { subethaMessaging } from "./subetha.ts";
import { tallyLedger } from "./tally.ts";
import type { Content, Ledger, Messaging, Providers } from "./types.ts";

/** What a factory may use to build its provider. */
interface Deps {
  env: Env;
  recorder: Recorder;
}

type Factory<K extends ProviderKind> = (deps: Deps) => Providers[K];
type Registry = { [K in ProviderKind]: { [C in ProviderChoice<K>]: Factory<K> } };

const REGISTRY: Registry = {
  ledger: { local: ({ env, recorder }) => localLedger(env.DB, recorder), tally: ({ env }) => tallyLedger(env) },
  messaging: { local: ({ recorder }) => localMessaging(recorder), subetha: ({ env }) => subethaMessaging(env) },
  content: { local: ({ recorder }) => localContent(recorder), hashbin: ({ env }) => hashbinContent(env) },
};

const isChoice = <K extends ProviderKind>(kind: K, value: string): value is ProviderChoice<K> => oneOf<ProviderChoice<K>>(PROVIDER_CHOICES[kind])(value);

/** The configured choice for one kind of provider, refusing unknown values and local stand-ins outside local mode. */
function providerChoice<K extends ProviderKind>(env: Env, kind: K): ProviderChoice<K> {
  const value = env[PROVIDER_VARS[kind]] ?? LOCAL_PROVIDER;
  if (!isChoice(kind, value)) {
    throw new ApiError("unavailable", `${PROVIDER_VARS[kind]} must be one of ${PROVIDER_CHOICES[kind].join(", ")}`, { reason: NOT_SET_UP.provider, provider: kind });
  }
  if (value === LOCAL_PROVIDER && !allowsLocalDev(env)) {
    throw new ApiError("unavailable", `${PROVIDER_VARS[kind]} is local, which is refused outside local mode`, { reason: NOT_SET_UP.localProvider, provider: kind });
  }
  return value;
}

function provider<K extends ProviderKind>(kind: K, deps: Deps): Providers[K] {
  const choice = providerChoice(deps.env, kind);
  const make: Factory<K> = REGISTRY[kind][choice];
  return make(deps);
}

/** Who keeps the money, alone: used without the providers a phase has yet to build. */
export const ledgerOf = (env: Env): Ledger => provider("ledger", { env, recorder: d1Recorder(env.DB) });

/** Who carries messages to people, alone, for the same reason. */
export const messagingOf = (env: Env): Messaging => provider("messaging", { env, recorder: d1Recorder(env.DB) });

/** Who keeps what is published, alone, for the same reason. */
export const contentOf = (env: Env): Content => provider("content", { env, recorder: d1Recorder(env.DB) });

export function providers(env: Env): Providers {
  const deps: Deps = { env, recorder: d1Recorder(env.DB) };
  return {
    ledger: provider("ledger", deps),
    messaging: provider("messaging", deps),
    content: provider("content", deps),
  };
}
