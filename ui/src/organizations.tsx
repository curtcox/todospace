// Choosing the organization to work in (PLAN §7): one you belong to, a new one you own, or one an
// invitation's code lets you join.
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { attempt, type Say } from "./forms.ts";
import { choose, client, loadOrganizations, organizations } from "./session.ts";

export function Organizations() {
  const said = useSignal("");
  const say: Say = (text) => {
    said.value = text;
  };
  useEffect(() => {
    void loadOrganizations().then((e) => say(e ?? ""));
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
      {said.value && <p class="said" role="status">{said.value}</p>}
      <Create say={say} />
      <Join say={say} />
    </>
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
          Name <input required maxLength={100} value={name.value} onInput={(e) => (name.value = e.currentTarget.value)} />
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
          Code <input required value={code.value} onInput={(e) => (code.value = e.currentTarget.value)} placeholder="inv_…" />
        </label>
        <button>Join</button>
      </div>
    </form>
  );
}
