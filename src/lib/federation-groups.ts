export function groupByFederation<T extends { name: string; federation?: { id: string; name: string } | null }>(
  rows: T[], locale: string, unassigned: string
) {
  const compare = new Intl.Collator(locale, { sensitivity: "base", numeric: true }).compare;
  const groups = new Map<string | null, { id: string | null; name: string; rows: T[] }>();
  for (const row of rows) {
    const id = row.federation?.id ?? null;
    const group = groups.get(id) ?? { id, name: row.federation?.name ?? unassigned, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  for (const group of groups.values()) group.rows.sort((a, b) => compare(a.name, b.name));
  return [...groups.values()].sort((a, b) => Number(a.id === null) - Number(b.id === null) || compare(a.name, b.name));
}
