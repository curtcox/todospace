// An operation's schemas in words, for the API reference. Pure, so it is tested without a browser (ui/test/docs.test.ts).
import { fillPath, isBodyless, pathParams, s, toQuery, unlessNull, type HttpMethod, type JsonSchema, type Operation } from "@todospace/spec";

export interface Field {
  /** With what it is in: tasks[].title. */
  name: string;
  type: string;
  required: boolean;
  about: string;
}

/** The limits a schema sets on a value, in words. */
function limitsText({ minimum, maximum, maxLength, maxItems }: JsonSchema): string {
  const range = minimum !== undefined && maximum !== undefined ? `${String(minimum)} to ${String(maximum)}` : minimum !== undefined ? `at least ${String(minimum)}` : maximum !== undefined ? `at most ${String(maximum)}` : "";
  const most = maxLength !== undefined ? `up to ${String(maxLength)} characters` : maxItems !== undefined ? `up to ${String(maxItems)}` : "";
  return [range, most].filter((t) => t !== "").map((t) => `, ${t}`).join("");
}

/** The format of a time. */
const TIME = s.time().format;

/** What kind of value a schema accepts, for a person. */
export function typeText(schema: JsonSchema): string {
  const given = unlessNull(schema);
  if (given !== null) return `${typeText(given)}, or null`;
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum !== undefined) return schema.enum.map(String).join(" | ");
  switch (schema.type) {
    case "string":
      return schema.format === TIME ? "time (RFC 3339)" : `text${limitsText(schema)}`;
    case "integer":
      return `whole number${limitsText(schema)}`;
    case "number":
      return `number${limitsText(schema)}`;
    case "boolean":
      return "true or false";
    case "null":
      return "null";
    case "array":
      return `list${limitsText(schema)}${schema.items === undefined || schema.items.type === "object" ? "" : `, each: ${typeText(schema.items)}`}`;
    case "object":
      return typeof schema.additionalProperties === "object" ? "object, by name" : "object";
    case undefined:
      return schema.oneOf === undefined ? "any JSON" : schema.oneOf.map(typeText).join(", or ");
  }
}

/** The object whose fields a value has: itself, each in a list, or each under a name; and how a field's name says so. */
function inside(schema: JsonSchema): { of: JsonSchema; path: string } | null {
  const given = unlessNull(schema) ?? schema;
  if (given.type === "array") return given.items === undefined ? null : wrapped(given.items, "[]");
  if (given.type !== "object") return null;
  if (given.properties !== undefined) return { of: given, path: "" };
  return typeof given.additionalProperties === "object" ? wrapped(given.additionalProperties, ".*") : null;
}
function wrapped(schema: JsonSchema, path: string): { of: JsonSchema; path: string } | null {
  const within = inside(schema);
  return within && { of: within.of, path: `${path}${within.path}` };
}

/** Every field of an object, and the fields of those, each after what it is in. */
export function fieldsOf(schema: JsonSchema, under = ""): Field[] {
  return Object.entries(schema.properties ?? {}).flatMap(([k, v]) => {
    const name = `${under}${k}`;
    const within = inside(v);
    const about = v.description ?? unlessNull(v)?.description ?? "";
    return [{ name, type: typeText(v), required: schema.required?.includes(k) === true, about }, ...(within ? fieldsOf(within.of, `${name}${within.path}.`) : [])];
  });
}

/** Where a request carries one of an operation's fields. */
export function placeOf(op: Pick<Operation, "method" | "path">, field: string): "path" | "query" | "body" {
  const top = field.split(/[.[]/, 1)[0] ?? field;
  return pathParams(op.path).includes(top) ? "path" : isBodyless(op) ? "query" : "body";
}

/** Text as one word of a shell's. */
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** Who a command calls as: local mode's name, or the device the dba CLI signs for. */
export interface Calling {
  origin: string;
  local: boolean;
}

/** The start of a command that calls an address with curl, saying who calls. */
const curl = ({ local }: Calling, url: string): string => `${local ? "curl" : "dba curl"} -sS ${quoted(url)}${local ? ` \\\n  -H 'Authorization: LocalDev ana'` : ""}`;

/** The curl command for one call of an operation. */
export function curlOf(op: Pick<Operation, "method" | "path">, input: Record<string, unknown>, calling: Calling): string {
  const { path, rest } = fillPath(op.path, input);
  const url = new URL(path, calling.origin);
  if (isBodyless(op)) toQuery(rest, url.searchParams);
  const body = isBodyless(op) || Object.keys(rest).length === 0 ? "" : jsonBody(rest);
  // curl sends POST when it is given a body, and GET when it is not.
  const method = op.method === (body === "" ? ("GET" satisfies HttpMethod) : ("POST" satisfies HttpMethod)) ? "" : ` -X ${op.method}`;
  return `${curl(calling, url.href)}${method}${body}`;
}

/** What gives curl a JSON body. */
const jsonBody = (body: unknown): string => ` \\\n  -H 'Content-Type: application/json' \\\n  -d ${quoted(JSON.stringify(body, null, 2))}`;

/** The curl command that sends the MCP server a message. */
export const curlMcp = (path: string, message: unknown, calling: Calling): string => `${curl(calling, `${calling.origin}${path}`)}${jsonBody(message)}`;
