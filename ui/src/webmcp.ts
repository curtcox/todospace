// WebMCP (PLAN §8.1): while someone is signed in, the operations marked webmcp are tools for an
// agent in their browser, called as they are. Browsers without WebMCP are left alone.
// The API is a draft. It says window.toolManager, with what describes a tool to agents under
// naturalLanguageProperties; browsers so far have document.modelContext, with the same fields on
// the tool itself. Each ignores fields it does not know, so one tool serves both.
import { ERROR_BODY_SCHEMA, IDEMPOTENCY_ARGUMENT, OPERATIONS, TodospaceError, acceptsIdempotencyKey, explain, toolOf, type ErrorBody, type ErrorCode, type JsonSchema, type Operation, type TodospaceClient } from "@todospace/spec";

interface Described {
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean; consequentialHint: boolean };
}

export interface WebMcpTool extends Described {
  name: string;
  naturalLanguageProperties: Described;
  execute: (input: Record<string, unknown>) => Promise<unknown>;
}

/** What a page registers its tools with. */
export interface ToolRegistry {
  registerTool: (tool: WebMcpTool, options: { signal: AbortSignal }) => Promise<void>;
}

declare global {
  interface Window {
    readonly toolManager?: ToolRegistry;
  }
  interface Document {
    /** In the draft this only finds tools; registerTool is on window.toolManager. */
    readonly modelContext?: Partial<ToolRegistry>;
  }
}

/** This browser's registry, or null when it has none. */
export function registryOf(w: Pick<Window, "toolManager">, d: Pick<Document, "modelContext">): ToolRegistry | null {
  if (w.toolManager) return w.toolManager;
  const older = d.modelContext;
  return older?.registerTool ? { registerTool: older.registerTool.bind(older) } : null;
}

/** A call's failure, as REST answers it. */
const errorBody = (e: unknown): ErrorBody | { error: Record<string, unknown> } =>
  e instanceof TodospaceError ? { error: { ...e.body, code: e.code, message: e.message } } : { error: { code: "unavailable" satisfies ErrorCode, message: explain(e) } };

/** An operation as a tool that calls it with the client of the moment. */
export function webMcpToolOf(op: Operation, client: () => TodospaceClient): WebMcpTool {
  const { name, title, description, inputSchema, outputSchema, annotations } = toolOf(op);
  const described: Described = {
    title,
    description,
    inputSchema,
    // A browser tells the agent nothing of why a tool threw, so a refusal is an answer too.
    outputSchema: { type: "object", oneOf: [outputSchema, ERROR_BODY_SCHEMA] },
    // Every answer may hold names or task text that other people and agents wrote.
    annotations: { readOnlyHint: annotations.readOnlyHint, untrustedContentHint: true, consequentialHint: annotations.destructiveHint },
  };
  return {
    name,
    ...described,
    naturalLanguageProperties: described,
    execute: async ({ dry_run, [IDEMPOTENCY_ARGUMENT]: key, ...input }) => {
      // Values of the wrong type stay in the input, where the server refuses them.
      const dryRun = dry_run === true;
      const keyed = typeof key === "string" && acceptsIdempotencyKey(op);
      const rest = { ...input, ...(dryRun || dry_run === undefined ? {} : { dry_run }), ...(keyed || key === undefined ? {} : { [IDEMPOTENCY_ARGUMENT]: key }) };
      try {
        return await client().send(op, rest, { dryRun, ...(keyed ? { idempotencyKey: key } : {}) });
      } catch (e) {
        return errorBody(e);
      }
    },
  };
}

/** Register every operation marked webmcp until the signal aborts. A tool the browser refuses is said on the console. */
export async function registerTools(registry: ToolRegistry, client: () => TodospaceClient, signal: AbortSignal): Promise<void> {
  const marked = OPERATIONS.filter((op: Operation) => op.webmcp === true);
  await Promise.all(
    marked.map(async (op) => {
      try {
        await registry.registerTool(webMcpToolOf(op, client), { signal });
      } catch (e) {
        if (!signal.aborted) console.warn(`WebMCP: ${op.name} was not registered: ${explain(e)}`);
      }
    }),
  );
}
