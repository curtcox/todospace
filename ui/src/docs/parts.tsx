// What the documentation's pages share: links that open without reloading, names of what is on the
// site and in the API, and commands.
import { LOCALDEV_SCHEME, OPERATION_BY_NAME, type OperationName } from "@todospace/spec";
import type { ComponentChildren } from "preact";
import { docsLink, read, reading, type DocsPage } from "../route.ts";
import { methods } from "../session.ts";
import { curlOf, type Calling } from "./schema.ts";

/** The parts of the pages, by the ids that links to them name. */
type Place = "answer" | "auth" | "basics" | "connect" | "developers" | "errors" | "loop" | "manage" | "members" | "money" | "pages" | "prices" | "prompts" | "protocol" | "public" | "report" | "retries" | "roles" | "safety" | "settings" | "start" | "stdio" | "task" | "tools" | "trouble" | "use" | "waiting" | "what" | "words" | "work";

/** A link to a page of the documentation, or to a place in one. */
export function DocsLink({ to, at, children }: { to: DocsPage; at?: Place | OperationName; children: ComponentChildren }) {
  return (
    <a
      href={docsLink(to, at)}
      aria-current={at === undefined && reading.value === to ? "page" : undefined}
      onClick={(e) => {
        // A new tab, or a place in this page, is for the browser to go to.
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (at !== undefined && reading.value === to)) return;
        e.preventDefault();
        read(to, at);
      }}
    >
      {children}
    </a>
  );
}

/** An operation's name, which leads to what the reference says of it. */
export const Op = ({ name }: { name: OperationName }) => (
  <DocsLink to="api" at={name}>
    <code>{name}</code>
  </DocsLink>
);

/** Words as the site's pages show them. ui/test/docs.test.ts looks for each in the pages' sources. */
export const Ui = ({ children }: { children: string }) => <b>{children}</b>;

/** A part of a page, with a heading to link to. */
export const Part = ({ id, title, children }: { id: Place; title: string; children: ComponentChildren }) => (
  <section class="panel prose" id={id}>
    <h2>{title}</h2>
    {children}
  </section>
);

/** Lines to copy: a command, a file or a message. */
export const Code = ({ children }: { children: string }) => (
  <pre class="code" tabIndex={0}>
    <code>{children}</code>
  </pre>
);

/** Who the examples call as: a name where this instance is in local mode, and a device anywhere else. */
export const calling = (): Calling => ({ origin: location.origin, local: methods.value.includes(LOCALDEV_SCHEME) });

/** One call of an operation, as it is made here. */
export function Example({ of: { name, input } }: { of: { name: OperationName; input: Record<string, unknown> } }) {
  const op = OPERATION_BY_NAME.get(name);
  return op ? <Code>{curlOf(op, input, calling())}</Code> : null;
}
