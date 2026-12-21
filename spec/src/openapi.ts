import { ERRORS } from "./errors.ts";
import { qualify } from "./actions.ts";
import { isBodyless, pathParams, type Operation } from "./operations.ts";

/** The OpenAPI 3.1 document for a list of operations. */
export function openApi(ops: readonly Operation[], opts: { serverUrl: string; version: string }): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const o of ops) {
    const params = pathParams(o);
    const props = o.input.properties ?? {};
    const required = o.input.required ?? [];
    const bodyless = isBodyless(o);
    const parameters = [
      ...params.map((n) => ({ name: n, in: "path", required: true, schema: props[n] })),
      ...(bodyless ? Object.entries(props).filter(([k]) => !params.includes(k)).map(([k, v]) => ({ name: k, in: "query", required: required.includes(k), schema: v })) : []),
      ...(o.dryRun ? [{ name: "dry_run", in: "query", required: false, schema: { type: "boolean" } }] : []),
      ...(!o.readOnly ? [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", minLength: 1, maxLength: 200 } }] : []),
    ];
    const bodyProps = Object.fromEntries(Object.entries(props).filter(([k]) => !params.includes(k)));
    const body = !bodyless && Object.keys(bodyProps).length
      ? { requestBody: { required: true, content: { "application/json": { schema: { ...o.input, properties: bodyProps, required: required.filter((r) => !params.includes(r)) } } } } }
      : {};
    (paths[o.path] ??= {})[o.method.toLowerCase()] = {
      operationId: o.name,
      summary: o.summary,
      tags: o.tags,
      ...(parameters.length ? { parameters } : {}),
      ...body,
      ...(o.scope ? { "x-todospace-scope": qualify(o.scope) } : {}),
      ...(o.readOnly ? { "x-todospace-read-only": true } : {}),
      ...(o.destructive ? { "x-todospace-destructive": true } : {}),
      responses: {
        200: { description: "OK" },
        default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      },
      security: o.public ? [{}, { dba: [] }] : [{ dba: [] }],
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "todospace",
      version: opts.version,
      description: "Hosted task service: workers ask for and report work, managers watch, and each organization's system orders and monitors it. Every operation is also an MCP tool at /mcp.",
      license: { name: "MIT" },
    },
    servers: [{ url: opts.serverUrl }],
    paths,
    components: {
      securitySchemes: {
        dba: { type: "http", scheme: "DBA", description: "devicebasedauth.org device credential with a DPoP proof header, or a Bearer access or connector token" },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: { code: { type: "string", enum: Object.keys(ERRORS) }, message: { type: "string" }, reason: { type: "string" } },
            },
          },
        },
      },
    },
  };
}
