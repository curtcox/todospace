// What an instance publishes about signing in with devicebasedauth.org (PLAN §7): the setup file
// its owner registers the site with, and the metadata an MCP client finds the authorization server by.
import { SERVICE_NAME, SERVICE_SUMMARY, DISCOVERY_PATHS, SIGN_IN_PATHS } from "./about.ts";
import { isHttps } from "./wire.ts";
import { ROLE_SCOPES, SCOPES, SCOPE_DEFINITIONS, isStepUp, qualify } from "./actions.ts";

/** The issuer of the credentials an instance accepts, unless its DBA_ISSUER says otherwise. */
export const DBA_ISSUER = "https://devicebasedauth.org";

/** The name credentials are issued for: the instance's host, as DBA knows the site. */
export const audienceOf = (publicUrl: string): string => new URL(publicUrl).host;

/** The actions a site's credentials may be granted, as DBA lists them (its action catalog). */
export const actionCatalog = (namespace: string) => SCOPE_DEFINITIONS.map((d) => ({ action: qualify(d.name, namespace), description: `${d.summary}.`, ...(isStepUp(d.name) ? { gates: APPROVED_BY_SOMEONE } : {}) }));

/** The headers for one request, as `dba headers` prints them: a name, a colon and a value on each line. */
export const signedHeaders = (printed: string): Record<string, string> =>
  Object.fromEntries(printed.split("\n").flatMap((line) => {
    const colon = line.indexOf(": ");
    return colon > 0 ? [[line.slice(0, colon).toLowerCase(), line.slice(colon + 2).trim()]] : [];
  }));

const at = (publicUrl: string, path: string): string => new URL(path, publicUrl).href;

/** DBA's gate policy for an action that needs step-up: a grant must name who approves each use, and no answer is no approval. */
const APPROVED_BY_SOMEONE = { require: true, fail_open: false } as const;

/**
 * The setup file (`dba-audience/1` in DBA's specification). `accounts` may register the site
 * with DBA. DBA calls back only over HTTPS, so an instance on plain HTTP leaves those parts out.
 */
export function audienceFile(publicUrl: string, accounts: readonly string[], namespace: string): Record<string, unknown> {
  return {
    format: "dba-audience/1",
    hostname: audienceOf(publicUrl),
    accounts,
    link_url: at(publicUrl, "/"),
    audience: {
      namespace,
      description: `${SERVICE_NAME}: ${SERVICE_SUMMARY}`,
      catalog: actionCatalog(namespace),
      redirect_uris: [at(publicUrl, SIGN_IN_PATHS.callback)],
      ...(isHttps(publicUrl)
        ? {
            revocation_webhook: at(publicUrl, SIGN_IN_PATHS.events),
            // A client that asks for nothing in particular may do what a worker does.
            connector: { mcp_url: at(publicUrl, DISCOVERY_PATHS.mcp), default_actions: ROLE_SCOPES.worker.map((scope) => qualify(scope, namespace)) },
          }
        : {}),
    },
  };
}

/** OAuth protected resource metadata (RFC 9728) for the MCP server. */
export const mcpResource = (publicUrl: string, issuer: string, namespace: string): Record<string, unknown> => ({
  resource: at(publicUrl, DISCOVERY_PATHS.mcp),
  resource_name: SERVICE_NAME,
  authorization_servers: [issuer],
  scopes_supported: SCOPES.map((scope) => qualify(scope, namespace)),
});

/** What a 401 says about signing in: a bearer token from the server the metadata names (first, where MCP clients look), or a DBA credential. */
export const authChallenge = (publicUrl: string): string => `Bearer resource_metadata="${at(publicUrl, DISCOVERY_PATHS.mcpResource)}", DBA`;
