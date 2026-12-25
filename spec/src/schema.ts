// A small JSON Schema subset: enough to describe every operation's input and reply once, publish
// them as OpenAPI and MCP tool schemas, and validate requests and replies the same way on every
// surface.
// Adapted from cloudmail's spec/src/schema.ts (MIT).
import { characters } from "./limits.ts";

export type JsonSchema = {
  type?: "string" | "integer" | "number" | "boolean" | "object" | "array" | "null";
  description?: string;
  enum?: readonly (string | number)[];
  const?: unknown;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  format?: string;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  default?: unknown;
  $ref?: string;
  oneOf?: JsonSchema[];
  not?: JsonSchema;
  [k: string]: unknown;
};

declare const VALUE_TYPE: unique symbol;

/**
 * A JSON Schema that also carries, for TypeScript only, the type of the values it accepts. The
 * builders below set it, so an operation's input type is read from its schema and never written
 * twice (AGENTS.md: one operation list).
 */
export type Schema<T = unknown> = JsonSchema & { readonly [VALUE_TYPE]?: T };

/** The type of the values a schema accepts. */
export type Infer<S> = S extends Schema<infer T> ? T : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** The object type s.obj builds from its properties: keys ending in "?" are optional. */
export type ObjectOf<P extends Record<string, Schema>> = Simplify<
  { [K in keyof P as K extends `${string}?` ? never : K]: Infer<P[K]> } & { [K in keyof P as K extends `${infer N}?` ? N : never]?: Infer<P[K]> }
>;

type Opts = Omit<JsonSchema, "type">;

/**
 * The object type s.tagged builds: one shape per value of the tag, each with the shared fields
 * and its own.
 */
export type TaggedOf<K extends string, B extends Record<string, Schema>, V extends Record<string, Record<string, Schema>>> = {
  [T in keyof V & string]: Simplify<ObjectOf<B> & { [_ in K]: T } & ObjectOf<V[T]>>;
}[keyof V & string];

/** The JSON Schema type of a literal value. */
const typeLiteral = (v: string | number | boolean): JsonSchema["type"] => (typeof v === "string" ? "string" : typeof v === "boolean" ? "boolean" : Number.isInteger(v) ? "integer" : "number");

/** Matches nothing: a field one variant of a tagged object must leave out. */
const NOTHING: JsonSchema = { not: {} };

/** What a schema published on its own says it is written in. */
export const JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

export const s = {
  str: (o: Opts = {}): Schema<string> => ({ type: "string", ...o }),
  int: (o: Opts = {}): Schema<number> => ({ type: "integer", ...o }),
  num: (o: Opts = {}): Schema<number> => ({ type: "number", ...o }),
  bool: (o: Opts = {}): Schema<boolean> => ({ type: "boolean", ...o }),
  /** A moment as RFC 3339 text with a zone, which Date.parse reads: validation checks the pattern, and that the moment exists (isMoment). */
  time: (o: Opts = {}): Schema<string> => ({ type: "string", format: "date-time", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$", ...o }),
  arr: <T>(items: Schema<T>, o: Opts = {}): Schema<T[]> => ({ type: "array", items, ...o }),
  enum: <const V extends readonly string[]>(values: V, o: Opts = {}): Schema<V[number]> => ({ type: "string", enum: values, ...o }),
  /** An object; keys ending in "?" are optional. */
  obj: <P extends Record<string, Schema>>(props: P, o: Opts = {}): Schema<ObjectOf<P>> => {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const [k, v] of Object.entries(props)) {
      const opt = k.endsWith("?");
      const name = opt ? k.slice(0, -1) : k;
      properties[name] = v;
      if (!opt) required.push(name);
    }
    return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false, ...o };
  },
  /**
   * An object whose fields depend on one of them, its tag (a tagged union). It stays one flat
   * object, so its fields can still come from a path, query or body; oneOf says, for each tag,
   * which fields it requires and which it may not have.
   */
  tagged: <K extends string, B extends Record<string, Schema>, V extends Record<string, Record<string, Schema>>>(
    tag: K,
    base: B,
    variants: V,
    o: Opts = {},
  ): Schema<TaggedOf<K, B, V>> => {
    const tags = Object.keys(variants);
    const objOf = (props: Record<string, Schema>) => s.obj(props);
    const shared = objOf(base);
    const own = Object.fromEntries(tags.map((t) => [t, objOf(variants[t] ?? {})]));
    const allFields = [...new Set(tags.flatMap((t) => Object.keys(own[t]?.properties ?? {})))];
    return {
      type: "object",
      properties: { ...shared.properties, [tag]: { type: "string", enum: tags }, ...Object.assign({}, ...tags.map((t) => own[t]?.properties)) },
      required: [...(shared.required ?? []), tag],
      additionalProperties: false,
      oneOf: tags.map((t) => {
        const mine = own[t];
        const forbidden = allFields.filter((f) => mine?.properties?.[f] === undefined);
        return {
          type: "object",
          properties: { [tag]: { const: t }, ...Object.fromEntries(forbidden.map((f) => [f, NOTHING])) },
          required: [tag, ...(mine?.required ?? [])],
        };
      }),
      ...o,
    };
  },
  /** An object with exactly the given keys (a closed set's values), each matching one schema. */
  keyed: <const K extends readonly string[], T>(keys: K, values: Schema<T>, o: Opts = {}): Schema<{ [_ in K[number]]: T }> =>
    ({ type: "object", properties: Object.fromEntries(keys.map((k) => [k, values])), required: [...keys], additionalProperties: false, ...o }),
  /** Exactly this value. */
  lit: <const V extends string | number | boolean>(value: V, o: Opts = {}): Schema<V> => ({ type: typeLiteral(value), const: value, ...o }),
  /** A value matching the schema, or null. */
  nullable: <T>(schema: Schema<T>, o: Opts = {}): Schema<T | null> => ({ oneOf: [schema, { type: "null" }], ...o }),
  /** An object whose every value matches one schema, under any key. */
  record: <T>(values: Schema<T>, o: Opts = {}): Schema<Record<string, T>> => ({ type: "object", additionalProperties: values, ...o }),
  /** Any JSON value. */
  json: (o: Opts = {}): Schema<JsonValue> => ({ ...o }),
};

