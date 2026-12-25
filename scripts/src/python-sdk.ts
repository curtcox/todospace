// The part of the Python SDK that says what there is to call (PLAN §8.5), written from the operation
// list: a type for each input and reply, a method for each operation, and the limits its loop keeps to.
// Run by itself (`pnpm run sdk`) it writes the file; as a check it reports one that is out of date.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { APPROVAL_RETRY_S, ASK_LIMITS, ASK_STATUS, ATTEMPT, BEATS_PER_LEASE, ERRORS, LEASE_GRANT, LONGEST, NEW_TASK, NO_ANSWER, OPERATIONS, RETRY_DELAYS_MS, SUBETHA_ORIGIN, TASK_DETAIL, TASK_VIEW, VALUE_CURVE, WAKE_UP, acceptsDryRun, acceptsIdempotencyKey, isBodyless, unlessNull, type InputOf, type JsonSchema, type Operation } from "@todospace/spec";
import type { Repo } from "./repo.ts";

const PATH = "sdk/python/src/todospace/_operations.py";

/** What Python reads as its own, so no field of a class can be called. */
const KEYWORDS = ["and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield"];

const pascal = (name: string): string => name.replace(/(?:^|_)([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
const literal = (v: unknown): string => (typeof v === "boolean" ? (v ? "True" : "False") : JSON.stringify(v));
/** A description as a comment on its own line. */
const comment = ({ description }: JsonSchema, indent: string): string[] => (description === undefined ? [] : [`${indent}# ${description.replace(/\s+/g, " ")}`]);

/** A schema without the words about it: two alike but for those are one type. */
const shape = (schema: JsonSchema): string => JSON.stringify(schema, (key, value: unknown) => (key === "description" && typeof value === "string" ? undefined : value));

/** The types written so far, by the shape each is of. */
class Types {
  readonly lines: string[] = [];
  readonly #names = new Map<string, string>();
  readonly #used = new Set<string>();

  /** Name a schema, whatever operation has it first. */
  known(name: string, schema: JsonSchema): void {
    this.of(schema, name);
  }

  /** The Python type of a schema's values, writing those it takes. name: what to call it, if it is to have one. */
  of(schema: JsonSchema, name: string): string {
    const given = unlessNull(schema);
    if (given !== null) return `${this.of(given, name)} | None`;
    if (schema.const !== undefined) return `Literal[${literal(schema.const)}]`;
    if (schema.enum !== undefined) return `Literal[${schema.enum.map(literal).join(", ")}]`;
    switch (schema.type) {
      case "string":
        return "str";
      case "integer":
        return "int";
      case "number":
        return "float";
      case "boolean":
        return "bool";
      case "null":
        return "None";
      case "array":
        return `list[${schema.items === undefined ? "Any" : this.of(schema.items, `${name}Item`)}]`;
      case "object":
        if (schema.properties === undefined) return `dict[str, ${typeof schema.additionalProperties === "object" ? this.of(schema.additionalProperties, `${name}Value`) : "Any"}]`;
        return this.#named(schema, name);
      case undefined:
        return "Any";
    }
  }

  #named(schema: JsonSchema, name: string): string {
    const key = shape(schema);
    const known = this.#names.get(key);
    if (known !== undefined) return known;
    this.#claim(name);
    this.#names.set(key, name);
    if (schema.oneOf === undefined) this.#dict(name, schema.properties ?? {}, new Set(schema.required), schema);
    else this.union(name, schema, []);
    return name;
  }

  #claim(name: string): void {
    if (this.#used.has(name)) throw new Error(`two types would be called ${name}`);
    this.#used.add(name);
  }

  /** A tagged object: one type for each tag, with the fields it may have, and any of them by the name. Without some fields, if named. */
  union(name: string, schema: JsonSchema, without: readonly string[]): void {
    const { tag, variants } = tagged(schema);
    const names = variants.map(({ value, properties, required }) => {
      const each = `${name}${pascal(value)}`;
      this.#claim(each);
      const mine = Object.fromEntries(Object.entries(properties).filter(([field]) => !without.includes(field)));
      this.#dict(each, { ...mine, [tag]: { const: value } }, required, {});
      return each;
    });
    this.lines.push(`${name}: TypeAlias = ${names.join(" | ")}`, "", "");
  }

  /** An operation's input as keyword arguments, which can't depend on one another: what only some tags take is optional. */
  arguments(name: string, schema: JsonSchema): string {
    this.#claim(name);
    this.#dict(name, schema.properties ?? {}, new Set(schema.required), {});
    return name;
  }

  #dict(name: string, properties: Record<string, JsonSchema>, required: ReadonlySet<string>, about: JsonSchema): void {
    const fields = Object.entries(properties).map(([field, schema]) => {
      const type = this.of(schema, `${name}${pascal(field)}`);
      return { field, schema, type: required.has(field) ? type : `NotRequired[${type}]` };
    });
    this.lines.push(...comment(about, ""));
    if (fields.some(({ field }) => KEYWORDS.includes(field))) {
      this.lines.push(`${name} = TypedDict(`, `    "${name}",`, "    {", ...fields.flatMap(({ field, schema, type }) => [...comment(schema, "        "), `        "${field}": ${JSON.stringify(type)},`.replaceAll('\\"', "'")]), "    },", ")", "", "");
      return;
    }
    this.lines.push(`class ${name}(TypedDict):`, ...(fields.length === 0 ? ["    pass"] : fields.flatMap(({ field, schema, type }) => [...comment(schema, "    "), `    ${field}: ${type}`])), "", "");
  }
}

/** What s.tagged made: for each value of the tag, the fields it may have, and those it must. */
function tagged(schema: JsonSchema): { tag: string; variants: { value: string; properties: Record<string, JsonSchema>; required: ReadonlySet<string> }[] } {
  const variants = schema.oneOf ?? [];
  const tag = Object.entries(variants[0]?.properties ?? {}).find(([, p]) => p.const !== undefined)?.[0];
  if (tag === undefined) throw new Error("a union with no tag");
  return {
    tag,
    variants: variants.map((v) => ({
      value: String(v.properties?.[tag]?.const),
      properties: Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([field]) => v.properties?.[field]?.not === undefined)),
      required: new Set([...(schema.required ?? []), ...(v.required ?? [])]),
    })),
  };
}

