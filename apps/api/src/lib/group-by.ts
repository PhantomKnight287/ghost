// ponytail: Map.groupBy once the compile target reaches ES2024.
export function groupBy<T, K>(items: readonly T[], by: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = by(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
