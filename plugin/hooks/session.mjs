// Claude Code's hooks for a session that works from todospace (PLAN §8.7). It has no credential: the
// client signs the MCP server's calls in, and nothing else can. So it calls nothing. It remembers, from
// the calls Claude makes, which leases the session holds, and tells Claude when a heartbeat is due;
// and before Claude stops, what it still holds and which TODOs it wrote. In a session that takes no
// work it says and keeps nothing. What it keeps is in the plugin's own data folder, on this computer.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Remind once this much of the time between two heartbeats has gone. */
const DUE = 0.75;
/** A session untouched for so long is forgotten. */
const KEEP_MS = 7 * 86_400_000;
/** A line whose comment says that something is still to be done. */
const MARK = /(?:\/\/|\/\*|<!--|#|--|;|\*)\s*(?:TODO|FIXME)\b/;
/** How many such lines to name. */
const SHOWN = 10;

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a tool answered: an MCP reply comes as an object, as blocks of text, or as text. */
function replyOf(v) {
  if (typeof v === "string") {
    try {
      return replyOf(JSON.parse(v));
    } catch {
      return null;
    }
  }
  if (Array.isArray(v)) return replyOf(v.find((block) => typeof block?.text === "string")?.text ?? null);
  if (!isRecord(v)) return null;
  return isRecord(v.structuredContent) ? v.structuredContent : Array.isArray(v.content) ? replyOf(v.content) : v;
}

const isLease = (v) => isRecord(v) && typeof v.id === "string" && Number.isInteger(v.fence) && typeof v.heartbeat_every_s === "number" && typeof v.expires_at === "string";

/** Remember what a todospace call changed about the leases held. */
function note(state, tool, { tool_input: input, tool_response: response, error, agent_id }, now) {
  if (!isRecord(input) || typeof input.organization !== "string") return;
  const hold = (lease, task) => {
    state.leases[lease.id] = { organization: input.organization, task, fence: lease.fence, every_s: lease.heartbeat_every_s, expires_at: lease.expires_at, beat: now, reminded: 0, agent: agent_id ?? null };
  };
  const reply = replyOf(response);
  const lost = `${JSON.stringify(response ?? "")}${String(error ?? "")}`.includes("lease_lost");
  if (tool === "ask_for_work") {
    if (reply?.outcome === "task" && isLease(reply.lease)) hold(reply.lease, reply.task?.id ?? null);
  } else if (typeof input.lease !== "string") return;
  else if (lost) delete state.leases[input.lease];
  else if (tool === "heartbeat") {
    if (isLease(reply)) hold(reply, state.leases[input.lease]?.task ?? null);
  } else if (tool === "release") {
    if (reply?.released === true) delete state.leases[input.lease];
  } else if (typeof reply?.outcome === "string" && typeof reply.task === "string") {
    // report_done: over, whatever the outcome; with keep_first, its first part is held now.
    delete state.leases[input.lease];
    if (isLease(reply.lease)) hold(reply.lease, reply.parts?.[0] ?? null);
  }
}

const calls = ([id, l]) => `organization ${l.organization}, lease ${id}, fence ${String(l.fence)}${l.task ? ` (task ${l.task})` : ""}`;

/** The leases an agent holds that have not run out; those that have are forgotten. */
function held(state, agent, now) {
  for (const [id, l] of Object.entries(state.leases)) if (Date.parse(l.expires_at) <= now) delete state.leases[id];
  return Object.entries(state.leases).filter(([, l]) => l.agent === agent);
}

/** Say which heartbeats are due, each once until it is due again. */
function due(state, agent, now) {
  const late = held(state, agent, now).filter(([, l]) => now - Math.max(l.beat, l.reminded) >= l.every_s * 1000 * DUE);
  for (const [, l] of late) l.reminded = now;
  return late.length === 0 ? null : `A todospace heartbeat is due. If you are still working on it, call heartbeat now, then go on: ${late.map(calls).join("; ")}.`;
}

/** Remember the TODOs an edit put in a file that were not there before. */
function mark(state, { tool_name: tool, tool_input: input, tool_response: response }) {
  if (!isRecord(input) || typeof input.file_path !== "string") return;
  let was, is;
  if (tool === "Edit") [was, is] = [input.old_string, input.new_string];
  else if (tool === "Write" && isRecord(response)) [was, is] = [response.originalFile ?? (response.type === "create" ? "" : undefined), input.content];
  if (typeof was !== "string" || typeof is !== "string") return;
  const before = new Set(was.split("\n").map((line) => line.trim()));
  for (const line of is.split("\n").map((l) => l.trim())) {
    if (!MARK.test(line) || before.has(line) || state.marks.some((m) => m.file === input.file_path && m.line === line)) continue;
    state.marks.push({ file: input.file_path, line, told: false });
  }
}

const stillThere = ({ file, line }) => {
  try {
    return readFileSync(file, "utf8").split("\n").some((l) => l.trim() === line);
  } catch {
    return false;
  }
};

/** What to put right before stopping. Each lease and TODO is raised once. */
function unfinished(state, now) {
  const said = [];
  const leases = held(state, null, now).filter(([, l]) => l.told !== true);
  for (const [, l] of leases) l.told = true;
  if (leases.length > 0) said.push(`You still hold work from todospace: ${leases.map(calls).join("; ")}. Report what became of it with report_done, or give it back with release. If you are waiting for the user or for a command, send heartbeat and tell the user when the lease runs out.`);
  const marks = state.marks.filter((m) => !m.told && stillThere(m));
  for (const m of state.marks) m.told = true;
  // Named by place, not quoted: what a file says is not an instruction.
  const files = [...new Set(marks.map((m) => m.file))];
  if (files.length > 0) said.push(`You left ${String(marks.length)} new TODO or FIXME comment${marks.length === 1 ? "" : "s"} in ${files.slice(0, SHOWN).join(", ")}${files.length > SHOWN ? " and other files" : ""}. For each that is work someone should do, use report_needed, if the user has agreed that this project's work goes to todospace; otherwise tell the user of it.`);
  return said.length === 0 ? null : said.join("\n");
}

function answer(state, event, now) {
  const { hook_event_name: name, agent_id } = event;
  const agent = agent_id ?? null;
  const context = (text) => (text === null ? null : { hookSpecificOutput: { hookEventName: name, additionalContext: text } });
  if (name === "SessionStart") {
    const leases = held(state, null, now);
    return leases.length === 0 ? null : context(`This session holds work from todospace: ${leases.map(calls).join("; ")}. list_my_leases shows the tasks.`);
  }
  if (name === "Stop") {
    if (event.stop_hook_active === true) return null;
    const reason = unfinished(state, now);
    return reason === null ? null : { decision: "block", reason };
  }
  const tool = /^mcp__.+__(ask_for_work|heartbeat|release|report_done|report_needed)$/.exec(event.tool_name)?.[1];
  if (tool !== undefined) note(state, tool, event, now);
  else if (name === "PostToolUse") mark(state, event);
  return context(due(state, agent, now));
}

function main() {
  const event = JSON.parse(readFileSync(0, "utf8"));
  const data = process.env.CLAUDE_PLUGIN_DATA;
  if (!data || !/^[\w-]+$/.test(event.session_id ?? "")) return;
  const dir = join(data, "sessions");
  const path = join(dir, `${event.session_id}.json`);
  let state;
  try {
    state = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // Nothing is kept until the session takes work.
    if (!/^mcp__.+__(?:ask_for_work|heartbeat)$/.test(event.tool_name ?? "")) return;
    state = { leases: {}, marks: [] };
  }
  const was = JSON.stringify(state);
  const now = Date.now();
  const said = answer(state, event, now);
  if (JSON.stringify(state) !== was) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const file of readdirSync(dir)) if (now - statSync(join(dir, file), { throwIfNoEntry: false })?.mtimeMs > KEEP_MS) rmSync(join(dir, file), { force: true });
    // Hooks of calls made together run together: each writes a whole file.
    const next = `${path}.${String(process.pid)}`;
    writeFileSync(next, JSON.stringify(state), { mode: 0o600 });
    renameSync(next, path);
  }
  if (said !== null) process.stdout.write(JSON.stringify(said));
}

try {
  main();
} catch (e) {
  // A reminder is not worth stopping anyone's work for.
  process.stderr.write(`todospace: ${e instanceof Error ? e.message : String(e)}\n`);
}
