// The HashBin account that what members publish is paid from.
import { useSignal } from "@preact/signals";
import { HASHBIN_ORIGIN, KEPT_MONTHS, type ContentStoreView } from "@todospace/spec";
import { num, present, relative } from "../forms.ts";
import { type Change, KEPT, SAVED, typed } from "../parts.tsx";
import { client, org } from "../session.ts";

export function ContentStore({ store, change }: { store: ContentStoreView | null; change: Change }) {
  const key = useSignal("");
  const months = useSignal(String(store?.keep_months ?? KEPT_MONTHS.default));
  const snapshots = useSignal(store?.snapshots ?? false);
  const last = store?.last_snapshot;
  const save = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      await client.value.call("set_content_store", { organization: org.value, ...present({ key: key.value.trim(), keep_months: num(months.value), snapshots: snapshots.value }) });
      key.value = "";
      return SAVED;
    });
  };
  const stop = () =>
    change(async () => {
      await client.value.call("remove_content_store", { organization: org.value });
      return "Nothing more is published, and the key is forgotten.";
    });
  return (
    <form class="panel" onSubmit={save}>
      <h2>Where long results are published</h2>
      <p class="quiet">
        A worker whose result is too long for a report can publish it at <a href={HASHBIN_ORIGIN}>HashBin</a> and give the link. <strong>Anyone who has the link can read it, and it can't be taken back.</strong> Your HashBin account pays for it: make an API key there that may
        only write content, with a monthly spending limit. Workers can give links they made themselves without this.
      </p>
      {store && (
        <p>
          Set by {store.set_by} {relative(store.set_at, Date.now())}.
          {last && (
            <>
              {" "}
              The last <a href={last.url}>audit snapshot</a> was published {relative(last.at, Date.now())}.
            </>
          )}
          {store.snapshot_problem !== null && <> The next audit snapshot could not be published: {store.snapshot_problem}.</>}
        </p>
      )}
      <div class="fields">
        <label>
          HashBin API key <input type="password" autocomplete="off" required={store === null} {...typed(key)} placeholder={store ? KEPT : ""} />
        </label>
        <label>
          Keep each for, in months <input type="number" required min={1} max={KEPT_MONTHS.max} {...typed(months)} />
        </label>
        <label class="check">
          <input type="checkbox" checked={snapshots.value} onChange={(e) => (snapshots.value = e.currentTarget.checked)} /> Publish an audit snapshot each day: only a hash of what happened, by which an export can be checked later
        </label>
        <button>Save</button>
        {store && (
          <button type="button" class="quiet" onClick={() => void stop()}>
            Stop publishing
          </button>
        )}
      </div>
    </form>
  );
}
