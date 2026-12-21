// The site's shell: sign-in, choosing an organization, the page links, and the page.
import { useSignal } from "@preact/signals";
import { ROLE_SCOPES, SPEC_VERSION, type Role, type Scope } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { Manage } from "./manage.tsx";
import { Members } from "./members.tsx";
import { Organizations } from "./organizations.tsx";
import { PAGES, go, page, type Page } from "./route.ts";
import { current, leaveOrganization, me, resume, session, signIn, signOut } from "./session.ts";
import { Work } from "./work.tsx";

export function App() {
  useEffect(() => {
    void resume();
  }, []);
  const who = me.value;
  const here = current.value;
  const pages: Page[] = here && grants(here.roles, "admin:members") ? ["/work", "/manage", "/members"] : ["/work", "/manage"];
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
      <main>{!who ? <SignIn /> : !here ? <Organizations /> : <Signed />}</main>
      <footer>
        <small>Contract {SPEC_VERSION}</small>
      </footer>
    </>
  );
}

/** Whether any of these roles carries the scope. */
const grants = (roles: readonly Role[], scope: Scope) => roles.some((r) => ROLE_SCOPES[r].includes(scope));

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
      {PAGES[to]}
    </a>
  );
}

function Signed() {
  switch (page.value) {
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
          <p>
<PageLink to="/work" />
            : ask for a task, report what happened, and report new work.
          </p>
          <p>
<PageLink to="/manage" />
            : what is outstanding, who holds what, and every task.
          </p>
        </section>
      );
  }
}

function SignIn() {
  const name = useSignal(session.value.name);
  const said = useSignal("");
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
