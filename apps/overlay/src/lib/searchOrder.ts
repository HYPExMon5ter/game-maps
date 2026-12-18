// The order of what a search found, apart from `search.ts`, which is only loaded once the
// player searches.

/**
 * `found` with those of the same name together, where the best of them was, and the nearest
 * of them first: many places share a name, and the one close by is the one that's wanted.
 */
export function nearestOfEachName<T>(found: readonly T[], name: (it: T) => string, away: (it: T) => number): T[] {
  const named = new Map<string, { it: T; away: number }[]>()
  for (const it of found) {
    const key = name(it)
    let same = named.get(key)
    if (!same) named.set(key, (same = []))
    same.push({ it, away: away(it) })
  }
  return [...named.values()].flatMap((same) => same.sort((a, b) => a.away - b.away).map((s) => s.it))
}
