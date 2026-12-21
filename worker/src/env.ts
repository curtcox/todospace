// Bindings and variables the Worker receives. Environment checks go through the helpers below
// (AGENTS.md: environment checks), never by comparing ENVIRONMENT directly; what each environment
// allows is declared in @todospace/spec (environments.ts).
import { environmentDefinition, type Environment } from "@todospace/spec";

export interface Env {
  ENVIRONMENT: Environment;
  PUBLIC_URL: string;
  /** The global directory (PLAN §6.1). */
  DB: D1Database;
  ASSETS?: Fetcher;
  /** Which implementation backs each outside service (spec/src/providers.ts); default local. */
  LEDGER_PROVIDER?: string;
  MESSAGING_PROVIDER?: string;
  SCHEDULER_PROVIDER?: string;
  CONTENT_PROVIDER?: string;
  /** The DBA account that may claim a deployed instance (rendered from its instance file). */
  OWNER_DBA_ACCOUNT?: string;
}

export const isProduction = (env: Env): boolean => environmentDefinition(env.ENVIRONMENT).production;
/** Local-mode credentials, provider stand-ins and dev routes work only here (AGENTS.md). */
export const allowsLocalDev = (env: Env): boolean => environmentDefinition(env.ENVIRONMENT).localDev;

/** Hono bindings for the app and its route groups. */
export type AppEnv = { Bindings: Env };
