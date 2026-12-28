// Every operation, from the operation list that the API itself is made from: what it does, who may call it, what it
// costs, and the fields of its input and its reply.
import { useSignal } from "@preact/signals";
import { OPERATIONS, PRICES, ROLES, acceptsDryRun, dollars, isStepUp, keysOf, rolesGive, toolOf, type Charge, type Operation } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { Table, typed } from "../parts.tsx";
import { fieldsOf, placeOf, type Field } from "./schema.ts";

const ALL: readonly Operation[] = OPERATIONS;

const AREAS: Record<Operation["tags"][number], string> = {
  account: "Your account and signing in",
  work: "Doing and reporting work",
  manage: "Seeing how it goes",
  directory: "Organizations and members",
  admin: "What owners set",
  billing: "Money",
};

const price = (sku: Charge["sku"]): string => dollars(PRICES[sku].microdollars);

function costText({ charge, free }: Operation): string {
  if (charge === undefined) return free === undefined ? "Free" : `Free: ${free}`;
  return `${price(charge.sku)} a call${charge.also ? `, and ${price(charge.also.sku)} for each ${PRICES[charge.also.sku].each}` : ""}`;
}

/** Who may call it: the scope a credential needs, and the roles that give it. */
function whoText(op: Operation): string {
  if (op.public) return "Anyone, signed in or not";
  if (op.scope === null) return "Anyone signed in";
  const { scope } = op;
  const roles = ROLES.filter((r) => rolesGive([r], scope)).join(", ");
  return `${roles}, with the scope ${scope}${isStepUp(scope) ? ", and a fresh approval each time" : ""}${op.outsiders ? "; and in a public organization anyone signed in, within limits" : ""}`;
}

/** Fields of an input or a reply, drawn once they are opened: there are thousands in all. */
function Fields({ title, fields, where }: { title: string; fields: readonly Field[]; where?: (f: Field) => string }) {
  const open = useSignal(false);
  if (fields.length === 0) return null;
  return (
    <details onToggle={(e) => (open.value = e.currentTarget.open)}>
      <summary>{title}</summary>
      {open.value && (
        <Table head={["Field", "Type", ...(where ? ["In"] : []), "About"]}>
          {fields.map((f) => (
            <tr key={f.name}>
              <td>
                <code>{f.name}</code>
                {!f.required && <small class="quiet"> optional</small>}
              </td>
              <td>{f.type}</td>
              {where && <td>{where(f)}</td>}
              <td>{f.about}</td>
            </tr>
          ))}
        </Table>
      )}
    </details>
  );
}

function One({ op }: { op: Operation }) {
  const tool = toolOf(op);
  const also = [...(op.restOnly ? ["REST only"] : ["MCP tool"]), ...(op.webmcp ? ["WebMCP tool"] : []), ...(acceptsDryRun(op) && op.readOnly !== true ? ["takes dry_run"] : [])];
  return (
    <article class="note operation" id={op.name}>
      <h4>
        <a href={`#${op.name}`}>{op.name}</a>
      </h4>
      <p>
        <code>
          {op.method} {op.path}
        </code>
      </p>
      <p>{tool.description}</p>
      <p class="quiet">
        {whoText(op)}. {costText(op)}. {also.join(", ")}.
      </p>
      <Fields title="Input" fields={fieldsOf(op.input)} where={(f) => placeOf(op, f.name)} />
      <Fields title="Reply" fields={fieldsOf(op.reply)} />
    </article>
  );
}

/** Whether an operation says all of these words, in its name, path or summary. */
const says = ({ name, path, summary }: Operation, words: readonly string[]): boolean => {
  const text = `${name} ${path} ${summary}`.toLowerCase();
  return words.every((w) => text.includes(w));
};

export function Reference() {
  const words = useSignal("");
  // A link to an operation the words leave out shows them all, or it would lead nowhere.
  useEffect(() => {
    const show = () => {
      const name = location.hash.slice(1);
      if (document.getElementById(name) === null && ALL.some((o) => o.name === name)) words.value = "";
      requestAnimationFrame(() => document.getElementById(name)?.scrollIntoView());
    };
    addEventListener("hashchange", show);
    return () => {
      removeEventListener("hashchange", show);
    };
  }, []);
  const found = ALL.filter((o) => says(o, words.value.toLowerCase().split(" ")));
  return (
    <section class="panel prose" id="operations">
      <h2>Operations</h2>
      <label class="wide">
        Find <input type="search" {...typed(words)} placeholder="a word in its name, path or summary" />
      </label>
      {found.length === 0 && <p class="quiet">No operation says that.</p>}
      {keysOf(AREAS).map((area) => {
        const here = found.filter((o) => o.tags.includes(area));
        return (
          here.length > 0 && (
            <section key={area}>
              <h3>{AREAS[area]}</h3>
              {here.map((o) => (
                <One key={o.name} op={o} />
              ))}
            </section>
          )
        );
      })}
    </section>
  );
}
