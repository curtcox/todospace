// Bindings and variables the Worker receives. Environment checks go through the helpers below
// (AGENTS.md: environment checks), never by comparing ENVIRONMENT directly.

export const ENVIRONMENTS = ["local", "test", "staging", "production"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export interface Env {
  ENVIRONMENT: Environment;
  PUBLIC_URL: string;
  /** The global directory (PLAN §6.1). */
  DB: D1Database;
  ASSETS?: Fetcher;
}

export const isLocal = (env: Env): boolean => env.ENVIRONMENT === "local";
export const isTest = (env: Env): boolean => env.ENVIRONMENT === "test";
export const isProduction = (env: Env): boolean => env.ENVIRONMENT === "production";
/** Local-mode credentials and dev routes work only here (AGENTS.md). */
export const allowsLocalDev = (env: Env): boolean => isLocal(env) || isTest(env);
