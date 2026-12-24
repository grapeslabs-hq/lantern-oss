// The bounded in-memory map of where to go after signing in. A map that is full must never be cleared as a whole, so it
// makes room by dropping expired entries first, then the oldest (a Map keeps insertion order).

/** Makes room for one more entry in `map` (at most `max` entries); `expired(value)` says whether an entry is over. */
export function makeRoom(map, max, expired) {
  if (map.size < max) return
  for (const [k, v] of map) if (expired(v)) map.delete(k)
  for (const k of map.keys()) { if (map.size < max) break; map.delete(k) }
}
