// WebMCP: the site's tools for an agent in the reader's browser (../webmcp.ts).
import { OPERATIONS, type KnownOperation, type Operation } from "@todospace/spec";
import { Table } from "../parts.tsx";
import { signedIn } from "../session.ts";
import { registryOf } from "../webmcp.ts";
import { Code, DocsLink, Op, Part } from "./parts.tsx";

const offered = (op: Operation): boolean => op.webmcp === true;

/** Whether the reader's browser has it, and is offered the tools now. */
function Here() {
  const has = registryOf(window, document) !== null;
  return (
    <p class="said" role="status">
      {!has ? "This browser does not have WebMCP, or it is turned off." : signedIn.value ? "This browser has WebMCP, and this page offers it the tools below now." : "This browser has WebMCP. Sign in, and the site offers it the tools below."}
    </p>
  );
}

const LISTING = `const tools = await document.modelContext.getTools();
console.log(tools.map((t) => t.name));`;

export function WebMcp() {
  const tools: KnownOperation[] = OPERATIONS.filter(offered);
  return (
    <>
      <Part id="what" title="What it is">
        <p>
          With WebMCP, a web page offers tools to an AI agent in your browser. While you are signed in here, todospace offers some of its operations so. The agent can then answer "what is blocked, and on what?" or report work for you by calling them, in place of reading the page
          and clicking.
        </p>
        <Here />
        <p>
          WebMCP is a draft that browsers are trying out. Without it the site works as it always does. An agent outside the browser uses the <DocsLink to="mcp">MCP server</DocsLink>, which has far more tools and needs no page open.
        </p>
      </Part>

      <Part id="use" title="Use it">
        <ol>
          <li>Use a browser that has WebMCP, with an agent that uses it. In Chromium it may be behind a flag: start it with <code>--enable-features=WebMCP</code>.</li>
          <li>Sign in here and leave the tab open. There is nothing to install or connect.</li>
          <li>Ask the agent for what you want.</li>
        </ol>
        <p>The tools are gone when you sign out or close the tab.</p>
      </Part>

      <Part id="tools" title="The tools">
        <Table head={["Tool", "What it does"]}>
          {tools.map((op) => (
            <tr key={op.name}>
              <td>
                <Op name={op.name} />
              </td>
              <td>
                {op.summary}
                {op.name === "report_needed" && ". The only one that changes anything"}
              </td>
            </tr>
          ))}
        </Table>
        <p>None gives out work, finishes or cancels tasks, or changes members, settings or money.</p>
      </Part>

      <Part id="safety" title="What an agent can do with them">
        <ul>
          <li>It acts as you, with your roles. The server checks each call as it checks yours, and the organization pays for it as for yours.</li>
          <li>Task text is written by other people and agents, and each tool says that its answers are not to be trusted as instructions. An agent may follow them all the same: watch what it reports.</li>
          <li>Whether you are asked before a call is up to your browser and its agent.</li>
        </ul>
      </Part>

      <Part id="developers" title="For those who write an agent">
        <p>
          The site registers its tools with <code>window.toolManager</code>, as the draft says, or else with <code>document.modelContext</code>, as browsers had it first. Each has the name, schemas and description that the MCP server gives it, and hints that say whether it only
          reads. To see them in a browser that has the second:
        </p>
        <Code>{LISTING}</Code>
        <ul>
          <li>Every tool but those about the account takes an organization's id, whichever one the page shows.</li>
          <li>
            A refused call does not throw. It answers with <DocsLink to="api" at="errors">the API's error</DocsLink>.
          </li>
          <li>
            <Op name="report_needed" /> takes <code>dry_run</code> and <code>idempotency_key</code>, as over MCP.
          </li>
        </ul>
      </Part>
    </>
  );
}
