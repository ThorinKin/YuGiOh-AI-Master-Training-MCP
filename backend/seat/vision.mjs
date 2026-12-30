import { randomUUID } from "node:crypto";

// Each seat keeps a bounded history. A cursor from another room always gets a new snapshot.
function gravePatch(before, after) {
  const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  let start = 0;
  while (start < before.length && start < after.length && equal(before[start], after[start])) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start &&
         equal(before[before.length - end - 1], after[after.length - end - 1])) end++;
  return { start, deleteCount: before.length - start - end, insert: after.slice(start, after.length - end) };
}

export function createVision() {
  const id = randomUUID();
  const frames = new Map();
  let version = 0;
  let last;

  return function vision(board, since, state = {}, compact = false) {
    if (!board) return {};
    const { lp, turnPlayer, phase } = state;
    const current = { ...board, lp: lp?.slice(), turnPlayer, phase };
    const serialized = JSON.stringify(current);
    if (serialized !== last) {
      last = serialized;
      frames.set(id + ":" + ++version, current);
      if (frames.size > 16) frames.delete(frames.keys().next().value);
    }
    const cursor = id + ":" + version;
    const previous = frames.get(since);
    if (!previous) return { cursor, board: current };
    const changes = {};
    for (const [key, value] of Object.entries(current)) {
      if (key === "self" || key === "opponent") {
        const zones = Object.fromEntries(Object.entries(value).filter(([zone, data]) =>
          JSON.stringify(data) !== JSON.stringify(previous[key][zone])));
        if (compact && zones.grave && previous[key].grave) {
          const patch = gravePatch(previous[key].grave, zones.grave);
          if (JSON.stringify(patch).length < JSON.stringify(zones.grave).length) {
            delete zones.grave;
            zones.gravePatch = patch;
          }
        }
        for (const zone of ["deck", "extra"]) {
          if (!zones[zone]?.remaining || !previous[key][zone].remaining) continue;
          const before = new Map(previous[key][zone].remaining.map(c => [c.code, c.copies]));
          const after = new Map(zones[zone].remaining.map(c => [c.code, c.copies]));
          const codes = new Set([...before.keys(), ...after.keys()]);
          const copies = [...codes].filter(code => before.get(code) !== after.get(code))
            .map(code => ({ code, copies: after.get(code) ?? 0 }));
          const { remaining, ...pile } = zones[zone];
          zones[zone] = { ...pile, changedCopies: copies };
        }
        for (const zone of Object.keys(previous[key])) {
          if (!(zone in value)) zones[zone] = null;
        }
        if (Object.keys(zones).length) changes[key] = zones;
      } else if (JSON.stringify(value) !== JSON.stringify(previous[key])) changes[key] = value;
    }
    return { cursor, changes };
  };
}
