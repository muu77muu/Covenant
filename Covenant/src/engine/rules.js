const RANK = { ALLOWED: 1, CONDITIONAL: 2, UNKNOWN: 3, CONFLICT: 4 };

function holds(cond, action) {           // true | false | undefined (unknown)
  if (!cond) return true;
  const v = action[cond.field];
  if (v === undefined || v === null) return undefined;
  switch (cond.op) {
    case 'EQUALS':  return v === cond.value;
    case 'IN':      return cond.value.includes(v);
    case 'PRESENT': return Array.isArray(v) ? v.includes(cond.value) : Boolean(v);
    default:        return undefined;
  }
}

function scopeMatch(scope = {}, action) { // true | false | undefined
  let unknown = false;
  for (const [k, val] of Object.entries(scope)) {
    if (action[k] === undefined) unknown = true;
    else if (action[k] !== val) return false;
  }
  return unknown ? undefined : true;
}

function evalRule(rule, action) {
  const h = holds(rule.condition, action);
  if (h === undefined) return 'UNKNOWN';
  if (rule.effect === 'PROHIBIT') return h ? 'CONFLICT' : 'ALLOWED';
  if (rule.effect === 'REQUIRE')  return h ? 'ALLOWED' : (action.timing === 'planned' ? 'CONDITIONAL' : 'CONFLICT');
  if (rule.effect === 'ALLOW_IF') return h ? 'ALLOWED' : 'CONDITIONAL';
  return 'UNKNOWN';
}

export function evaluateAction(action, decisions) {
  const rules = decisions
    .filter((d) => d.status === 'active' && d.confirmation === 'confirmed')
    .flatMap((d) => (d.rules ?? []).map((r) => ({ ...r, decisionId: d.id, revision: d.revision })))
    .filter((r) => r.actionType === action.actionType);

  const ruleResults = [];
  for (const r of rules) {
    const s = scopeMatch(r.scope, action);
    if (s === false) continue;
    ruleResults.push({ ruleId: r.ruleId, decisionId: r.decisionId, revision: r.revision,
      effect: r.effect, result: s === undefined ? 'UNKNOWN' : evalRule(r, action) });
  }
  if (ruleResults.length === 0) return { result: 'NOT_APPLICABLE', ruleResults };

  const effects = new Set(ruleResults.map((r) => r.effect));
  if (effects.has('PROHIBIT') && effects.has('ALLOW_IF')) {
    return { result: 'UNKNOWN', reason: 'contradictory_decisions', ruleResults };
  }
  const result = ruleResults.reduce((worst, r) => (RANK[r.result] > RANK[worst] ? r.result : worst), 'ALLOWED');
  return { result, ruleResults };
}