// Resources (PLAN §8.3): a few reads, each at a URI, and the stream that says when they change.
import { JSON_MEDIA_TYPE, MCP_METHODS, MCP_RESOURCES, ORGANIZATION_RESOURCES, isRecord, resourceAt, resourceUri } from "@todospace/spec";
import { organizationsOf } from "../directory/organizations.ts";
import { ApiError, toApiError } from "../errors.ts";
import { changesIn } from "../ops/org.ts";
import { FRESH, mayIn, run, textArgument, type Catalog, type McpCall, type Methods, type Result } from "./call.ts";
import { listen } from "./listen.ts";
import { RpcError } from "./protocol.ts";
import { streamed } from "./stream.ts";
import { requireTasks } from "./waits.ts";

/** Reads the resource at a URI, as the text it is sent as; null for no resource of ours. */
function readerOf(served: Catalog, c: McpCall, uri: string): (() => Promise<string>) | null {
  const at = resourceAt(uri);
  const read = at && served.get(at.resource.operation);
  return at && read ? async () => JSON.stringify(await run(read, c, at.input)) : null;
}

async function readResource(served: Catalog, c: McpCall): Promise<Result> {
  const uri = textArgument(c.params, "uri");
  const read = readerOf(served, c, uri);
  if (!read) throw new RpcError("invalid_params", "Resource not found", { data: { uri } });
  try {
    return { contents: [{ uri, mimeType: JSON_MEDIA_TYPE, text: await read() }], ...FRESH.data };
  } catch (e) {
    const err = toApiError(e);
    throw new RpcError(err.status >= 500 ? "internal_error" : "invalid_params", err.message, { data: { uri, ...err.toJSON() } });
  }
}

/** Answer subscriptions/listen with its stream. */
async function openListen(served: Catalog, c: McpCall): Promise<Response> {
  // Tasks are polled: none is told of on a stream, but a client must say it knows them to ask.
  if (isRecord(c.params.notifications) && c.params.notifications.taskIds !== undefined) requireTasks(c.exchange, c.params);
  const work = listen(c.exchange, c.params, {
    read: async (uri) => {
      const read = readerOf(served, c, uri);
      if (!read) return null;
      try {
        // The stream may outlast the credential it was opened with.
        await c.principal.recheck();
        return await read();
      } catch (e) {
        if (e instanceof ApiError && e.status < 500) return null;
        throw e;
      }
    },
    changes: (organization, watch) => changesIn(c.env, organization, c.principal, watch),
  });
  return streamed(c.waitUntil, work);
}

/** Those of both generations. */
export const resourceMethods = (served: Catalog): Methods => ({
  "resources/list": async (c) => {
    const readable = (await organizationsOf(c.env.DB, c.principal)).filter((o) => mayIn(c.principal, o, "tasks:read"));
    const resources = readable.flatMap((o) =>
      ORGANIZATION_RESOURCES.map((r) => ({ uri: resourceUri(r, o.id), name: `${r.name}: ${o.name}`, title: `${r.title}: ${o.name}`, description: r.description, mimeType: JSON_MEDIA_TYPE })),
    );
    return { resources, ...FRESH.caller };
  },
  "resources/templates/list": async () => ({
    resourceTemplates: Object.values(MCP_RESOURCES).map(({ uriTemplate, name, title, description }) => ({ uriTemplate, name, title, description, mimeType: JSON_MEDIA_TYPE })),
    ...FRESH.server,
  }),
  [MCP_METHODS.readResource]: (c) => readResource(served, c),
});

/** The stream, which only the stateless generation asks for so. */
export const listenMethods = (served: Catalog): Methods => ({ [MCP_METHODS.listen]: (c) => openListen(served, c) });
