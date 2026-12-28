import { isFinished } from '../model/task.js';
import { toDay, fromDay, addDays, weekday } from '../model/dates.js';
// Who is free when, and whether that is enough. Someone with no stated
// availability is unknown: never treated as free, busy or overloaded.
const WEEKS = 8;

// Hours a person is free from one date through another, inclusive.
export function freeHours(person, from, to) {
  if (person.free === null) return null;
  const perDay = Array(7).fill(0);
  for (const slot of person.free) perDay[slot.day] += slot.hours;
  let hours = 0;
  for (let day = toDay(from), last = Math.min(toDay(to), day + 3660); day <= last; day++) {
    const date = fromDay(day);
    if (!person.away.some(gap => gap.from <= date && date <= gap.to)) hours += perDay[weekday(date)];
  }
  return hours;
}

// model: analyzed tasks and people. Returns per-person workload by week, and warnings.
export function analyzePeople(model, byId, today, weekStart) {
  const warnings = [], warn = (task, message) => warnings.push({ severity: 'warning', line: task.source?.line ?? null, message });
  const people = new Map(model.people.map(person => [person.key, person]));
  const inherited = (task, property, empty) => { for (let at = task; at; at = byId.get(at.parent)) if (!empty(at[property])) return at[property]; return null; };
  const hasEstimateBelow = task => task.children.some(id => { const child = byId.get(id); return child.estimate !== null || hasEstimateBelow(child); });
  // Work to schedule: each unfinished task's own estimate, unless its parts have theirs.
  const work = model.tasks.filter(task => !isFinished(task) && task.state !== 'cancelled').map(task => ({ task,
    who: (inherited(task, 'assignees', list => !list.length) ?? []).filter(name => people.has(name)),
    due: inherited(task, 'due', value => !value), hours: task.estimate !== null && !hasEstimateBelow(task) ? task.estimate : 0 }));

  for (const { task, who, due } of work) {
    const start = task.start && task.start > today ? task.start : today;
    for (const name of task.needs) {
      const able = model.people.filter(person => person.can.includes(name));
      if (!able.length || model.tasks.some(other => other.status === 'done' && other.gives.includes(name))) continue;
      if (who.length && !who.some(key => people.get(key).can.includes(name))) warn(task, `“${task.title}” needs ${name}, which ${who.map(key => `@${key}`).join(' and ')} cannot do (${able.map(person => `@${person.key}`).join(', ')} can).`);
      else if (!who.length && due && due >= start && able.every(person => freeHours(person, start, due) === 0)) warn(task, `Nobody who can do ${name} is free before “${task.title}” is due.`);
    }
    if (task.assignees.length && due && due >= start) for (const key of who) if (freeHours(people.get(key), start, due) === 0) warn(task, `@${key} is not free before “${task.title}” is due.`);
  }

  const weekFrom = addDays(today, -((weekday(today) + (weekStart === 0 ? 1 : 0)) % 7));
  const weeks = Array.from({ length: WEEKS }, (_, index) => ({ from: addDays(weekFrom, index * 7), to: addDays(weekFrom, index * 7 + 6) }));
  const workload = model.people.map(person => {
    const mine = work.filter(item => item.hours && item.who.includes(person.key)).map(item => ({ ...item, hours: item.hours / item.who.length }));
    const dated = mine.filter(item => item.due).sort((a, b) => a.due < b.due ? -1 : a.due > b.due ? 1 : 0);
    let total = 0;
    for (const item of dated) {
      total += item.hours;
      const free = item.due < today ? null : freeHours(person, today, item.due);
      // No free time at all was reported above.
      if (free !== null && free > 0 && total > free + 1e-9) { warn(item.task, `@${person.key} has ${round(total)} h of work due by ${item.due} but only ${round(free)} h free.`); break; }
    }
    return { person: person.key, known: person.free !== null, undated: sum(mine.filter(item => !item.due)), later: sum(dated.filter(item => item.due > weeks.at(-1).to)),
      weeks: weeks.map((week, index) => ({ ...week, free: freeHours(person, week.from < today ? today : week.from, week.to), work: sum(dated.filter(item => item.due <= week.to && (index === 0 || item.due >= week.from))) })) };
  });
  return { workload, warnings, unassigned: work.filter(item => !item.who.length && !item.task.children.length).length };
}
const sum = list => list.reduce((total, item) => total + item.hours, 0), round = hours => Math.round(hours * 10) / 10;
