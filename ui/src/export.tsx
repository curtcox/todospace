// Saving a copy of everything an organization holds (docs/export.md): from its settings, and from the
// list of organizations while a deleted one can still be brought back.
import { useSignal } from "@preact/signals";
import { JSON_MEDIA_TYPE, readExport } from "@todospace/spec";
import { attempt, type Say } from "./forms.ts";
import { client } from "./session.ts";

export function ExportButton({ organization, say }: { organization: string; say: Say }) {
  const busy = useSignal(false);
  const save = async () => {
    busy.value = true;
    await attempt(say, async () => {
      const whole = await readExport(client.value, organization, (items) => {
        say(`Reading: ${String(items)} items so far.`);
      });
      const url = URL.createObjectURL(new Blob([JSON.stringify(whole, null, 2)], { type: JSON_MEDIA_TYPE }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${whole.organization.id}-${whole.at.slice(0, 10)}.json`;
      link.click();
      // Later, since a browser may start to read it only after the click.
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000);
      say(`Saved as ${link.download}.`);
    });
    busy.value = false;
  };
  return (
    <button type="button" disabled={busy.value} onClick={() => void save()}>
      Export
    </button>
  );
}
