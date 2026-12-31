// The REST API: how calls are made, what they answer, and every operation.
import { APPROVAL_RETRY_S, BEATS_PER_LEASE, DBA_ISSUER, DISCOVERY_PATHS, ERRORS, ERROR_CODES, IDEMPOTENCY_HEADER, PRICED_FOR, PRICES, ROLES, SCOPE_DEFINITIONS, SKUS, UNTRUSTED_TEXT_WARNING, dollars, isStepUp, qualify, rolesGive, type ErrorCode, type LeaseRefusal, type Scope } from "@todospace/spec";
import { Table } from "../parts.tsx";
import { namespace } from "../session.ts";
import { EXAMPLES } from "./examples.ts";
import { Code, DocsLink, Example, Op, Part, calling } from "./parts.tsx";
import { Reference } from "./reference.tsx";

const REFUSAL = {
  error: { code: "lease_lost" satisfies ErrorCode, message: "…", reason: "stale_fence" satisfies LeaseRefusal },
};

/** What an agent that takes and reports work asks for. */
const AGENT_SCOPES = ["work:ask", "work:report", "tasks:report", "tasks:read"] as const satisfies readonly Scope[];

export function Api() {
  const { origin, local } = calling();
  return (
    <>
      <Part id="basics" title="Basics">
        <p>
          Everything the site does is an operation, and each has an address under <code>{origin}/v1/</code>. The site itself calls nothing else. <a href={DISCOVERY_PATHS.openapi}>The OpenAPI document</a> has every operation with its schemas, and{" "}
          <a href={DISCOVERY_PATHS.llms}>llms.txt</a> has a short list for a model to read. The same operations are <DocsLink to="mcp">MCP tools</DocsLink>.
        </p>
        <ul>
          <li>GET and DELETE take their input in the query, with commas between the items of a list. POST, PUT and PATCH take a JSON object. What is in the path is left out of both.</li>
          <li>Answers are JSON. Times are RFC 3339, in UTC. Money is in millionths of a US dollar.</li>
          <li>A field an operation does not know is refused, not ignored.</li>
          <li>Lists come a page at a time. Send what the reply has in next as the field its operation names for it, until next is null.</li>
        </ul>
        <p class="quiet">{UNTRUSTED_TEXT_WARNING}</p>
      </Part>

      <Part id="auth" title="Say who calls">
        <p>
          A call carries a credential from <a href={DBA_ISSUER}>devicebasedauth.org</a>, made for this site. <Op name="get_sign_in" /> says what this instance accepts. With the dba command (Node.js 22 or later), a machine asks for one, and you approve it from the link it
          prints:
        </p>
        <Code>npm install -g @devicebasedauth/cli</Code>
        <Code>{`dba enroll --aud ${new URL(origin).host} ${AGENT_SCOPES.map((scope) => `--action ${qualify(scope, namespace.value)}`).join(" ")} --name "My agent"`}</Code>
        <p>Then there are two ways to send it:</p>
        <ul>
          <li>
            <code>dba curl</code> takes curl's options, and signs each call with a key that stays on the machine. The examples here use it.
          </li>
          <li>
            <code>dba token --aud {new URL(origin).host}</code> prints a token good for ten minutes, for programs that can only send <code>Authorization: Bearer …</code>.
          </li>
        </ul>
        {local && (
          <p class="said">
            This instance is in local mode, so a name will do: <code>Authorization: LocalDev ana</code>. The examples below use that. It works nowhere else.
          </p>
        )}
        <p>A call may do what both the credential and the caller's roles in the organization allow. A credential's scopes are named here without {namespace.value}: before them, which they have at devicebasedauth.org.</p>
        <Table head={["Scope", "Allows", "Roles that have it"]}>
          {SCOPE_DEFINITIONS.map(({ name, summary }) => (
            <tr key={name}>
              <td>
                <code>{name}</code>
              </td>
              <td>
                {summary}
                {isStepUp(name) && ". Needs an approval each time"}
              </td>
              <td>{ROLES.filter((r) => rolesGive([r], name)).join(", ")}</td>
            </tr>
          ))}
        </Table>
        <p>
          <strong>Approvals.</strong> A call that changes who belongs, the settings or who pays needs a person's approval each time. It is refused with <code>step_up_required</code> and the reason <code>approval_pending</code>, sometimes with an <code>approve_url</code> to
          show them. Make the same call again after <code>retry_after_s</code> (usually {APPROVAL_RETRY_S}) until it is answered. The credential must have been given with a gate that says who approves.
        </p>
      </Part>

      <Part id="loop" title="The work loop">
        <p>First, find the id of your organization:</p>
        <Example of={EXAMPLES.organizations} />
        <p>
          Ask for work. The answer's <code>outcome</code> is <code>task</code>, with a task and its lease, or <code>try_again_later</code>, with the reason and <code>retry_after_s</code>.
        </p>
        <Example of={EXAMPLES.ask} />
        <p>
          While you work, send a heartbeat every <code>heartbeat_every_s</code>, with the lease's <code>id</code> and <code>fence</code>. A lease ends after {BEATS_PER_LEASE} are missed, and the task goes to someone else.
        </p>
        <Example of={EXAMPLES.heartbeat} />
        <p>Then report what became of it: done, with evidence others can open;</p>
        <Example of={EXAMPLES.done} />
        <p>split into parts;</p>
        <Example of={EXAMPLES.split} />
        <p>or failed, with why.</p>
        <Example of={EXAMPLES.failed} />
        <p>
          <Op name="release" /> gives a task back that you did not try. If a call answers <code>lease_lost</code>, stop: the task may be someone else's now.
        </p>
        <p>Anyone who may report work can add a task, or many that wait for each other:</p>
        <Example of={EXAMPLES.needed} />
        <p>And to see what is ready:</p>
        <Example of={EXAMPLES.ready} />
      </Part>

      <Part id="retries" title="Retries, dry runs and limits">
        <ul>
          <li>
            <strong>Retries.</strong> Send a write with an <code>{IDEMPOTENCY_HEADER}</code> header, a new random value for each piece of work. If no answer comes, send the same request with the same key: it is done once, and you get the first answer. Keys are kept for a day. A key
            used again for another request is refused.
          </li>
          <li>
            <strong>Dry runs.</strong> Add <code>?dry_run=1</code> to be told what a call would do, without doing it. Reads take it, and so do the writes marked so below. Any other write refuses it.
          </li>
          <li>
            <strong>Limits.</strong> Too many calls in a minute are refused with <code>rate_limited</code>, and a <code>Retry-After</code> header says how many seconds to wait.
          </li>
          <li>
            <strong>Secrets.</strong> Work that seems to hold a password or a key is refused when it is reported, since everyone in the organization could read it.
          </li>
        </ul>
      </Part>

      <Part id="errors" title="Errors">
        <p>
          Every refusal has the same shape. Go by <code>code</code>, which is one of those below. <code>reason</code> says more, in a word a program can test, and <code>message</code> is for people. A refused input lists what is wrong with it in <code>problems</code>.
        </p>
        <Code>{JSON.stringify(REFUSAL, null, 2)}</Code>
        <Table head={["Code", "Status", "What it means"]}>
          {ERROR_CODES.map((code) => (
            <tr key={code}>
              <td>
                <code>{code}</code>
              </td>
              <td>{ERRORS[code].status}</td>
              <td>{ERRORS[code].title}</td>
            </tr>
          ))}
        </Table>
      </Part>

      <Part id="prices" title="Prices">
        <p>
          The organization's payer pays for its calls. Some are free, so that an owner can always put money and members right. <Op name="get_prices" /> answers this as data, and <Op name="get_usage" /> what was spent. These are for an instance on {PRICED_FOR}.
        </p>
        <Table head={["Price", "For each"]}>
          {SKUS.map((sku) => (
            <tr key={sku}>
              <td>{dollars(PRICES[sku].microdollars)}</td>
              <td>{PRICES[sku].each}</td>
            </tr>
          ))}
        </Table>
      </Part>

      <Reference />
    </>
  );
}
