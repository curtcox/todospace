// The site's shell: sign-in, choosing an organization, the page links, and the page.
import { useSignal } from "@preact/signals";
import { LOCALDEV_SCHEME, SERVICE_NAME, SIGN_IN_PATHS, SIGN_IN_PROBLEMS, SIGN_IN_PROBLEM_PARAM, SPEC_VERSION, keysOf } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { AskedBy, AskedFor } from "./asked.tsx";
import { asked, askedBadly } from "./callback.ts";
import { Docs } from "./docs.tsx";
import { DocsLink } from "./docs/parts.tsx";
import { Manage } from "./manage.tsx";
import { Members } from "./members.tsx";
import { Organizations } from "./organizations.tsx";
import { typed } from "./parts.tsx";
import { pageShown, reportProblem, takesReports } from "./problems.ts";
import { PublicOrganization } from "./public.tsx";
import { PAGES, go, mayUse, page, reading, visited, type Page } from "./route.ts";
import { askedWho, current, leaveOrganization, me, methods, resume, session, signIn, signInLink, signOut } from "./session.ts";
import { Settings } from "./settings.tsx";
import { Work } from "./work.tsx";

export function App() {
  const problem = useSignal("");
  useEffect(() => {
    void resume().then((p) => (problem.value = p ?? ""));
  }, []);
  useEffect(() => {
    pageShown(reading.value !== null ? "docs" : visited.value !== null ? "public organization" : page.value);
  }, [reading.value, visited.value, page.value]);
  const who = me.value;
  const here = current.value;
  const to = asked.value;
  const pages = here ? keysOf(PAGES).filter((p) => p !== "/").filter((p) => mayUse(here.roles, p)) : [];
  const signingIn = <SignIn key={problem.value} problem={problem.value} />;
  return (
    <>
      <header>
        <strong>{to ? SERVICE_NAME : <PageLink to="/">{SERVICE_NAME}</PageLink>}</strong>
        {!to && (
          <nav>
            {pages.map((p) => (
              <PageLink key={p} to={p} />
            ))}
            <DocsLink to="home">Docs</DocsLink>
          </nav>
        )}
        {who && (
          <span class="who">
            {who.display_name}
            {here && ` in ${here.name}`}{" "}
            {here && (
              <button class="quiet" type="button" onClick={leaveOrganization}>
                Switch
              </button>
            )}{" "}
            <SignOut />
          </span>
        )}
      </header>
      {who && askedWho.value && <WhoAgain />}
      <main>
        {askedBadly && <p class="said" role="alert">{askedBadly}</p>}
        {to && <AskedBy to={to} />}
        {reading.value !== null ? <Docs show={reading.value} /> : visited.value !== null ? <PublicOrganization id={visited.value} signIn={signingIn} /> : !who ? signingIn : !here ? <Organizations /> : to ? <AskedFor key={here.id} to={to} roles={here.roles} /> : <Signed show={mayUse(here.roles, page.value) ? page.value : "/"} pages={pages} />}
      </main>
      <footer>
        <small>Contract {SPEC_VERSION}</small>{" "}
        {takesReports.value && (
          <button class="quiet" type="button" onClick={reportProblem}>
            Report a problem
          </button>
        )}
      </footer>
    </>
  );
}

/** Signing in again, in a tab of its own: what was typed here stays. */
function WhoAgain() {
  return (
    <p class="said" role="alert">
      That needs you to show that it is you.{" "}
      <a class="button" href={signInLink()} target="_blank" rel="noopener" onClick={() => (askedWho.value = false)}>
        Sign in again
      </a>{" "}
      Then come back to this tab and do it again.
    </p>
  );
}

/** A session cookie is ended by the server, which this form asks; local mode's name is only forgotten. */
function SignOut() {
  const local = session.value.name !== "";
  const submit = (e: Event) => {
    if (!local) return;
    e.preventDefault();
    signOut();
  };
  return (
    <form class="bare" method="post" action={SIGN_IN_PATHS.end} onSubmit={submit}>
      <button class="quiet">Sign out</button>
    </form>
  );
}

/** A link to one of the site's pages, by its title unless told, followed without reloading. */
function PageLink({ to, children = PAGES[to].title }: { to: Page; children?: string }) {
  return (
    <a
      href={to}
      aria-current={to !== "/" && page.value === to ? "page" : undefined}
      onClick={(e) => {
        e.preventDefault();
        go(to);
      }}
    >
      {children}
    </a>
  );
}

/** What each page is for, on the home page. */
const ABOUT: Record<Exclude<Page, "/">, string> = {
  "/work": "ask for a task, report what happened, and report new work.",
  "/manage": "what is outstanding, who holds what, and every task.",
  "/members": "who belongs here, what they may do, and invitations.",
  "/settings": "its name, its queues, pausing it, and the policies that order the work.",
};

function Signed({ show, pages }: { show: Page; pages: readonly Exclude<Page, "/">[] }) {
  switch (show) {
    case "/work":
      return <Work />;
    case "/manage":
      return <Manage />;
    case "/members":
      return <Members />;
    case "/settings":
      return <Settings />;
    case "/":
      return (
        <section class="panel">
          <h1>This needs done and what can I do?</h1>
          {pages.map((p) => (
            <p key={p}>
              <PageLink to={p} />: {ABOUT[p]}
            </p>
          ))}
          <p>
            <DocsLink to="guide">User guide</DocsLink>: how all of this is used.
          </p>
        </section>
      );
  }
}

/** Why a sign-in just sent back here did not work, if it did not. */
function sentBack(): string {
  const problem = new URLSearchParams(location.search).get(SIGN_IN_PROBLEM_PARAM);
  return keysOf(SIGN_IN_PROBLEMS).flatMap((p) => (p === problem ? [SIGN_IN_PROBLEMS[p]] : [])).join("");
}

/** problem: why a session kept from before did not resume, if it did not. */
function SignIn({ problem }: { problem: string }) {
  return (
    <section class="panel">
      <h1>This needs done and what can I do?</h1>
      <p>
        Sign in, then choose an organization, make one, or join one. The <DocsLink to="home">documentation</DocsLink> says what this is, and needs no account.
      </p>
      {(problem || sentBack()) && <p class="said" role="alert">{problem || sentBack()}</p>}
      {methods.value.includes("devicebasedauth") && (
        <p>
          <a class="button" href={signInLink()}>
            Sign in with devicebasedauth.org
          </a>
        </p>
      )}
      {methods.value.includes(LOCALDEV_SCHEME) && <LocalSignIn />}
    </section>
  );
}

function LocalSignIn() {
  const name = useSignal(session.value.name);
  const said = useSignal("");
  const submit = async (e: Event) => {
    e.preventDefault();
    said.value = (await signIn(name.value.trim())) ?? "";
  };
  return (
    <form onSubmit={submit}>
      <p>This server is in local mode, so any name will do too.</p>
      <div class="fields">
        <label>
          Name <input required autoComplete="username" {...typed(name)} />
        </label>
        <button>Sign in</button>
      </div>
      {said.value && <p class="said" role="alert">{said.value}</p>}
    </form>
  );
}
