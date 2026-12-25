// Who has asked for work, and how it went: list_workers as a panel of the manager page.
import type { ReplyOf } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { attempt, pagesOf, present, relative } from "./forms.ts";
import { Table, useList, useMessage } from "./parts.tsx";
import { client, org } from "./session.ts";

/** Everyone who has asked for work, for those who may see the record. */
export function Workers() {
  const workers = useList<ReplyOf<"list_workers">["workers"][number]>();
  const { say, message } = useMessage();
  const from = async (after?: string) => {
    const reply = await client.value.call("list_workers", { organization: org.value, ...present({ after }) });
    return { items: reply.workers, next: reply.next };
  };
  useEffect(() => {
    void attempt(say, () => workers.show(pagesOf(from)));
  }, []);
  const now = Date.now();
  return (
    <section class="panel">
      <h2>Workers</h2>
      {message}
      {workers.items.value.length === 0 ? (
        <p class="quiet">Nobody has asked for work yet.</p>
      ) : (
        <Table head={["Worker", "Last asked", "Offers", "Holds", "Done", "Failed", "Expired"]}>
          {workers.items.value.map((w) => (
            <tr key={w.worker}>
              <td>{w.worker}</td>
              <td>{relative(w.asked_at, now)}</td>
              <td>{w.said.capabilities?.join(", ")}</td>
              <td>{w.holding}</td>
              <td>{w.attempts.done + w.attempts.decomposed}</td>
              <td>{w.attempts.failed}</td>
              <td>{w.attempts.expired}</td>
            </tr>
          ))}
        </Table>
      )}
      {workers.more}
    </section>
  );
}
