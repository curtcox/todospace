import { describe, expect, it } from "vitest";
import { ENVIRONMENTS, RENDERED_VARS, DEPLOYED_ENVIRONMENT, environmentDefinition, renderWrangler, validateInstance, type Instance, type InstanceEnv } from "../src/index.ts";

const env = (over: Partial<InstanceEnv> = {}): InstanceEnv => ({
  worker: "todospace",
  host: "tasks.example.com",
  account_id: "0".repeat(32),
  prefix: "todospace",
  d1_id: "00000000-0000-0000-0000-000000000000",
  providers: { ledger: "tally", messaging: "subetha", content: "hashbin" },
  ...over,
});
const paths = (value: unknown) => validateInstance(value).map((p) => p.path);

describe("instance files", () => {
  it("accept a complete environment", () => {
    expect(validateInstance({ environments: { production: env() } })).toEqual([]);
  });

  it("refuse local providers, secrets, rendered vars and shared resources", () => {
    expect(paths({ environments: { production: env({ providers: { ...env().providers, ledger: "local" as "tally" } }) } })).toEqual(["environments.production.providers.ledger"]);
    expect(paths({ environments: { production: env({ vars: { TALLY_TOKEN: "x", ENVIRONMENT: "local", lower: "x" } }) } })).toEqual([
      "environments.production.vars.TALLY_TOKEN",
      "environments.production.vars.ENVIRONMENT",
      "environments.production.vars.lower",
    ]);
    expect(paths({ environments: { a: env(), b: env({ worker: "other", host: "b.example.com" }) } })).toEqual(["environments.b.prefix"]);
    expect(paths({ environments: { a: env(), b: env({ account_id: "1".repeat(32), host: "tasks.example.com" }) } })).toEqual(["environments.b.host"]);
    expect(paths({ environments: {} })).toEqual(["environments"]);
    expect(paths({ environments: { staging: { ...env(), production: false } } })).toEqual(["environments.staging.production"]);
    expect(paths({ environments: { Prod: env() } })).toEqual(["environments.Prod"]);
  });

  it("render a Wrangler config with the providers, URL and resources", () => {
    const instance: Instance = { environments: { main: env({ owner: "acct_1", vars: { DBA_ISSUER: "https://auth.example.com" } }) } };
    const base = { compatibility_date: "2025-11-01", vars: { ENVIRONMENT: "local", PUBLIC_URL: "http://localhost:8787", KEEP: "1" }, assets: { directory: "./public", binding: "ASSETS" }, ratelimits: [{ name: "RATE" }] };
    const config = renderWrangler(instance, "main", base, { main: "../src/index.ts", migrations: "../migrations", assets: "../public" });
    expect(config).toMatchObject({
      name: "todospace",
      workers_dev: false,
      routes: [{ pattern: "tasks.example.com", custom_domain: true }],
      assets: { directory: "../public", binding: "ASSETS" },
      ratelimits: [{ name: "RATE" }],
      d1_databases: [{ binding: "DB", database_name: "todospace", database_id: "00000000-0000-0000-0000-000000000000", migrations_dir: "../migrations" }],
      vars: {
        KEEP: "1",
        DBA_ISSUER: "https://auth.example.com",
        ENVIRONMENT: "production",
        PUBLIC_URL: "https://tasks.example.com",
        OWNER_DBA_ACCOUNT: "acct_1",
        NAMESPACE: "todospace",
        LEDGER_PROVIDER: "tally",
        MESSAGING_PROVIDER: "subetha",
        CONTENT_PROVIDER: "hashbin",
      },
    });
    expect(Object.keys(config.vars as object)).toEqual(expect.arrayContaining([...RENDERED_VARS]));
    const own: Instance = { environments: { main: env({ namespace: "mytasks" }) } };
    expect(renderWrangler(own, "main", base, { main: "", migrations: "", assets: "" })).toMatchObject({ vars: { NAMESPACE: "mytasks" } });
    for (const namespace of ["", "My", "a:b", "x".repeat(33)]) expect(paths({ environments: { main: env({ namespace }) } }), namespace).toEqual(["environments.main.namespace"]);
    expect(() => renderWrangler(instance, "nope", base, { main: "", migrations: "", assets: "" })).toThrow("no environment nope");
  });
});

describe("environments", () => {
  it("deploy only as production, and allow local development only where nothing is deployed", () => {
    expect(ENVIRONMENTS.filter((name) => environmentDefinition(name).deployed)).toEqual([DEPLOYED_ENVIRONMENT]);
    for (const name of ENVIRONMENTS) {
      const d = environmentDefinition(name);
      expect(d.localDev && d.deployed).toBe(false);
    }
    expect(environmentDefinition("typo")).toMatchObject({ localDev: false, limits: true });
  });
});