const operationsOf = (): readonly Operation[] => OPERATIONS;

function method(op: Operation, types: Types): string[] {
  const input = types.arguments(`${pascal(op.name)}Input`, op.input);
  const reply = types.of(op.reply, `${pascal(op.name)}Reply`);
  const extra = [...(acceptsDryRun(op) ? [["dry_run", "bool", "False"]] : []), ...(acceptsIdempotencyKey(op) ? [["idempotency_key", "str | None", "None"]] : [])];
  return [
    `    def ${op.name}(self, ${extra.length > 0 ? `*, ${extra.map(([name, type, value]) => `${String(name)}: ${String(type)} = ${String(value)}`).join(", ")}, ` : ""}**input: Unpack[${input}]) -> ${reply}:`,
    `        """${op.summary.replace(/\s+/g, " ").replaceAll("\\", "\\\\")}"""`,
    `        return cast("${reply}", self.send("${op.name}", dict(input)${extra.map(([name]) => `, ${String(name)}=${String(name)}`).join("")}))`,
    "",
  ];
}

/** The file's text. */
export function operationsPy(): string {
  const types = new Types();
  for (const [name, schema] of Object.entries({ ValueCurve: VALUE_CURVE, AskStatus: ASK_STATUS, LeaseGrant: LEASE_GRANT, TaskView: TASK_VIEW, TaskDetail: TASK_DETAIL, Attempt: ATTEMPT, NewTask: NEW_TASK, WakeUp: WAKE_UP })) types.known(name, schema);
  const methods = operationsOf().flatMap((op) => method(op, types));
  const report = operationsOf().find((op) => op.name === "report_done");
  if (report === undefined) throw new Error("no report_done");
  types.union("Outcome", report.input, ["organization", "lease", "fence"] satisfies (keyof InputOf<"report_done">)[]);
  const wire = operationsOf().map((op) => `    "${op.name}": Operation("${op.method}", "${op.path}", bodyless=${literal(isBodyless(op))}, keyed=${literal(acceptsIdempotencyKey(op) && op.repeatable !== true)}),`);
  return `${[
    "# Generated from spec/src/operations.ts by `pnpm run sdk`: change that, not this.",
    '"""Every operation, with the types of what it takes and answers."""',
    "",
    "from __future__ import annotations",
    "",
    "from typing import Any, Literal, NamedTuple, NotRequired, TypeAlias, TypedDict, Unpack, cast",
    "",
    "",
    "class Operation(NamedTuple):",
    '    """How an operation travels: with its input in the query if bodyless, and an idempotency key if keyed."""',
    "",
    "    method: str",
    "    path: str",
    "    bodyless: bool",
    "    keyed: bool",
    "",
    "",
    "OPERATIONS: dict[str, Operation] = {",
    ...wire,
    "}",
    "",
    `RETRY_DELAYS_S = (${RETRY_DELAYS_MS.map((ms) => String(ms / 1000)).join(", ")})`,
    `NO_ANSWER = (${NO_ANSWER.join(", ")})`,
    `RATE_LIMITED = ${String(ERRORS.rate_limited.status)}`,
    `APPROVAL_RETRY_S = ${String(APPROVAL_RETRY_S)}`,
    `MAX_WAIT_S = ${String(ASK_LIMITS.max_wait_s)}`,
    `RETRY_AFTER_S = ${String(ASK_LIMITS.retry_after_s)}`,
    `SUBETHA_ORIGIN = "${SUBETHA_ORIGIN}"`,
    `BEATS_PER_LEASE = ${String(BEATS_PER_LEASE)}`,
    `LONGEST_NOTES = ${String(LONGEST.notes)}`,
    `LONGEST_REASON = ${String(LONGEST.reason)}`,
    "",
    "",
    ...types.lines,
    "class Calls:",
    '    """A method for each operation."""',
    "",
    "    def send(self, name: str, input: dict[str, Any], *, dry_run: bool = False, idempotency_key: str | None = None) -> Any:",
    "        raise NotImplementedError",
    "",
    ...methods,
  ].join("\n").trimEnd()}\n`;
}

/** The check: whether the file is as the operation list makes it. */
export function pythonSdk(repo: Repo): string[] {
  return repo.exists(PATH) && readFileSync(join(repo.root, PATH), "utf8") === operationsPy() ? [] : [`${PATH} does not follow from the operation list: run pnpm run sdk`];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(join(import.meta.dirname, "../..", PATH), operationsPy());
