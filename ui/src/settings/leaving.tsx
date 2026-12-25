// A copy of all an organization holds, and deleting it.
import { useSignal } from "@preact/signals";
import { DELETED_KEPT_DAYS, LONGEST } from "@todospace/spec";
import { ExportButton } from "../export.tsx";
import { attempt } from "../forms.ts";
import { typed, useMessage } from "../parts.tsx";
import { client, current, leaveOrganization, loadOrganizations, org } from "../session.ts";

/** A copy of everything, as a file. Offered whether or not anyone pays. */
export function Export() {
  const { say, message } = useMessage();
  return (
    <section class="panel">
      <h2>Export</h2>
      <p>Everything this organization holds, as one JSON file: tasks, attempts, notes, events, settings, spending and members. It has names and private work in it.</p>
      <ExportButton organization={org.value} say={say} />
      {message}
    </section>
  );
}

/** Deleting it, with a copy offered first. */
export function Delete() {
  const { say, message } = useMessage();
  const name = useSignal("");
  const called = current.value?.name ?? "";
  const remove = async (e: Event) => {
    e.preventDefault();
    // The list it goes back to shows it among those deleted, and until when.
    await attempt(say, async () => {
      await client.value.call("delete_organization", { organization: org.value, name: name.value.trim() });
      await loadOrganizations();
      leaveOrganization();
    });
  };
  return (
    <form class="panel" onSubmit={remove}>
      <h2>Delete this organization</h2>
      <p>
        Nobody can use it from then on, and nobody pays for it. For {String(DELETED_KEPT_DAYS)} days an owner can bring it back, from the list of organizations. After that everything it holds is erased for good. Save a copy first:
      </p>
      <ExportButton organization={org.value} say={say} />
      {message}
      <div class="fields">
        <label>
          Type its name, {called}, to delete it <input required autocomplete="off" maxLength={LONGEST.organization_name} {...typed(name)} />
        </label>
        <button disabled={name.value.trim() !== called}>Delete</button>
      </div>
    </form>
  );
}
