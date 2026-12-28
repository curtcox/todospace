// Which implementation backs each outside service (PLAN §6.3). `local` stand-ins need no accounts
// and record what they would have sent; they are refused outside local and test environments.
// The others are the real 256t services, built in later phases.
import { keysOf, oneOf } from "./schema.ts";

export const PROVIDER_CHOICES = {
  ledger: ["local", "tally"],
  messaging: ["local", "subetha"],
  content: ["local", "hashbin"],
} as const;

export type ProviderKind = keyof typeof PROVIDER_CHOICES;
export const PROVIDER_KINDS = keysOf(PROVIDER_CHOICES);
export const isProviderKind = oneOf(PROVIDER_KINDS);
export type ProviderChoice<K extends ProviderKind> = (typeof PROVIDER_CHOICES)[K][number];
/** Every provider name, of any kind: the closed set the repository checks see. */
export type ProviderChoiceName = ProviderChoice<ProviderKind>;
/** The stand-in every kind has, refused outside local mode; the default when nothing is configured. */
export const LOCAL_PROVIDER = "local" satisfies ProviderChoiceName;

/** SubEtha, which carries messages to people (PLAN §5.10), unless an instance names another. */
export const SUBETHA_ORIGIN = "https://subetha.us";

/** HashBin, which keeps what is published by its 256t CID (PLAN §8.8), unless an instance names another. */
export const HASHBIN_ORIGIN = "https://hashbin.org";
/** Where anyone reads content by its CID. */
const CONTENT_ORIGIN = "https://256t.us";
export const contentUrl = (cid: string): string => `${CONTENT_ORIGIN}/${cid}`;

/** tally, which keeps the money (PLAN §10), and where people set what they allow todospace to spend, unless an instance names another. */
export const TALLY_ORIGIN = "https://tally.devicebasedauth.org";

/** The environment variable naming each kind's provider. */
export const PROVIDER_VARS = {
  ledger: "LEDGER_PROVIDER",
  messaging: "MESSAGING_PROVIDER",
  content: "CONTENT_PROVIDER",
} as const satisfies Record<ProviderKind, string>;
export type ProviderVar = (typeof PROVIDER_VARS)[ProviderKind];

/** The Worker's provider variables, as text it has yet to check (worker/src/providers). */
export type ProviderVars = { [K in ProviderKind as (typeof PROVIDER_VARS)[K]]?: string };

/** A ledger reservation's life: held until committed to its actual cost or released unspent (PLAN §10). */
export const RESERVATION_STATES = ["held", "committed", "released"] as const;
export type ReservationState = (typeof RESERVATION_STATES)[number];
