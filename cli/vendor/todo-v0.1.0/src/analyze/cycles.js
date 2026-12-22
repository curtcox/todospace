// Groups of tasks that can never start because each waits for another. A task
// waits for its dependencies, for those of the tasks it is part of, and (to
// finish) for its own parts. Returns one loop of ids per group.
export function findCycles(tasks, byId, ancestors) {
  const next = new Map(tasks.map(task => [task.id, [...new Set([
    ...[task, ...ancestors(task)].flatMap(item => item.dependsOn.map(dep => dep.id)), ...task.children])]]));
  // Tarjan's strongly connected components, iterative so long chains cannot overflow.
  const index = new Map(), low = new Map(), onStack = new Set(), stack = [], groups = [];
  for (const { id: root } of tasks) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    while (work.length) {
      const frame = work.at(-1), [id] = frame;
      if (frame[1] === 0) { index.set(id, index.size); low.set(id, index.get(id)); stack.push(id); onStack.add(id); }
      const edges = next.get(id);
      let pushed = false;
      while (frame[1] < edges.length) {
        const to = edges[frame[1]++];
        if (!index.has(to)) { work.push([to, 0]); pushed = true; break; }
        if (onStack.has(to)) low.set(id, Math.min(low.get(id), index.get(to)));
      }
      if (pushed) continue;
      work.pop();
      if (work.length) { const up = work.at(-1)[0]; low.set(up, Math.min(low.get(up), low.get(id))); }
      if (low.get(id) === index.get(id)) {
        const group = [];
        for (;;) { const at = stack.pop(); onStack.delete(at); group.push(at); if (at === id) break; }
        if (group.length > 1 || edges.includes(id)) groups.push(group);
      }
    }
  }
  return groups.map(group => loop(group, next));
}
// The shortest loop from the group's first task (in source order) back to itself.
function loop(group, next) {
  const members = new Set(group), start = [...group].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))[0];
  const from = new Map(), queue = [start];
  while (queue.length) {
    const at = queue.shift();
    for (const to of next.get(at)) {
      if (to === start) { const path = []; for (let step = at; step !== start; step = from.get(step)) path.unshift(step); return [start, ...path]; }
      if (members.has(to) && !from.has(to)) { from.set(to, at); queue.push(to); }
    }
  }
  return [start];
}
