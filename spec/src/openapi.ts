import { AUTH_SUMMARY, DISCOVERY_PATHS, SERVICE_NAME, SERVICE_SUMMARY } from "./about.ts";
import { ERROR_BODY_SCHEMA, ERROR_CODES, ERRORS } from "./errors.ts";
import { qualify } from "./actions.ts";
import type { Operation } from "./operation.ts";
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_SCHEMA, JSON_MEDIA_TYPE, RESERVED_PARAMS, type ReservedParam, acceptsDryRun, acceptsIdempotencyKey, isBodyless, pathParams } from "./wire.ts";

/** Error answers by status class, each naming its codes from errors.json. */
const ERROR_RESPONSES = Object.fromEntries(
  (["4XX", "5XX"] as const).map((range) => {
    const codes = ERROR_CODES.filter((c) => `${Math.floor(ERRORS[c].status / 100)}XX` === range);
    return [range, { description: `error.code is one of ${codes.join(", ")}`, content: { [JSON_MEDIA_TYPE]: { schema: { $ref: "#/components/schemas/Error" } } } }];
  }),
);

/**
 * An operation's reply links (operation.ts) as OpenAPI links: each field from the reply, by JSON
 * pointer; shared path parameters from the request. Fields the target reads from its path or
 * query are parameters, the rest its body.
 */
function linksOf(o: Operation, ops: readonly Operation[]): Record<string, unknown> {
  const links: Record<string, unknown> = {};
  for (const [target, fields] of Object.entries(o.links ?? {})) {
    const to = ops.find((x) => x.name === target);
    if (!to) continue;
    const toParams = pathParams(to.path);
    const parameters: Record<string, string> = {};
    for (const p of toParams) if (pathParams(o.path).includes(p)) parameters[p] = `$request.path.${p}`;
    const body: Record<string, string> = {};
    for (const [field, pointer] of Object.entries(fields)) {
      const expr = `$response.body#${pointer}`;
      if (toParams.includes(field) || isBodyless(to)) parameters[field] = expr;
      else body[field] = expr;
    }
    links[target] = { operationId: target, ...(Object.keys(parameters).length ? { parameters } : {}), ...(Object.keys(body).length ? { requestBody: body } : {}) };
  }
  return links;
}

/** The OpenAPI 3.1 document for a list of operations. */
export function openApi(ops: readonly Operation[], opts: { serverUrl: string; version: string; namespace: string }): Record<string, unknown> {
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
    const bodyRequired = required.filter((r) => !params.includes(r));
    const body = !bodyless && Object.keys(bodyProps).length
      ? { requestBody: { required: bodyRequired.length > 0, content: { [JSON_MEDIA_TYPE]: { schema: { ...o.input, properties: bodyProps, required: bodyRequired } } } } }
      : {};
    (paths[o.path] ??= {})[o.method.toLowerCase()] = {
      operationId: o.name,
      summary: o.summary,
      tags: o.tags,
      ...(parameters.length ? { parameters } : {}),
      ...body,
      ...(o.scope ? { "x-todospace-scope": qualify(o.scope, opts.namespace) } : {}),
      ...(o.readOnly ? { "x-todospace-read-only": true } : {}),
      ...(o.destructive ? { "x-todospace-destructive": true } : {}),
      responses: {
        200: {
          description: "OK",
          content: { [JSON_MEDIA_TYPE]: { schema: o.reply } },
          ...(o.links ? { links: linksOf(o, ops) } : {}),
        },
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
