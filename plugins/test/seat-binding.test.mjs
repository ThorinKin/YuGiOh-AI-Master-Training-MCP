import test from "node:test";
import assert from "node:assert/strict";
import { conversation, checkGuest, resolveBlind, credentials } from "../seat-binding.mjs";

const meta = id => ({ "openai/session": id, "openai/subject": "same-user" });
const host = { key: "host", owner: conversation(meta("a")) };
const guest = { key: "guest", owner: conversation(meta("b")) };
const seats = new Map([[host.key, host], [guest.key, guest]]);

test("two conversations on one account resume independently, without returning credentials", () => {
  checkGuest(host, guest.owner);
  assert.deepEqual(credentials(guest), { seatBound: true });
  assert.equal(resolveBlind(seats, undefined, meta("b")), guest);
  assert.equal(resolveBlind(seats, undefined, meta("a")), host);
  assert.throws(() => checkGuest(host, host.owner));
  assert.throws(() => checkGuest(host, undefined));
});

test("a missing, foreign or expired conversation cannot use a bound seat", () => {
  assert.throws(() => resolveBlind(seats, guest.key, meta("a")));
  assert.throws(() => resolveBlind(seats, guest.key));
  assert.throws(() => resolveBlind(seats, undefined, meta("c")));
  assert.throws(() => resolveBlind(seats, undefined, { ...meta("a"), "openai/subject": "other" }));
  assert.throws(() => resolveBlind(new Map(), undefined, meta("a")));
});

test("clients without session metadata still need the explicit legacy key", () => {
  const legacy = { key: "old" };
  const map = new Map([[legacy.key, legacy]]);
  assert.deepEqual(credentials(legacy), { seatBound: false, seatKey: "old" });
  assert.equal(resolveBlind(map, "old"), legacy);
  assert.throws(() => resolveBlind(map, undefined, meta("a")));
});
