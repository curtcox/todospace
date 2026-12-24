import { describe, expect, it } from "vitest";
import {
  ERRORS,
  GRANTABLE_SCOPES,
  NEW_TASK,
  OPERATIONS,
  ROLE_SCOPES,
  SCOPES,
  atPointer,
  checkOperations,
  isSystemOnly,
  openApi,
  pathMatcher,
  requestFor,
  routesOf,
  s,
  validate,
  type Operation,
} from "../src/index.ts";

const sample: Operation = {
  name: "get_task",
  method: "GET",
  path: "/v1/orgs/{org}/tasks/{task}",
  summary: "A task",
  scope: "tasks:read",
  input: s.obj({ org: s.str(), task: s.str(), "fields?": s.arr(s.str()) }),
  reply: s.obj({ id: s.str(), lease: s.nullable(s.obj({ id: s.str(), fence: s.int() })) }),
  tags: ["tasks"],
  readOnly: true,
};

describe("the operation list", () => {
  it("has no mistakes", () => {
    expect(checkOperations(OPERATIONS)).toEqual([]);
  });

  it("catches mistakes", () => {
    const bad: Operation[] = [
      { ...sample, name: "Bad-Name" },
      { ...sample, name: "dup" },
      { ...sample, name: "dup", path: "/v1/other" },
      { ...sample, name: "missing_param", path: "/v1/orgs/{org}/x/{nope}" },
      { ...sample, name: "tag_in_path", path: "/v1/t/{kind}", input: s.tagged("kind", {}, { a: { x: s.str() }, b: {} }) },
      { ...sample, name: "write_by_get", readOnly: false },
      { ...sample, name: "public_with_scope", path: "/v1/p", public: true },
      { ...sample, name: "approved_read", path: "/v1/a/{org}/{task}", scope: "admin:members" },
      { ...sample, name: "unpriced", path: "/v1/organizations/{organization}/u", input: s.obj({ organization: s.str() }) },
      { ...sample, name: "bad_charge", path: "/v1/c", charge: { sku: "read_call", also: { sku: "task_report", for: "/nope" } } },
      { ...sample, name: "reserved", path: "/v1/r", input: s.obj({ dry_run: s.bool() }) },
      { ...sample, name: "list_reply", path: "/v1/l", reply: s.arr(s.str()) },
      { ...sample, name: "org_without_org", path: "/v1/o/{task}", runsIn: "organization" },
      { ...sample, name: "others_nowhere", path: "/v1/n", forOthers: "admin:tasks" },
      { ...sample, name: "bad_links", path: "/v1/b", links: { nowhere: {}, bad_links: { nope: "/id", task: "/missing" } } },
    ];
    const problems = checkOperations(bad).join("\n");
    expect(problems).toContain("Bad-Name: names are snake_case");
    expect(problems).toContain("dup: duplicate name");
    expect(problems).toContain("missing_param: path param nope");
    expect(problems).toContain("tag_in_path: kind says which other fields there are");
    expect(problems).toContain("write_by_get: GET operations are readOnly");
    expect(problems).toContain("public_with_scope: a public operation has no scope");
    expect(problems).toContain("approved_read: only reads, so it must not need an approval each time, as admin:members does");
    expect(problems).toContain("unpriced: an operation on an organization says either what it costs");
    expect(problems).toContain("bad_charge: only an operation its organization serves is charged for");
    expect(problems).toContain("bad_charge: its charge reads /nope");
    expect(problems).toContain("reserved: dry_run is reserved for every operation");
    expect(problems).toContain("list_reply: the reply is an object schema");
    expect(problems).toContain("org_without_org: an operation its organization serves names the organization in its path");
    expect(problems).toContain("others_nowhere: forOthers goes with a scope");
    expect(problems).toContain("bad_links: links to unknown operation nowhere");
    expect(problems).toContain("bad_links: links to bad_links.nope, which is not in its input");
    expect(problems).toContain("bad_links: link to bad_links.task reads /missing, which its reply does not have");
  });

  it("finds a reply's fields by JSON pointer, through lists and nullable objects", () => {
    expect(atPointer(sample.reply, "/lease/fence")).toEqual({ type: "integer" });
    expect(atPointer(s.obj({ xs: s.arr(s.obj({ a: s.str() })) }), "/xs/0/a")).toEqual({ type: "string" });
    expect(atPointer(sample.reply, "/lease/nope")).toBeNull();
    expect(atPointer(sample.reply, "lease")).toBeNull();
  });
});

