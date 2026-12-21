// The site's shell: sign-in, the page links, and the page.
import { useSignal } from "@preact/signals";
import { ID_PREFIXES, SPEC_VERSION } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { Manage } from "./manage.tsx";
import { PAGES, go, page, type Page } from "./route.ts";
import { me, resume, session, signIn, signOut } from "./session.ts";
import { Work } from "./work.tsx";

export function App() {
  useEffect(() => {
    void resume();
  }, []);
  const who = me.value;
  return (
    <>
      <header>
        <strong>todospace</strong>
        {who && (
          <nav>
            {(["/work", "/manage"] satisfies Page[]).map((p) => (
              <PageLink key={p} to={p} />
            ))}
          </nav>
        )}
        {who && (
          <span class="who">
            {who.display_name} in {session.value.organization}{" "}
            <button class="quiet" type="button" onClick={signOut}>
              Sign out
            </button>
          </span>
        )}
      </header>
      <main>{who ? <Signed /> : <SignIn />}</main>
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
  const organization = useSignal(session.value.organization || `${ID_PREFIXES.organization}demo`);
  const said = useSignal("");
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!organization.value.startsWith(ID_PREFIXES.organization)) {
      said.value = `An organization id starts with ${ID_PREFIXES.organization}.`;
      return;
    }
    said.value = (await signIn({ name: name.value.trim(), organization: organization.value.trim() })) ?? "";
  };
  return (
    <form class="panel" onSubmit={submit}>
      <h1>This needs done and what can I do?</h1>
      <p>In local mode, sign in with any name. An organization is made the first time it is used.</p>
      <div class="fields">
        <label>
          Name <input required autoComplete="username" value={name.value} onInput={(e) => (name.value = e.currentTarget.value)} />
        </label>
        <label>
          Organization <input required value={organization.value} onInput={(e) => (organization.value = e.currentTarget.value)} />
        </label>
      </div>
      {said.value && <p class="said" role="alert">{said.value}</p>}
      <button>Sign in</button>
    </form>
  );
}
