// The environments a todospace Worker runs in, declared once with what each allows (AGENTS.md:
// one source for closed sets). The Worker's environment checks (worker/src/env.ts) and the
// instance renderer (instance.ts) both read this.

/**
 * The Authorization scheme of local mode's credentials (PLAN §6.3): `LocalDev <name>`. Schemes
 * compare without case; this is the lowercase form, also the principal's credential id.
 */
export const LOCALDEV_SCHEME = "localdev" satisfies SignInMethod;

/** The reason an unauthenticated error gives when LocalDev credentials reach a server not in local mode. */
export const LOCALDEV_REFUSED = "localdev_refused";

/** The reason an unauthenticated error gives when a call says nothing about who makes it. */
export const NO_CREDENTIAL = "no_credential";

export interface EnvironmentDefinition {
  name: string;
  /** Rendered from an instance file and deployed to Cloudflare. */
  deployed: boolean;
  /** LocalDev credentials, local provider stand-ins and /dev routes work here (PLAN §6.3). */
  localDev: boolean;
  production: boolean;
  /** Call rates and quotas apply (worker/src/limits.ts). */
  limits: boolean;
}

export const ENVIRONMENT_DEFINITIONS = [
  { name: "local", deployed: false, localDev: true, production: false, limits: false },
  { name: "test", deployed: false, localDev: true, production: false, limits: true },
  { name: "staging", deployed: true, localDev: false, production: false, limits: true },
  { name: "production", deployed: true, localDev: false, production: true, limits: true },
] as const satisfies readonly EnvironmentDefinition[];

export type Environment = (typeof ENVIRONMENT_DEFINITIONS)[number]["name"];
export const ENVIRONMENTS: readonly Environment[] = ENVIRONMENT_DEFINITIONS.map((d) => d.name);

const BY_NAME: ReadonlyMap<string, EnvironmentDefinition> = new Map(ENVIRONMENT_DEFINITIONS.map((d) => [d.name, d]));

/** An environment's definition; an unknown name (a misconfigured Worker) allows nothing extra. */
export const environmentDefinition = (name: string): EnvironmentDefinition =>
  BY_NAME.get(name) ?? { name, deployed: true, localDev: false, production: false, limits: true };

/** The environment an instance file's environment deploys as: production or not. */
export function deployedEnvironment(production: boolean): Environment {
  const d = ENVIRONMENT_DEFINITIONS.find((e) => e.deployed && e.production === production);
  if (!d) throw new Error(`no deployed environment has production: ${production}`);
  return d.name;
}

/** The ways to say who is calling: devicebasedauth.org anywhere, a LocalDev name in local mode. */
export const SIGN_IN_METHODS = ["devicebasedauth", "localdev"] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/** Why signing in with devicebasedauth.org did not work, as the website is told and tells. */
export const SIGN_IN_PROBLEMS = {
  stale: "That sign-in took too long, or was started in another browser. Try again.",
  declined: "devicebasedauth.org did not confirm the sign-in.",
  unreachable: "devicebasedauth.org cannot be reached now. Try again in a moment.",
} as const;
export type SignInProblem = keyof typeof SIGN_IN_PROBLEMS;
/** The query parameter that carries the problem to the website. */
export const SIGN_IN_PROBLEM_PARAM = "sign_in_problem";
