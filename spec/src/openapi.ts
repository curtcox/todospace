import { AUTH_SUMMARY, DISCOVERY_PATHS, SERVICE_NAME, SERVICE_SUMMARY } from "./about.ts";
import { ERROR_BODY_SCHEMA, ERROR_CODES, ERRORS } from "./errors.ts";
import { qualify } from "./actions.ts";
import type { Operation } from "./operations.ts";
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_SCHEMA, JSON_MEDIA_TYPE, RESERVED_PARAMS, type ReservedParam, acceptsDryRun, acceptsIdempotencyKey, isBodyless, pathParams } from "./wire.ts";

/** The OpenAPI 3.1 document for a list of operations. */
/** Error answers by status class, each naming its codes from errors.json. */
const ERROR_RESPONSES = Object.fromEntries(
  (["4XX", "5XX"] as const).map((range) => {
    const codes = ERROR_CODES.filter((c) => `${Math.floor(ERRORS[c].status / 100)}XX` === range);
    return [range, { description: `error.code is one of ${codes.join(", ")}`, content: { [JSON_MEDIA_TYPE]: { schema: { $ref: "#/components/schemas/Error" } } } }];
  }),
);

export function openApi(ops: readonly Operation[], opts: { serverUrl: string; version: string }): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const o of ops) {
    const params = pathParams(o.path);
    const props = o.input.properties ?? {};
    const required = o.input.required ?? [];
    const bodyless = isBodyless(o);
    const parameters = [
      ...params.map((n) => ({ name: n, in: "path", required: true, schema: props[n] })),
      ...(bodyless ? Object.entries(props).filter(([k]) => !params.includes(k)).map(([k, v]) => ({ name: k, in: "query", required: required.includes(k), schema: v })) : []),
      ...(acceptsDryRun(o) ? [{ name: "dry_run" satisfies ReservedParam, in: "query", required: false, schema: RESERVED_PARAMS.dry_run }] : []),
      ...(acceptsIdempotencyKey(o) ? [{ name: IDEMPOTENCY_HEADER, in: "header", required: false, schema: IDEMPOTENCY_KEY_SCHEMA }] : []),
    ];
    const bodyProps = Object.fromEntries(Object.entries(props).filter(([k]) => !params.includes(k)));
    const body = !bodyless && Object.keys(bodyProps).length
      ? { requestBody: { required: true, content: { [JSON_MEDIA_TYPE]: { schema: { ...o.input, properties: bodyProps, required: required.filter((r) => !params.includes(r)) } } } } }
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
        ...ERROR_RESPONSES,
      },
      security: o.public ? [{}, { dba: [] }] : [{ dba: [] }],
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: SERVICE_NAME,
      version: opts.version,
      description: `${SERVICE_SUMMARY} Every operation is also an MCP tool at ${DISCOVERY_PATHS.mcp}.`,
      license: { name: "MIT", identifier: "MIT" },
    },
    servers: [{ url: opts.serverUrl }],
    paths,
    components: {
      securitySchemes: {
        dba: { type: "http", scheme: "DBA", description: AUTH_SUMMARY },
      },
      schemas: {
        Error: ERROR_BODY_SCHEMA,
      },
    },
  };
}
