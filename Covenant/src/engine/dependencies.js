import { addDays, daysBetween } from './dates.js';

// graph: { [issueKey]: { dueDate, remainingDays|null, blocks: [issueKey] } }
export function downstream(startKey, upstreamFinish, graph, maxDepth = 3) {
  const out = [];
  const visited = new Set([startKey]);
  const queue = [{ key: startKey, finish: upstreamFinish, exact: true, depth: 0 }];
  while (queue.length) {
    const node = queue.shift();
    if (node.depth >= maxDepth) continue;
    for (const dep of graph[node.key]?.blocks ?? []) {
      if (visited.has(dep)) continue;            // stops cycles
      visited.add(dep);
      const d = graph[dep];
      if (!d) continue;
      const known = d.remainingDays != null && node.exact;
      const finish = known ? addDays(node.finish, d.remainingDays) : node.finish;
      const late = d.dueDate ? daysBetween(d.dueDate, finish) : null;
      out.push({
        issueKey: dep,
        kind: known ? 'delay' : 'potential_conflict',
        days: late == null ? null : Math.max(0, late),
        earliestFinish: finish,
      });
      queue.push({ key: dep, finish, exact: known, depth: node.depth + 1 });
    }
  }
  return out;
}