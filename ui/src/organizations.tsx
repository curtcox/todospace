// Choosing the organization to work in (PLAN §7): one you belong to, a new one you own, or one an
// invitation's code lets you join.
import { useSignal } from "@preact/signals";
import { LONGEST, type DeletedOrganization } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { ExportButton } from "./export.tsx";
import { attempt, type Say } from "./forms.ts";
import { typed, useMessage } from "./parts.tsx";
import { choose, client, deleted, loadOrganizations, organizations } from "./session.ts";

export function Organizations() {
  const { say, message } = useMessage();
  useEffect(() => {
    // Only what went wrong: by now the page may say something else.
    void loadOrganizations().then((e) => {
      if (e !== null) say(e);
    });
  }, []);
  return (
    <>
      <section class="panel">
        <h2>Your organizations</h2>
        {organizations.value.length === 0 ? (
          <p class="quiet">You belong to none yet: make one, or join one with an invitation's code.</p>
        ) : (
          <ul class="orgs">
            {organizations.value.map((o) => (
              <li key={o.id}>
                <button type="button" class="quiet" onClick={() => choose(o)}>
                  {o.name}
                </button>{" "}
                <small class="quiet">
                  {o.roles.join(", ")} · <span class="id">{o.id}</span>
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>
      {message}
      {deleted.value.length > 0 && <Deleted say={say} />}
      <Create say={say} />
      <Join say={say} />
    </>
  );
}

/** Those deleted, until they are erased. */
function Deleted({ say }: { say: Say }) {
  const restore = (o: DeletedOrganization) =>
    attempt(say, async () => {
      await client.value.call("restore_organization", { organization: o.id });
      await loadOrganizations();
      say(`${o.name} is back.`);
    });
  return (
    <section class="panel">
      <h2>Deleted</h2>
      <ul class="orgs">
        {deleted.value.map((o) => (
          <li key={o.id}>
            {o.name}{" "}
            <small class="quiet">
              deleted by {o.deleted_by} · erased for good on {new Date(o.erased_at).toLocaleString()}
            </small>{" "}
            <button type="button" onClick={() => void restore(o)}>
              Bring back
            </button>{" "}
            <ExportButton organization={o.id} say={say} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Create({ say }: { say: Say }) {
  const name = useSignal("");
  const create = async (e: Event) => {
    e.preventDefault();
    await attempt(say, async () => choose(await client.value.call("create_organization", { name: name.value.trim() })));
  };
  return (
    <form class="panel" onSubmit={create}>
      <h2>New organization</h2>
      <div class="fields">
        <label>
          Name <input required maxLength={LONGEST.organization_name} {...typed(name)} />
        </label>
        <button>Make it</button>
      </div>
    </form>
  );
}

function Join({ say }: { say: Say }) {
  const code = useSignal("");
  const join = async (e: Event) => {
    e.preventDefault();
    await attempt(say, async () => choose(await client.value.call("accept_invitation", { code: code.value.trim() })));
  };
  return (
    <form class="panel" onSubmit={join}>
      <h2>Join with an invitation</h2>
      <div class="fields">
        <label>
          Code <input required {...typed(code)} placeholder="inv_…" />
        </label>
        <button>Join</button>
      </div>
    </form>
  );
}
