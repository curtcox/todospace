// llms.txt for an instance, generated from its operation list like the OpenAPI document.
import { AUTH_SUMMARY, DISCOVERY_PATHS, DOCS_PATHS, SERVICE_SUMMARY, UNTRUSTED_TEXT_WARNING } from "./about.ts";
import { qualify } from "./actions.ts";
import type { Operation } from "./operation.ts";
import { IDEMPOTENCY_HEADER } from "./wire.ts";

export function llmsTxt(ops: readonly Operation[], publicUrl: string, namespace: string): string {
  const base = publicUrl.replace(/\/$/, "");
  return [
    "# todospace",
    "",
    `> ${SERVICE_SUMMARY} Every operation is a REST endpoint and an MCP tool.`,
    "",
    `- OpenAPI: ${base}${DISCOVERY_PATHS.openapi}`,
    `- MCP (Streamable HTTP): ${base}${DISCOVERY_PATHS.mcp}`,
    `- Documentation for people (it needs JavaScript): ${base}${DOCS_PATHS.home}`,
    `- Auth: ${AUTH_SUMMARY}`,
    `- ${UNTRUSTED_TEXT_WARNING}`,
    `- Writes accept an ${IDEMPOTENCY_HEADER} header; retry with the same key and the same request.`,
    "",
    "## Operations",
    "",
    ...ops.map((o) => `- ${o.name}: ${o.method} ${o.path}. ${o.summary}${o.scope ? ` (${qualify(o.scope, namespace)})` : ""}`),
    "",
  ].join("\n");
}
