// Bindings and variables the Worker receives. Environment checks go through the helpers below
// (AGENTS.md: environment checks), never by comparing ENVIRONMENT directly; what each environment
// allows is declared in @todospace/spec (environments.ts).
import { NAMESPACE, RENDERED_VARS, SUBETHA_ORIGIN, environmentDefinition, reportSettings, type Environment, type ProviderVars, type ReportsTo } from "@todospace/spec";
import type { FaultsObject, OrgObject, PayerObject } from "./objects.ts";

/** Which implementation backs each outside service comes from ProviderVars (LEDGER_PROVIDER and the rest; default local). */
export interface Env extends ProviderVars {
  ENVIRONMENT: Environment;
  PUBLIC_URL: string;
  /** The global directory (PLAN §6.1). */
  DB: D1Database;
  /** One Durable Object per organization, named by its id (PLAN §6.1). */
  ORG: DurableObjectNamespace<OrgObject>;
  /** One per account that pays, named by its account id (PLAN §6.1). */
  PAYER: DurableObjectNamespace<PayerObject>;
  /** One for the instance: the faults its operator is told of (worker/src/faults.ts). */
  FAULTS: DurableObjectNamespace<FaultsObject>;
  ASSETS?: Fetcher;
  /** The DBA account that may claim a deployed instance (rendered from its instance file). */
  OWNER_DBA_ACCOUNT?: string;
  /** What this instance goes by at its issuer and its tally, if not todospace (namespaceOf). */
  NAMESPACE?: string;
  /** Where problem reports go, as JSON (REPORT_SETTINGS in spec), from the instance file. Without it none are taken or sent. */
  PROBLEM_REPORTS?: string;
  /** Which version this is: its tag is the commit deployed (scripts/src/deploy.ts), and empty in local mode. */
  VERSION?: WorkerVersionMetadata;
  /** Whose credentials to accept, instead of devicebasedauth.org (or, in local mode, its stand-in). */
  DBA_ISSUER?: string;
  /** A secret: the API key of the DBA account that owns this site there, for grants only DBA can decide (PLAN §7). Without it those give nothing. */
  DBA_API_KEY?: string;
  /** A secret: what tally knows this service by (PLAN §10). Without it nothing can be charged, so what costs anything is refused. */
  TALLY_KEY?: string;
  /** Another tally than devicebasedauth.org's. */
  TALLY_ORIGIN?: string;
  /** A secret: what credentials that organizations give todospace are encrypted with (worker/src/sealed.ts). Without it none is taken. */
  SEALING_KEY?: string;
  /** Another SubEtha than subetha.us. */
  SUBETHA_ORIGIN?: string;
  /** Another HashBin than hashbin.org. */
  HASHBIN_ORIGIN?: string;
  /** Remembers the DPoP proofs DBA credentials came with, so none works twice (PLAN §6.1). */
  DBA_REPLAY: DurableObjectNamespace;
  /** Calls in a minute, by one caller, in one organization and from one address with nobody signed in (worker/src/limits.ts). */
  CALLER_RATE: RateLimit;
  ORGANIZATION_RATE: RateLimit;
  VISITOR_RATE: RateLimit;
}

// Every variable the instance renderer writes is one the Worker declares.
RENDERED_VARS satisfies readonly (keyof Env)[];

/** Local-mode credentials, provider stand-ins and dev routes work only here (AGENTS.md). */
export const allowsLocalDev = (env: Env): boolean => environmentDefinition(env.ENVIRONMENT).localDev;

/** What comes before the colon in the actions credentials are granted here, and the service this is at tally. */
export const namespaceOf = (env: Env): string => env.NAMESPACE ?? NAMESPACE;

/** What is deployed, for a problem report to name. */
const releaseOf = (env: Env): string => env.VERSION?.tag || "unknown";

/** Where problem reports about this instance go; null when its operator takes none. */
export function problemReportsOf(env: Env): ReportsTo | null {
  const to = reportSettings(env.PROBLEM_REPORTS);
  return to === null ? null : { to, relay: env.SUBETHA_ORIGIN ?? SUBETHA_ORIGIN, release: releaseOf(env) };
}

/** Hono bindings for the app and its route groups. operation: what is being run, once that is known. */
export type AppEnv = { Bindings: Env; Variables: { operation?: string } };
