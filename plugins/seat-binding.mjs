import { createHash } from "node:crypto";

// Bind only to the caller metadata, never to a room name or model-supplied argument.
// The shared tunnel authenticates the workspace. This binding isolates conversations
// within that trusted client, and is valid only for the lifetime of the room.
export function conversation(meta) {
  const id = meta?.["openai/session"];
  if (typeof id !== "string" || !id.trim()) return undefined;
  const subject = meta["openai/subject"] ?? "";
  return createHash("sha256").update(JSON.stringify([subject, id])).digest("hex");
}

export function checkGuest(host, owner) {
  if (Boolean(host.owner) !== Boolean(owner)) throw new Error("Both blind seats need the same authentication mode");
  if (owner && host.owner === owner) throw new Error("Use a separate conversation for the second seat");
}

export function resolveBlind(seats, key, meta) {
  const owner = conversation(meta);
  const seat = key ? seats.get(key) : owner && [...seats.values()].find(s => s.owner === owner);
  if (!seat || (seat.owner && seat.owner !== owner)) throw new Error("No private seat for this conversation");
  return seat;
}

export function credentials(seat) {
  if (seat.owner) return { seatBound: true };
  return seat.key ? { seatBound: false, seatKey: seat.key } : {};
}
