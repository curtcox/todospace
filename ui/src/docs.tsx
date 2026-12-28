// The documentation (PLAN §8.1), which anyone may read: how people use the site, and how programs and agents do. What it
// says of operations, scopes, errors, prices and tools comes from @todospace/spec, so it can't fall behind them.
import { DOCS_PATHS, SERVICE_SUMMARY, keysOf } from "@todospace/spec";
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { Api } from "./docs/api.tsx";
import { Guide } from "./docs/guide.tsx";
import { Mcp } from "./docs/mcp.tsx";
import { DocsLink, Part } from "./docs/parts.tsx";
import { WebMcp } from "./docs/webmcp.tsx";
import type { DocsPage } from "./route.ts";

/** What each page is called, and is for. */
const ABOUT: Record<DocsPage, { title: string; says: string }> = {
  home: { title: "Documentation", says: "Where to begin." },
  guide: { title: "User guide", says: "For people: do work, report it, and run an organization from this site." },
  api: { title: "API", says: "For programs and scripts: signing in, the work loop, errors, prices and every operation." },
  mcp: { title: "MCP", says: "For AI clients such as Claude Code: connect one, and what it is offered." },
  webmcp: { title: "WebMCP", says: "For an agent in your browser: the tools this site gives it while you are signed in." },
};

/** One page, with links to the others. It opens at its top, or at the place its address names. */
export function Docs({ show }: { show: DocsPage }) {
  useEffect(() => {
    const before = document.title;
    document.title = `${ABOUT[show].title} · ${before}`;
    const at = document.getElementById(location.hash.slice(1));
    if (at) at.scrollIntoView();
    else scrollTo(0, 0);
    return () => {
      document.title = before;
    };
  }, [show]);
  return (
    <>
      <nav class="docs" aria-label="Documentation">
        {keysOf(DOCS_PATHS).map((p) => (
          <DocsLink key={p} to={p}>
            {ABOUT[p].title}
          </DocsLink>
        ))}
      </nav>
      <h1>{ABOUT[show].title}</h1>
      {pageOf(show)}
    </>
  );
}

function pageOf(show: DocsPage): ComponentChildren {
  switch (show) {
    case "home":
      return <Home />;
    case "guide":
      return <Guide />;
    case "api":
      return <Api />;
    case "mcp":
      return <Mcp />;
    case "webmcp":
      return <WebMcp />;
  }
}

function Home() {
  return (
    <>
      <p>{SERVICE_SUMMARY}</p>
      <Part id="pages" title="What do you want to do?">
        <dl class="facts">
          {keysOf(ABOUT)
            .filter((p) => p !== "home")
            .map((p) => (
              <div key={p}>
                <dt>
                  <DocsLink to={p}>{ABOUT[p].title}</DocsLink>
                </dt>
                <dd>{ABOUT[p].says}</dd>
              </div>
            ))}
        </dl>
      </Part>
      <Part id="words" title="The words used here">
        <dl class="facts">
          <div>
            <dt>Organization</dt>
            <dd>Whose work it is. It has its own tasks, members, settings and payer, and sees nothing of any other's.</dd>
          </div>
          <div>
            <dt>Task</dt>
            <dd>One thing that needs doing. It can wait for others, need certain capabilities, and be split into parts.</dd>
          </div>
          <div>
            <dt>Worker</dt>
            <dd>Whoever asks for work: a person, an AI agent, a script or a build.</dd>
          </div>
          <div>
            <dt>Capability</dt>
            <dd>
              A name for something a worker can do, such as <code>ts</code> or <code>docs</code>. A task goes only to a worker who offers all it needs.
            </dd>
          </div>
          <div>
            <dt>Queue</dt>
            <dd>A named part of an organization's work. Members can be kept to some.</dd>
          </div>
          <div>
            <dt>Lease</dt>
            <dd>A task given to a worker for a while. It is theirs alone until they report on it or the lease ends.</dd>
          </div>
          <div>
            <dt>Heartbeat</dt>
            <dd>What a worker sends to say it is still at it, which makes the lease last longer.</dd>
          </div>
        </dl>
      </Part>
    </>
  );
}
