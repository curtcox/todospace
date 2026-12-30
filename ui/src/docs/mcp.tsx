// The MCP server: how a client connects, and what it is offered.
import { ASK_LIMITS, DISCOVERY_PATHS, IDEMPOTENCY_ARGUMENT, LONG_WAIT, MCP_HEADERS, MCP_HTTP_METHOD, MCP_META, MCP_METHODS, MCP_PROMPTS, MCP_RESOURCES, MCP_TASKS, MCP_VERSIONS, OPERATIONS, SERVICE_NAME, UNTRUSTED_TEXT_WARNING, WAIT_FIELD, type Operation } from "@todospace/spec";
import { Table } from "../parts.tsx";
import { MCP_ASK, MCP_HELLO } from "./examples.ts";
import { Code, DocsLink, Op, Part, calling } from "./parts.tsx";
import { curlMcp } from "./schema.ts";

/** How a client that takes a file of servers is told of one. */
const serverFile = (server: Record<string, unknown>): string => JSON.stringify({ mcpServers: { [SERVICE_NAME]: server } }, null, 2);

export function Mcp() {
  const here = calling();
  const url = `${here.origin}${DISCOVERY_PATHS.mcp}`;
  const tools = OPERATIONS.filter((op: Operation) => op.restOnly !== true);
  return (
    <>
      <Part id="connect" title="Connect an AI client">
        <p>
          The MCP server is at <code>{url}</code>, over Streamable HTTP. Give your client that address. In Claude Code:
        </p>
        <Code>{`claude mcp add --transport http ${SERVICE_NAME} ${url}`}</Code>
        <p>Clients that read a file of servers take something like this, though each has its own names for the fields:</p>
        <Code>{serverFile({ type: "http", url })}</Code>
        <p>
          The first time, the client is told where to sign in and opens devicebasedauth.org, where you choose what it may do. In Claude Code, <code>/mcp</code> starts that. The client then acts on your account, in the organizations you belong to, and you can take that back at
          devicebasedauth.org.
        </p>
        <p>Then ask it in your own words, such as:</p>
        <blockquote>Take a task from todospace, do it, and report what came of it.</blockquote>
      </Part>

      <Part id="stdio" title="Clients that can't call a remote server">
        <p>
          The todospace command passes messages from standard input on to this server. It is not on npm yet, so it runs from a checkout of todospace's source, after <code>pnpm install</code> there:
        </p>
        <Code>
          {serverFile({
            command: "pnpm",
            args: `--silent --dir /path/to/todospace todospace mcp --url ${here.origin} ${here.local ? "--as ana" : `--dba ${SERVICE_NAME}`}`.split(" "),
          })}
        </Code>
        {!here.local && (
          <p>
            It signs with the dba command, so sign the machine in first, from the same checkout: <code>pnpm todospace sign-in --url {here.origin}</code>. It installs dba if need be and prints a link for you to approve. Or <DocsLink to="api" at="auth">enroll it by hand</DocsLink>, and give the profile you used after <code>--dba</code>.
          </p>
        )}
      </Part>

      <Part id="tools" title="Tools">
        <p>
          Each operation is a tool of the same name, but for those that are REST only. A client is offered those its credential allows and, once you belong to an organization, those a role of yours gives. Every call but those about your own account names an organization:{" "}
          <Op name="list_my_organizations" /> gives yours.
        </p>
        <ul>
          <li>
            To work: <Op name="ask_for_work" />, <Op name="heartbeat" /> while the task is done, then <Op name="report_done" />, or <Op name="release" /> to give it back. <Op name="report_needed" /> reports new work.
          </li>
          <li>
            To pass on what came of it: <Op name="report_done" /> takes a <code>result</code>, and a task comes with the results of those it waited for, as <code>inputs</code>. One that <code>asks</code> something is done only with an answer: <Op name="list_questions" /> has those
            you may answer, with <Op name="finish_task" />.
          </li>
          <li>
            A write takes the argument <code>{IDEMPOTENCY_ARGUMENT}</code> in place of the header, and some take <code>dry_run</code>, as in <DocsLink to="api" at="retries">the API</DocsLink>.
          </li>
          <li>
            A refused call is a result with <code>isError</code>, and <DocsLink to="api" at="errors">the same error</DocsLink> as the API's, so that the model can put it right.
          </li>
          <li>
            On <code>step_up_required</code> the model is to tell you, with <code>approve_url</code> if there is one, and to call again once you have approved.
          </li>
          <li>Tools say whether they only read, can lose data, or can be repeated safely, for clients that ask before some calls.</li>
        </ul>
        <p class="quiet">{UNTRUSTED_TEXT_WARNING}</p>
        <details>
          <summary>All {tools.length} tools</summary>
          <ul class="names">
            {tools.map((op) => (
              <li key={op.name}>
                <Op name={op.name} />
              </li>
            ))}
          </ul>
        </details>
      </Part>

      <Part id="prompts" title="Prompts and resources">
        <p>Prompts, which a client may show as commands:</p>
        <Table head={["Prompt", "What it does", "Arguments"]}>
          {MCP_PROMPTS.map((p) => (
            <tr key={p.name}>
              <td>
                <code>{p.name}</code>
              </td>
              <td>{p.description}</td>
              <td>{p.arguments.map((a) => `${a.name}${a.required ? "" : " (optional)"}`).join(", ")}</td>
            </tr>
          ))}
        </Table>
        <p>Resources, which a client may read or keep an eye on:</p>
        <Table head={["Address", "What it is"]}>
          {Object.values(MCP_RESOURCES).map((r) => (
            <tr key={r.name}>
              <td>
                <code>{r.uriTemplate}</code>
              </td>
              <td>{r.description}</td>
            </tr>
          ))}
        </Table>
      </Part>

      <Part id="waiting" title="Waiting for work">
        <p>
          <Op name="ask_for_work" /> with <code>{WAIT_FIELD}</code> holds the call for up to {ASK_LIMITS.max_wait_s} seconds, until there is work. A client that hangs up before the answer is left with no task.
        </p>
        <p>
          A client that knows the protocol's tasks extension, <code>{MCP_TASKS}</code>, may ask to wait up to {LONG_WAIT.maximum} seconds. It is then given a protocol task to poll with <code>{MCP_METHODS.getTask}</code>. These are not an organization's tasks.
        </p>
      </Part>

      <Part id="protocol" title="For those who write a client">
        <p>
          The server speaks two generations of the protocol, and keeps no session for either. It answers {MCP_HTTP_METHOD} alone, with one JSON-RPC message in each request. A call without a credential gets a 401 whose <code>WWW-Authenticate</code> header names{" "}
          <a href={DISCOVERY_PATHS.mcpResource}>the metadata</a> that says where to sign in.
        </p>
        <ul>
          <li>
            <strong>{MCP_VERSIONS.stateless.join(", ")}</strong>: each request says its version and the client's capabilities in <code>_meta</code>, as <code>{MCP_META.protocolVersion}</code> and <code>{MCP_META.clientCapabilities}</code>. The headers{" "}
            <code>{MCP_HEADERS.version}</code>, <code>{MCP_HEADERS.method}</code> and <code>{MCP_HEADERS.name}</code> repeat what the body says, and must agree with it. <code>server/discover</code> says what is offered, and <code>{MCP_METHODS.listen}</code> streams changes to
            resources.
          </li>
          <li>
            <strong>{MCP_VERSIONS.handshake.join(" and ")}</strong>: <code>{MCP_METHODS.initialize}</code> comes first, and later requests repeat the version in <code>{MCP_HEADERS.version}</code>.
          </li>
        </ul>
        <p>By hand, a handshake and then a call:</p>
        <Code>{curlMcp(DISCOVERY_PATHS.mcp, MCP_HELLO, here)}</Code>
        <Code>{curlMcp(DISCOVERY_PATHS.mcp, MCP_ASK, here)}</Code>
      </Part>
    </>
  );
}
