// The environments a todospace Worker runs in, declared once with what each allows (AGENTS.md:
// one source for closed sets). The Worker's environment checks (worker/src/env.ts) and the
// instance renderer (instance.ts) both read this.

/**
 * The Authorization scheme of local mode's credentials (PLAN §6.3): `LocalDev <name>`. Schemes
 * compare without case; this is the lowercase form, also the principal's credential id.
 */
export const LOCALDEV_SCHEME = "localdev";

/** The reason an unauthenticated error gives when LocalDev credentials reach a server not in local mode. */
export const LOCALDEV_REFUSED = "localdev_refused";

export interface EnvironmentDefinition {
  name: string;
  /** Rendered from an instance file and deployed to Cloudflare. */
  deployed: boolean;
  /** LocalDev credentials, local provider stand-ins and /dev routes work here (PLAN §6.3). */
  localDev: boolean;
  production: boolean;
}

export const ENVIRONMENT_DEFINITIONS = [
  { name: "local", deployed: false, localDev: true, production: false },
  { name: "test", deployed: false, localDev: true, production: false },
  { name: "staging", deployed: true, localDev: false, production: false },
  { name: "production", deployed: true, localDev: false, production: true },
] as const satisfies readonly EnvironmentDefinition[];

export type Environment = (typeof ENVIRONMENT_DEFINITIONS)[number]["name"];
export const ENVIRONMENTS: readonly Environment[] = ENVIRONMENT_DEFINITIONS.map((d) => d.name);

const BY_NAME: ReadonlyMap<string, EnvironmentDefinition> = new Map(ENVIRONMENT_DEFINITIONS.map((d) => [d.name, d]));

/** An environment's definition; an unknown name (a misconfigured Worker) allows nothing. */
export const environmentDefinition = (name: string): EnvironmentDefinition =>
  BY_NAME.get(name) ?? { name, deployed: true, localDev: false, production: false };

/** The environment an instance file's environment deploys as: production or not. */
export function deployedEnvironment(production: boolean): Environment {
  const d = ENVIRONMENT_DEFINITIONS.find((e) => e.deployed && e.production === production);
  if (!d) throw new Error(`no deployed environment has production: ${production}`);
  return d.name;
}
