import { describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_ARGUMENT, IDEMPOTENCY_HEADER, OPERATIONS, OPERATION_BY_NAME, createClient, type Operation } from "@todospace/spec";
import { registerTools, registryOf, webMcpToolOf, type WebMcpTool } from "../src/webmcp.ts";

const ORG = "org_1";

/** The named operation as a tool, over a server that answers this and keeps what it was asked. */
function toolOver(name: string, answer: () => Response) {
  const op: Operation | undefined = OPERATION_BY_NAME.get(name);
  if (!op) throw new Error(name);
  const asked: Request[] = [];
  const client = createClient({
    baseUrl: "http://t.test",
    retryDelays_ms: [],
    fetch: (input, init) => {
      asked.push(new Request(input, init));
      return Promise.resolve().then(answer);
    },
  });
  return { tool: webMcpToolOf(op, () => client), asked };
}

describe("WebMCP", () => {
  it("finds the draft's registry, the one browsers have, or none", async () => {
    const registerTool = vi.fn(() => Promise.resolve());
    expect(registryOf({ toolManager: { registerTool } }, { modelContext: {} })).toEqual({ registerTool });
    expect(registryOf({}, { modelContext: { registerTool } })).not.toBeNull();
    expect(registryOf({}, { modelContext: {} })).toBeNull();
    expect(registryOf({}, {})).toBeNull();
    await registerTools({ registerTool }, () => createClient({ baseUrl: "http://t.test" }), new AbortController().signal);
    expect(registerTool).toHaveBeenCalledTimes(OPERATIONS.filter((o: Operation) => o.webmcp).length);
  });

  it("describes a tool the same way in both places", () => {
    const { tool } = toolOver("report_needed", () => Response.json({}));
    const { name, execute, naturalLanguageProperties, ...described } = tool;
    expect([name, typeof execute]).toEqual(["report_needed", "function"]);
    expect(naturalLanguageProperties).toEqual(described);
    expect(described.annotations).toEqual({ readOnlyHint: false, untrustedContentHint: true, consequentialHint: false });
  });

  it("sends dry_run and the idempotency key as the wire has them, and leaves ones it can't read to be refused", async () => {
    const { tool, asked } = toolOver("report_needed", () => Response.json({}));
    await tool.execute({ organization: ORG, tasks: [], dry_run: true });
    await tool.execute({ organization: ORG, tasks: [], [IDEMPOTENCY_ARGUMENT]: "k1" });
    await tool.execute({ organization: ORG, tasks: [], dry_run: "yes", [IDEMPOTENCY_ARGUMENT]: 7 });
    expect(asked.map((r) => [new URL(r.url).search, r.headers.get(IDEMPOTENCY_HEADER)]).slice(0, 2)).toEqual([["?dry_run=true", null], ["", "k1"]]);
    expect(await asked[2]?.json()).toEqual({ tasks: [], dry_run: "yes", [IDEMPOTENCY_ARGUMENT]: 7 });
  });

  it("answers a refusal, and no answer, with the error", async () => {
    const refused = { error: { code: "forbidden", message: "no", reason: "scope" } };
    expect(await toolOver("list_tasks", () => Response.json(refused, { status: 403 })).tool.execute({ organization: ORG })).toEqual(refused);
    const offline = () => {
      throw new Error("offline");
    };
    expect(await toolOver("list_tasks", offline).tool.execute({ organization: ORG })).toEqual({ error: { code: "unavailable", message: "offline" } });
  });

  it("goes on when the browser refuses a tool", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const kept: string[] = [];
    const registerTool = (tool: WebMcpTool) => (tool.name === "whoami" ? Promise.reject(new Error("taken")) : Promise.resolve(void kept.push(tool.name)));
    await registerTools({ registerTool }, () => createClient({ baseUrl: "http://t.test" }), new AbortController().signal);
    expect(kept).toContain("list_my_organizations");
    expect(warn).toHaveBeenCalledWith("WebMCP: whoami was not registered: taken");
    warn.mockRestore();
  });
});
