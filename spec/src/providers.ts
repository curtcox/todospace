// Which implementation backs each outside service (PLAN §6.3). `local` stand-ins need no accounts
// and record what they would have sent; they are refused outside local and test environments.
// The others are the real 256t services, built in later phases.

export const PROVIDER_CHOICES = {
  ledger: ["local", "tally"],
  messaging: ["local", "subetha"],
  scheduler: ["local", "cronly"],
  content: ["local", "hashbin"],
} as const;

export type ProviderKind = keyof typeof PROVIDER_CHOICES;
export const PROVIDER_KINDS = Object.keys(PROVIDER_CHOICES) as ProviderKind[];
export type ProviderChoice<K extends ProviderKind> = (typeof PROVIDER_CHOICES)[K][number];

/** The environment variable naming each kind's provider. */
export const PROVIDER_VARS: Record<ProviderKind, string> = {
  ledger: "LEDGER_PROVIDER",
  messaging: "MESSAGING_PROVIDER",
  scheduler: "SCHEDULER_PROVIDER",
  content: "CONTENT_PROVIDER",
};