describe("paths and requests", () => {
  it("matches path params", () => {
    expect(pathMatcher(sample.path)("/v1/orgs/o1/tasks/t%2F2")).toEqual({ org: "o1", task: "t/2" });
    expect(pathMatcher(sample.path)("/v1/orgs/o1/tasks")).toBeNull();
  });

  it("builds requests: params in the path, the rest in the query for GET", () => {
    const r = requestFor(sample, { org: "o1", task: "t 2", fields: ["a", "b"] }, "https://todospace.test", { dryRun: true });
    expect(r).toEqual({ method: "GET", url: "https://todospace.test/v1/orgs/o1/tasks/t%202?fields=a%2Cb&dry_run=true" });
  });

  it("puts the rest in a JSON body otherwise", () => {
    const post: Operation = { ...sample, method: "POST", readOnly: false };
    const r = requestFor(post, { org: "o1", task: "t2", note: "hi" }, "https://todospace.test/base/");
    expect(r).toEqual({ method: "POST", url: "https://todospace.test/base/v1/orgs/o1/tasks/t2", body: '{"note":"hi"}' });
  });

  it("lists each path's methods once, HEAD wherever GET is, whatever its params are called", () => {
    const ops = [
      { method: "PATCH", path: "/v1/things/{thing}" },
      { method: "GET", path: "/v1/things/{id}" },
      { method: "POST", path: "/v1/things" },
    ] as const;
    expect(routesOf(ops)).toEqual([
      { path: "/v1/things/{thing}", allow: ["GET", "HEAD", "PATCH"] },
      { path: "/v1/things", allow: ["POST"] },
    ]);
  });
});

describe("validation", () => {
  it("coerces query strings and reports every problem", () => {
    const schema = s.obj({ n: s.int({ minimum: 1 }), flag: s.bool(), tags: s.arr(s.str()), "opt?": s.str() });
    expect(validate(schema, { n: "3", flag: "true", tags: "a,b" }, { coerce: true })).toEqual({ value: { n: 3, flag: true, tags: ["a", "b"] }, problems: [] });
    const bad = validate(schema, { n: 0, flag: "yes", extra: 1 });
    expect(bad.problems.map((p) => p.path).sort()).toEqual(["extra", "flag", "n", "tags"]);
  });
});

describe("a new task", () => {
  const refused = (task: object) => validate(NEW_TASK, { title: "T", ...task }).problems.map((p) => p.path);
  it("needs a title people can read, and capabilities a signature can hold", () => {
    expect(refused({ needs: ["ts", "C++", "sign off"] })).toEqual([]);
    expect(refused({ title: "Größe – 日本語 🎉" })).toEqual([]);
    // Nor what a terminal would obey, or an environment variable can't hold.
    for (const title of ["  ", "a\0b", "\0", "\u001b[2J", "a\nb", "a\u009bb"]) expect(refused({ title }), JSON.stringify(title)).toEqual(["title"]);
    // Blank would need nothing, and a comma would make two needs of one.
    for (const bad of ["", " ", "a,b", " ts", "ts "]) expect(refused({ needs: [bad] }), JSON.stringify(bad)).toContain("needs[0]");
  });
  it("needs a value curve to give the times its kind goes by, and no others", () => {
    const at = "2027-01-05T00:00:00Z";
    for (const curve of [{ kind: "standard" }, { kind: "expedite" }, { kind: "decay" }, { kind: "decay", start_by: at }, { kind: "deadline", due: at }, { kind: "window", from: at, until: at }]) expect(refused({ value_curve: curve }), JSON.stringify(curve)).toEqual([]);
    expect(refused({ value_curve: { kind: "deadline" } })).toEqual(["value_curve.due"]);
    expect(refused({ value_curve: { kind: "deadline", due: at, until: at } })).toEqual(["value_curve.until"]);
    expect(refused({ value_curve: { kind: "window", from: at } })).toEqual(["value_curve.until"]);
    expect(refused({ value_curve: { kind: "standard", due: at } })).toEqual(["value_curve.due"]);
  });
});

describe("closed sets", () => {
  it("roles hold only known scopes, and never the system's own", () => {
    expect(SCOPES.filter(isSystemOnly)).toEqual(["system:run"]);
    for (const scopes of Object.values(ROLE_SCOPES)) {
      for (const sc of scopes) expect(SCOPES).toContain(sc);
      expect(scopes.filter(isSystemOnly)).toEqual([]);
    }
    expect(ROLE_SCOPES.owner).toEqual(GRANTABLE_SCOPES);
  });

  it("error statuses are HTTP errors", () => {
    for (const { status } of Object.values(ERRORS)) expect(status).toBeGreaterThanOrEqual(400);
  });
});

