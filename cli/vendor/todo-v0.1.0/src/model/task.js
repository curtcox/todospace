// Turns a parser's raw output into the task model every view draws: ids
// assigned, parents and dependencies resolved, problems collected. Plain data.
export const emptyTask = () => ({ key: null, parent: null, title: '', notes: '', status: 'open', section: null,
  created: null, start: null, due: null, done: null, priority: null, estimate: null, recurrence: null,
  after: [], needs: [], gives: [], assignees: [], tags: [], images: [], waitsForParts: false, source: null });
export const emptyPerson = () => ({ key: null, title: '', can: [], free: null, away: [], images: [], source: null });

export const isFinished = task => task.status === 'done' || task.status === 'cancelled';

// raw: { title, sections, tasks, people, diagnostics }. A raw task's `parent` is
// an index into tasks; `after` entries name other tasks by key, or by index.
export function finishModel(raw) {
  const diagnostics = [...raw.diagnostics ?? []], keys = new Map();
  const tasks = raw.tasks.map((task, index) => ({ ...task, id: `t${index}`, parent: task.parent === null ? null : `t${task.parent}` }));
  const problem = (severity, item, message) => diagnostics.push({ severity, line: item.source?.line ?? null, message });
  for (const task of tasks) if (task.key !== null) {
    if (keys.has(task.key)) problem('error', task, `The name “${task.key}” is already used on line ${keys.get(task.key).source?.line}.`);
    else keys.set(task.key, task);
  }
  const people = [], names = new Set();
  for (const person of raw.people ?? []) {
    if (names.has(person.key)) { problem('error', person, `“@${person.key}” is declared twice.`); continue; }
    names.add(person.key); people.push({ ...person, id: `p${people.length}` });
  }
  for (const task of tasks) {
    // Some formats name a parent instead of nesting under it.
    if (task.parentKey) {
      const parent = keys.get(task.parentKey);
      if (!parent) problem('warning', task, `No task is named “${task.parentKey}”.`);
      else if (!isWithin(tasks, parent, task)) task.parent = parent.id;
      else problem('error', task, `“${task.title}” cannot be part of itself.`);
    }
    delete task.parentKey;
  }
  for (const task of tasks) {
    task.dependsOn = [];
    for (const { key, index, type = 'FS', lag = 0 } of task.after) {
      const target = index === undefined ? keys.get(key) : tasks[index];
      if (!target) problem('warning', task, `No task is named “${key}”.`);
      else if (!task.dependsOn.some(item => item.id === target.id && item.type === type)) task.dependsOn.push({ id: target.id, type, lag });
    }
    delete task.after;
    if (people.length) for (const name of task.assignees) if (!names.has(name)) problem('info', task, `“@${name}” is not declared as a person.`);
  }
  return { title: raw.title || null, sections: raw.sections ?? [], tasks, people, diagnostics };
}
// Is `task` the same as, or inside, `ancestor`?
function isWithin(tasks, task, ancestor) {
  const byId = new Map(tasks.map(item => [item.id, item]));
  for (let at = task, steps = 0; at && steps <= tasks.length; at = byId.get(at.parent), steps++) if (at.id === ancestor.id) return true;
  return false;
}
