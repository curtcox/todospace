// The site's shell: sign-in, choosing an organization, the page links, and the page.
import { useSignal } from "@preact/signals";
import { SPEC_VERSION, keysOf } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { Manage } from "./manage.tsx";
import { Members } from "./members.tsx";
import { Organizations } from "./organizations.tsx";
import { PAGES, go, mayUse, page, type Page } from "./route.ts";
import { current, leaveOrganization, me, resume, session, signIn, signOut } from "./session.ts";
import { Work } from "./work.tsx";

export function App() {
  const problem = useSignal("");
  useEffect(() => {
    void resume().then((p) => (problem.value = p ?? ""));
  }, []);
  const who = me.value;
  const here = current.value;
  const pages = here ? keysOf(PAGES).filter((p) => p !== "/").filter((p) => mayUse(here.roles, p)) : [];
  return (
    <>
      <header>
        <strong>todospace</strong>
        {who && here && (
          <nav>
            {pages.map((p) => (
              <PageLink key={p} to={p} />
            ))}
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
            <button class="quiet" type="button" onClick={signOut}>
              Sign out
            </button>
          </span>
        )}
      </header>
      <main>{!who ? <SignIn key={problem.value} problem={problem.value} /> : !here ? <Organizations /> : <Signed show={mayUse(here.roles, page.value) ? page.value : "/"} pages={pages} />}</main>
      <footer>
        <small>Contract {SPEC_VERSION}</small>
      </footer>
    </>
  );
}

/** A link to one of the site's pages, followed without reloading. */
function PageLink({ to }: { to: Page }) {
  return (
    <a
      href={to}
      aria-current={page.value === to ? "page" : undefined}
      onClick={(e) => {
        e.preventDefault();
        go(to);
      }}
    >
      {PAGES[to].title}
    </a>
  );
}

/** What each page is for, on the home page. */
const ABOUT: Record<Exclude<Page, "/">, string> = {
  "/work": "ask for a task, report what happened, and report new work.",
  "/manage": "what is outstanding, who holds what, and every task.",
  "/members": "who belongs here, what they may do, and invitations.",
};

function Signed({ show, pages }: { show: Page; pages: readonly Exclude<Page, "/">[] }) {
  switch (show) {
    case "/work":
      return <Work />;
    case "/manage":
      return <Manage />;
    case "/members":
      return <Members />;
    case "/":
      return (
        <section class="panel">
          <h1>This needs done and what can I do?</h1>
          {pages.map((p) => (
            <p key={p}>
              <PageLink to={p} />: {ABOUT[p]}
            </p>
          ))}
        </section>
      );
  }
}

/** problem: why a session kept from before did not resume, if it did not. */
function SignIn({ problem }: { problem: string }) {
  const name = useSignal(session.value.name);
  const said = useSignal(problem);
  const submit = async (e: Event) => {
    e.preventDefault();
    said.value = (await signIn(name.value.trim())) ?? "";
  };
  return (
    <form class="panel" onSubmit={submit}>
      <h1>This needs done and what can I do?</h1>
      <p>In local mode, sign in with any name. Then choose an organization, make one, or join one.</p>
      <div class="fields">
        <label>
          Name <input required autoComplete="username" value={name.value} onInput={(e) => (name.value = e.currentTarget.value)} />
        </label>
      </div>
      {said.value && <p class="said" role="alert">{said.value}</p>}
      <button>Sign in</button>
    </form>
  );
}