describe("OpenAPI", () => {
  it("describes every operation once", () => {
    const doc = openApi([sample, { ...sample, name: "add_note", method: "POST", readOnly: false, path: "/v1/orgs/{org}/tasks/{task}/notes" }], { serverUrl: "https://todospace.test", version: "0.0.0" }) as {
      paths: Record<string, Record<string, { operationId: string; parameters?: { name: string; in: string }[]; requestBody?: unknown }>>;
    };
    const get = doc.paths["/v1/orgs/{org}/tasks/{task}"]!.get!;
    expect(get.operationId).toBe("get_task");
    expect(get.parameters!.map((p) => `${p.in}:${p.name}`)).toEqual(["path:org", "path:task", "query:fields", "query:dry_run"]);
    const post = doc.paths["/v1/orgs/{org}/tasks/{task}/notes"]!.post!;
    expect(post.parameters!.map((p) => p.name)).toContain("Idempotency-Key");
  });

  it("publishes each reply's schema, and its links: shared path parameters from the request, fields from the reply", () => {
    const lease = { ...sample, name: "take", method: "POST" as const, readOnly: false, path: "/v1/orgs/{org}/take", links: { touch: { task: "/id", fence: "/lease/fence" } } };
    const touch = { ...sample, name: "touch", method: "POST" as const, readOnly: false, path: "/v1/orgs/{org}/tasks/{task}/touch", input: s.obj({ org: s.str(), task: s.str(), fence: s.int() }) };
    const doc = openApi([lease, touch], { serverUrl: "https://todospace.test", version: "0.0.0" }) as { paths: Record<string, Record<string, { responses: Record<string, { content?: unknown; links?: unknown }> }>> };
    const ok = doc.paths["/v1/orgs/{org}/take"]!.post!.responses["200"]!;
    expect(ok.content).toEqual({ "application/json": { schema: sample.reply } });
    expect(ok.links).toEqual({
      touch: { operationId: "touch", parameters: { org: "$request.path.org", task: "$response.body#/id" }, requestBody: { fence: "$response.body#/lease/fence" } },
    });
    expect(doc.paths["/v1/orgs/{org}/tasks/{task}/touch"]!.post!.responses["200"]!.links).toBeUndefined();
  });

  it("requires a body only where one of its fields is required, as the server does", () => {
    const required = (input: Operation["input"]) => {
      const doc = openApi([{ ...sample, method: "POST", readOnly: false, input }], { serverUrl: "https://todospace.test", version: "0.0.0" }) as { paths: Record<string, { post: { requestBody?: { required: boolean } } }> };
      return doc.paths[sample.path]!.post.requestBody?.required;
    };
    const path = { org: s.str(), task: s.str() };
    expect(required(s.obj({ ...path, fence: s.int() }))).toBe(true);
    expect(required(s.obj({ ...path, "note?": s.str() }))).toBe(false);
    expect(required(s.obj(path))).toBeUndefined();
  });

  it("advertises dry_run exactly where the runner accepts it: reads and writes marked dryRun", () => {
    const write = { ...sample, method: "POST" as const, readOnly: false };
    const names = (o: Operation) => {
      const doc = openApi([o], { serverUrl: "https://todospace.test", version: "0.0.0" }) as { paths: Record<string, Record<string, { parameters?: { name: string }[] }>> };
      return Object.values(doc.paths[o.path]!)[0]!.parameters!.map((p) => p.name);
    };
    expect(names(sample)).toContain("dry_run");
    expect(names({ ...write, dryRun: true })).toContain("dry_run");
    expect(names(write)).not.toContain("dry_run");
    expect(names(sample)).not.toContain("Idempotency-Key");
  });
});

describe("the parts of a decomposed task", () => {
  it("name no parent, which is the task they are split from", () => {
    const report = OPERATIONS.find((o) => o.name === "report_done")!;
    const problems = (part: Record<string, unknown>) =>
      validate(report.input, { organization: "org_a", lease: "ls_a", fence: 1, outcome: "decomposed", parts: [{ title: "P", ...part }] }).problems.map((p) => p.path);
    expect(problems({ parent: "tsk_other" })).toEqual(["parts[0].parent"]);
    expect(problems({ after: ["tsk_other"], keeps_urgency: true })).toEqual([]);
  });
});
