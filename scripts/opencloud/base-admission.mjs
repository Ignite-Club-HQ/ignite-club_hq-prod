// Only the base group may change acceptance. Membership, endpoints and budgets stay fixed.
export function basePlan(page, config, heap, cycles) {
  const base = page.groups.find(g => g.id === 'base');
  const reserve = page.groups.find(g => g.id === 'g2');
  if (config.environment !== 'opencloud-prod' || page.groups.length !== 2 ||
      page.next_cursor.length || !base || !reserve || reserve.accepting ||
      page.groups.some(g => g.target_alias !== config.environment) ||
      base.min_cycles !== 0n || base.heap_budget_bytes !== BigInt(config.groups[0].heapBudgetBytes) ||
      base.max_clubs !== config.groups[0].maxClubs)
    throw Error('Unexpected production group policy');
  if (cycles === null || cycles < 0n || heap <= 0n ||
      heap * 100n >= base.heap_budget_bytes * 80n ||
      base.assigned_clubs * 100 >= base.max_clubs * 80)
    throw Error('Insufficient base group capacity');
  return {...base, accepting: true};
}
