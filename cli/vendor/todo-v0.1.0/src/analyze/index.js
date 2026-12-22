import { isFinished } from '../model/task.js';
import { addDays } from '../model/dates.js';
import { analyzePeople } from './people.js';
import { findCycles } from './cycles.js';
// Adds what follows from the model: each task's children, progress, state and
// what it is waiting for. Never changes what the source says.
//
// state: done | cancelled | blocked | later | active | ready
// blockers: [{ kind: 'task' | 'capability' | 'gap' | 'parts' | 'question', id?, capability?, until? }]
export function analyze(model, today, weekStart = 1) {
  const tasks = model.tasks.map(task => ({ ...task, children: [], blockers: [], overdue: false, progress: null, state: 'ready' }));
  const byId = new Map(tasks.map(task => [task.id, task])), diagnostics = [...model.diagnostics];
  const report = (severity, task, message) => diagnostics.push({ severity, line: task.source?.line ?? null, message });
  for (const task of tasks) if (task.parent) byId.get(task.parent)?.children.push(task.id);
  const ancestors = task => { const list = []; for (let at = byId.get(task.parent); at; at = byId.get(at.parent)) list.push(at); return list; };

  // Capabilities: who or what provides each one.
  const skills = new Set(model.people.flatMap(person => person.can)), givers = new Map();
  for (const task of tasks) for (const name of task.gives) (givers.get(name) ?? givers.set(name, []).get(name)).push(task);
  const knowsCapabilities = model.people.length > 0 || givers.size > 0;

  const own = new Map(); // a task's own blockers, which its parts inherit
  for (const task of tasks) {
    const list = [];
    for (const { id, type, lag } of task.dependsOn) {
      const other = byId.get(id);
      if (type === 'FF' || type === 'SF') continue; // constrains finishing, not starting
      if (type === 'SS') { if (!isFinished(other) && other.status !== 'active') list.push({ kind: 'task', id }); continue; }
      if (!isFinished(other)) list.push({ kind: 'task', id });
      else if (lag > 0 && other.done && addDays(other.done, lag) > today) list.push({ kind: 'task', id, until: addDays(other.done, lag) });
    }
    for (const name of task.needs) {
      if (skills.has(name)) continue;
      const others = (givers.get(name) ?? []).filter(other => other !== task && other.status !== 'cancelled');
      if (others.some(other => other.status === 'done')) continue;
      if (others.length) for (const other of others) list.push({ kind: 'capability', id: other.id, capability: name });
      else if (knowsCapabilities) { list.push({ kind: 'gap', capability: name }); if (!isFinished(task)) report('warning', task, `Nobody and nothing provides “${name}”.`); }
    }
    own.set(task, list);
  }
  for (const task of tasks) {
    const above = ancestors(task);
    const finished = isFinished(task) || above.some(item => item.status === 'cancelled');
    if (finished) { task.state = task.status === 'done' ? 'done' : 'cancelled'; continue; }
    const seen = new Set();
    for (const blocker of [task, ...above].flatMap(item => own.get(item))) {
      const key = `${blocker.kind} ${blocker.id} ${blocker.capability}`;
      if (!seen.has(key)) { seen.add(key); task.blockers.push(blocker); }
    }
    if (task.waitsForParts) for (const id of task.children) if (!isFinished(byId.get(id))) task.blockers.push({ kind: 'parts', id });
    if (task.status === 'question') task.blockers.push({ kind: 'question' });
    const start = [task, ...above].map(item => item.start).filter(Boolean).sort().at(-1);
    task.state = task.blockers.length ? 'blocked' : task.status === 'active' ? 'active' : start && start > today ? 'later' : 'ready';
    task.overdue = Boolean(task.due && task.due < today);
  }
  // Progress counts leaf tasks, ignoring cancelled ones.
  const leaves = task => task.children.length ? task.children.flatMap(id => leaves(byId.get(id))) : [task];
  const count = list => { const live = list.filter(task => task.state !== 'cancelled'); return { done: live.filter(task => task.state === 'done').length, total: live.length }; };
  for (const task of tasks) {
    if (task.children.length) task.progress = count(leaves(task));
    const open = task.children.map(id => byId.get(id)).filter(child => !isFinished(child)).length;
    if (task.status === 'done' && open) report('warning', task, `“${task.title}” is done but ${open === 1 ? 'one of its parts is' : `${open} of its parts are`} not.`);
    if (task.done && task.status !== 'done') report('warning', task, `“${task.title}” has a completion date but is not done.`);
    if (task.start && task.due && task.start > task.due) report('warning', task, `“${task.title}” starts after it is due.`);
  }
  for (const cycle of findCycles(tasks, byId, ancestors)) report('error', byId.get(cycle[0]), `These tasks wait for each other: ${[...cycle, cycle[0]].map(id => byId.get(id).title).join(' → ')}.`);
  const { workload, unassigned, warnings } = analyzePeople({ ...model, tasks }, byId, today, weekStart);
  diagnostics.push(...warnings);
  diagnostics.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
  return { ...model, tasks, diagnostics, workload, unassigned, progress: count(tasks.filter(task => !task.parent).flatMap(leaves)) };
}
