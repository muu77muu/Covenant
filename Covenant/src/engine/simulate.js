import { downstream } from './dependencies.js';

export function simulate(option, c, graph, forecastDate, today) {
  const before = downstream(c.deliverableIssueKey, forecastDate, graph);
  const g = structuredClone(graph);
  const residual = [];
  // Callers validate that fromKey / toKey / issueKey exist in the graph (see actions/core.js)
  if (option.type === 'DECOUPLE') {            // e.g. mock endpoints for internal integration
    g[option.fromKey].blocks = (g[option.fromKey].blocks ?? []).filter((k) => k !== option.toKey);
    g.__internalStart = { dueDate: null, remainingDays: 0, blocks: [option.toKey] };
    residual.push(`Production integration of ${option.toKey} still depends on ${option.fromKey}`);
  }
  if (option.type === 'RESCHEDULE') g[option.issueKey].dueDate = option.newDate;
  const after = [
    ...downstream(c.deliverableIssueKey, forecastDate, g),
    ...(g.__internalStart ? downstream('__internalStart', today, g) : []),
  ];
  const lateDays = (xs) => xs.reduce((s, x) => s + (x.days ?? 0), 0);
  return { before, after, improved: lateDays(after) < lateDays(before), residualRisks: residual };
}