export interface SchemaProblem { path: string; message: string }

/** What is wrong with a value, and where, for a person. */
export const problemText = ({ path, message }: SchemaProblem): string => (path === "" ? message : `${path} ${message}`);
export const problemsText = (problems: readonly SchemaProblem[]): string => problems.map(problemText).join("; ");

/** A value JSON can carry: what operations return. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue | undefined };

/** A JSON object: not null, not a list. */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The schema of a nullable's value when it is not null, or null for any other schema. */
export const unlessNull = ({ oneOf: either }: JsonSchema): JsonSchema | null =>
  either?.some((v) => v.type === "null") ? (either.find((v) => v.type !== "null") ?? null) : null;

/**
 * An object schema's field by name, which may be a caller's: only the schema's own, since every
 * object also answers to names like "constructor".
 */
export const fieldOf = (schema: JsonSchema, name: string): JsonSchema | undefined =>
  schema.properties !== undefined && Object.hasOwn(schema.properties, name) ? schema.properties[name] : undefined;

/** Whether RFC 3339 text names a moment there is: not month 13, nor 30 February, which Date.parse would move to March. */
function isMoment(text: string): boolean {
  if (Number.isNaN(Date.parse(text))) return false;
  const day = text.slice(0, 10);
  return new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
}

/** A guard for a closed set of strings: whether a string is one of them. */
export const oneOf =
  <T extends string>(values: readonly T[]) =>
  (x: string): x is T =>
    values.some((v) => v === x);

/**
 * The keys of an object literal declared in this repository, typed as its keys. The one place
 * Object.keys is narrowed: such objects carry no keys beyond their declared type.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Object.keys of our own literals has exactly their keys
export const keysOf = <T extends object>(o: T): (keyof T & string)[] => Object.keys(o) as (keyof T & string)[];

/** Only the fields that have a value: optional input passed on stays absent rather than undefined. */
export function defined<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  const out: { [K in keyof T]?: Exclude<T[K], undefined> } = {};
  for (const k of keysOf(fields)) if (hasValue(fields, k)) out[k] = fields[k];
  return out;
}
const hasValue = <T extends object, K extends keyof T>(o: T, k: K): o is T & Record<K, Exclude<T[K], undefined>> => o[k] !== undefined;

/**
 * A value that arrived as text (a query or path parameter) in the type its schema declares:
 * numbers, booleans, and comma-separated lists. Anything else is returned unchanged for
 * validation to report. JSON bodies are never coerced: they carry their own types.
 */
export function coerceString(schema: JsonSchema, v: string): unknown {
  if (schema.type === "integer" || schema.type === "number") { const n = Number(v); return v.trim() !== "" && Number.isFinite(n) ? n : v; }
  if (schema.type === "boolean") return v === "true" || v === "1" ? true : v === "false" || v === "0" ? false : v;
  if (schema.type === "array" && schema.items?.type !== "object") return v === "" ? [] : v.split(",").map((x) => (schema.items ? coerceString(schema.items, x) : x));
  return v;
}

/**
 * Validate a value, optionally coercing strings into the declared types first (coerceString).
 * Returns the coerced value and every problem found; the value has the schema's type only when
 * there are no problems.
 */
export function validate<T>(schema: Schema<T>, value: unknown, opts: { coerce?: boolean } = {}, path = ""): { value: T; problems: SchemaProblem[] } {
  const problems: SchemaProblem[] = [];
  const at = path || "(input)";
  let v = value;
  if (opts.coerce && typeof v === "string") v = coerceString(schema, v);
  if (schema.const !== undefined && v !== schema.const) problems.push({ path: at, message: `must be ${JSON.stringify(schema.const)}` });
  switch (schema.type) {
    case "string":
      if (typeof v !== "string") { problems.push({ path: at, message: "must be a string" }); break; }
      // JSON Schema counts characters (code points), not UTF-16 units, and its patterns are Unicode-aware.
      const chars = characters(v);
      if (schema.minLength !== undefined && chars < schema.minLength) problems.push({ path: at, message: `must be at least ${schema.minLength} characters` });
      if (schema.maxLength !== undefined && chars > schema.maxLength) problems.push({ path: at, message: `must be at most ${schema.maxLength} characters` });
      if (schema.pattern && !new RegExp(schema.pattern, "u").test(v)) problems.push({ path: at, message: `must match ${schema.pattern}` });
      else if (schema.format === "date-time" && !isMoment(v)) problems.push({ path: at, message: "must be a real date and time" });
      if (schema.enum && !schema.enum.includes(v)) problems.push({ path: at, message: `must be one of ${schema.enum.join(", ")}` });
      break;
    case "integer":
    case "number":
      if (typeof v !== "number" || !Number.isFinite(v) || (schema.type === "integer" && !Number.isInteger(v))) { problems.push({ path: at, message: `must be ${schema.type === "integer" ? "an integer" : "a number"}` }); break; }
      if (schema.minimum !== undefined && v < schema.minimum) problems.push({ path: at, message: `must be at least ${schema.minimum}` });
      if (schema.maximum !== undefined && v > schema.maximum) problems.push({ path: at, message: `must be at most ${schema.maximum}` });
      break;
    case "boolean":
      if (typeof v !== "boolean") problems.push({ path: at, message: "must be true or false" });
      break;
    case "null":
      if (v !== null) problems.push({ path: at, message: "must be null" });
      break;
    case "array": {
      if (!Array.isArray(v)) { problems.push({ path: at, message: "must be a list" }); break; }
      if (schema.minItems !== undefined && v.length < schema.minItems) problems.push({ path: at, message: `must have at least ${schema.minItems} items` });
      if (schema.maxItems !== undefined && v.length > schema.maxItems) problems.push({ path: at, message: `must have at most ${schema.maxItems} items` });
      const items = schema.items;
      if (items) v = v.map((x, i) => { const r = validate(items, x, opts, `${path}[${i}]`); problems.push(...r.problems); return r.value; });
      break;
    }
    case "object": {
      if (!isRecord(v)) { problems.push({ path: at, message: "must be an object" }); break; }
      const out: [string, unknown][] = [];
      const obj = v;
      for (const k of schema.required ?? []) if (!Object.hasOwn(obj, k) || obj[k] === undefined) problems.push({ path: path ? `${path}.${k}` : k, message: "is required" });
      for (const [k, x] of Object.entries(obj)) {
        if (x === undefined) continue;
        const field = fieldOf(schema, k) ?? (typeof schema.additionalProperties === "object" ? schema.additionalProperties : undefined);
        if (!field) {
          if (schema.additionalProperties === false) problems.push({ path: path ? `${path}.${k}` : k, message: "is not a known field" });
          else out.push([k, x]);
          continue;
        }
        const r = validate(field, x, opts, path ? `${path}.${k}` : k);
        problems.push(...r.problems);
        out.push([k, r.value]);
      }
      // Not by assignment, which would make a field named __proto__ the object's prototype.
      v = Object.fromEntries(out);
      break;
    }
    case undefined:
      break;
  }
  if (schema.not !== undefined && validate(schema.not, v, opts, path).problems.length === 0) problems.push({ path: at, message: "is not allowed here" });
  if (schema.oneOf !== undefined) {
    const each = schema.oneOf.map((variant) => validate(variant, v, opts, path).problems);
    // Exactly one must match. Otherwise say what the one the value's tag picks needs (its const
    // fields match), or the nearest when no tag matches.
    if (each.filter((p) => p.length === 0).length !== 1) {
      const tagged = schema.oneOf.findIndex((variant) => isRecord(v) && Object.entries(variant.properties ?? {}).every(([k, p]) => p.const === undefined || v[k] === p.const));
      const nearest = each[tagged] ?? each.reduce((a, b) => (b.length < a.length ? b : a), each[0] ?? []);
      problems.push(...(nearest.length ? nearest : [{ path: at, message: "matches more than one allowed shape" }]));
    }
  }
  // The one place a value becomes its schema's type: every check above has passed when problems is empty.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- validation above is what makes this the schema's type
  return { value: v as T, problems };
}
