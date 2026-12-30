import assert from "node:assert/strict";
import test from "node:test";
import * as wire from "ygopro-msg-encode";
import { createBoard } from "../../backend/seat/board.mjs";
import { createVision } from "../../backend/seat/vision.mjs";
import { lookupCard } from "../../backend/seat/cards.mjs";

const dragon = 89631139, magician = 46986414;
const at = (controller, location, sequence, position = 8) => ({ controller, location, sequence, position });
function fixture(playerType = 0) {
  const info = { deckCount: 3, extraCount: 1 };
  const start = new wire.YGOProMsgStart().fromPartial({ playerType, player0: info, player1: info });
  const board = createBoard(start, { main: [dragon, magician, dragon], extra: [93920745] });
  function send(type, data) {
    board.receive(new wire["YGOProMsg" + type]().fromPartial(data).toPayload());
  }
  const move = (code, previous, current) => send("Move", { code, previous, current, reason: 0 });
  return { board, send, move };
}

test("opening snapshots and card lookups tolerate 64-bit archetype masks", () => {
  const codes = [37279096, 8512558, 48486809, 55088578];
  const info = { deckCount: codes.length, extraCount: 0 };
  const board = createBoard({ playerNumber: 0, player0: info, player1: info }, { main: codes, extra: [] });
  const { board: snapshot } = createVision()(board.snapshot());
  const remaining = snapshot.self.deck.remaining;
  assert.equal(remaining.length, codes.length);
  for (const card of remaining) {
    assert.ok(card.name);
    assert.equal(lookupCard(card.code)[0].name, card.name);
    assert.ok(lookupCard(card.name).some(match => match.code === card.code));
  }
  assert.doesNotThrow(() => JSON.stringify(snapshot));
});

test("own inventory uses counts, not file order, and reveals only known deck positions", () => {
  const { board, send, move } = fixture(1);
  const opening = board.snapshot();
  assert.equal(opening.self.deck.known, undefined);
  assert.equal(opening.opponent.deck.remaining, undefined);
  send("Draw", { player: 1, count: 1, cards: [dragon] });
  send("ConfirmDeckTop", { player: 1, count: 1, cards: [{ ...at(1, 1, 1), code: magician }] });
  assert.equal(board.snapshot().self.deck.known[0].fromTop, 1);
  send("ShuffleDeck", { player: 1 });
  assert.equal(board.snapshot().self.deck.known, undefined);
  move(magician, at(1, 1, 0), at(1, 32, 0));
  const view = board.snapshot().self;
  assert.equal(view.deck.count, 1);
  assert.deepEqual(view.deck.remaining.map(c => [c.code, c.copies]), [[dragon, 1]]);
  assert.equal(view.banished[0].code, magician);
  assert.equal(view.banished[0].position, "FACE_DOWN");
});

test("redacted occupied slots are different from empty slots, shuffle invalidates known hand", () => {
  const { board, send, move } = fixture();
  send("Draw", { player: 1, count: 2, cards: [0, 0] });
  send("ConfirmCards", { player: 1, skipPanel: 0, count: 1, cards: [{ ...at(1, 2, 0), code: magician }] });
  assert.equal(board.snapshot().opponent.knownHand[0].code, magician);
  send("ShuffleHand", { player: 1, count: 2, cards: [0, 0] });
  assert.equal(board.snapshot().opponent.knownHand, undefined);
  move(0, at(1, 2, 1), at(1, 4, 0));
  board.receive(Buffer.from("06010410000000000000000000000000000000" + "04000000".repeat(6), "hex"));
  const { opponent } = board.snapshot();
  assert.equal(opponent.handCount, 1);
  assert.deepEqual(opponent.monsters[0], { position: "SET_DEF" });
  assert.equal(opponent.monsters[1], null);
  assert.equal(opponent.hand, undefined);
  assert.equal(opponent.extra.remaining, undefined);
});

test("both shared zones can be controlled by one player, and a card retains owner after control changes", () => {
  const { board, send, move } = fixture(1);
  move(dragon, at(1, 1, 2), at(1, 4, 5, 1));
  move(magician, at(0, 1, 2), at(0, 4, 0, 1));
  send("UpdateCard", { ...at(0, 4, 0), card: { ...at(0, 4, 0, 1), code: magician, owner: 0, flags: 0x40003 } });
  move(magician, at(0, 4, 0, 1), at(1, 4, 6, 1));
  const view = board.snapshot();
  assert.deepEqual(view.extraZones.map(c => c.controller), [1, 1]);
  assert.equal(view.extraZones[1].owner, 0);
  assert.equal(view.opponent.monsters[0], null);
  assert.equal(view.self.monsters.length, 5);
});

test("field card, materials, counters and chain resolution are reflected in the board", () => {
  const { board, send, move } = fixture();
  move(magician, at(0, 1, 2), at(0, 4, 2, 1));
  move(dragon, at(0, 1, 1), at(0, 128, 2, 0));
  send("AddCounter", { ...at(0, 4, 2), counterType: 1, count: 2 });
  move(0, at(0, 0, 0), at(0, 8, 5, 1));
  send("Chaining", { ...at(0, 4, 2), subsequence: 1, code: magician, chainCardLocation: at(0, 4, 2), desc: 0, chainCount: 1 });
  send("ChainSolving", { chainCount: 1 });
  const view = board.snapshot();
  assert.equal(view.self.field.position, "FACE_UP");
  assert.equal(view.self.monsters[2].materials[0].code, dragon);
  assert.equal(view.self.monsters[2].counters[0].count, 2);
  assert.equal(view.chain[0].status, "resolving");
  send("ChainSolved", { chainCount: 1 });
  send("ChainEnd", {});
  assert.equal(board.snapshot().chain.length, 0);
  assert.equal(board.snapshot().recentChains[0].links[0].status, "resolved");
});

test("delta replaces changed zones only, with absolute inventory counts and fallback on stale cursor", () => {
  const { board, send } = fixture();
  const vision = createVision();
  const first = vision(board.snapshot());
  send("Draw", { player: 0, count: 1, cards: [magician] });
  const next = vision(board.snapshot(), first.cursor);
  assert.equal(next.changes.opponent, undefined);
  assert.deepEqual(next.changes.self.deck.changedCopies, [{ code: magician, copies: 0 }]);
  assert.equal(next.changes.self.deck.remaining, undefined);
  assert.deepEqual(vision(board.snapshot(), next.cursor).changes, {});
  assert.ok(createVision()(board.snapshot(), next.cursor).board);
});

test("unknown removal never produces a falsely exact remaining list", () => {
  const { board, move } = fixture();
  move(0, at(0, 1, 1), at(0, 32, 0));
  assert.equal(board.snapshot().self.deck.uncertain, true);
  assert.equal(board.snapshot().self.deck.remaining, undefined);
});

test("extra shuffle keeps the public pendulum suffix without duplicating it", () => {
  const { board, send, move } = fixture();
  move(magician, at(1, 1, 2), at(1, 64, 1, 1));
  send("ShuffleExtra", { player: 1, count: 2, cards: [0, 0] });
  const extra = board.snapshot().opponent.extra;
  assert.equal(extra.count, 2);
  assert.deepEqual(extra.known.map(c => c.code), [magician]);
});

test("an opponent's redacted single-card update keeps the position but not hidden stats", () => {
  const { board, move, send } = fixture();
  move(0, at(1, 1, 2), at(1, 8, 0));
  send("UpdateCard", { ...at(1, 8, 0), card: { ...at(1, 8, 0), flags: 3, code: 0 } });
  assert.deepEqual(board.snapshot().opponent.spells[0], { position: "FACE_DOWN", owner: 1 });
  move(0, at(1, 8, 0), at(1, 32, 0));
  assert.equal(board.snapshot().opponent.banished[0].code, undefined);
});

test("deck sorting applies the chosen order to zero-code position refreshes", () => {
  const { board, move, send } = fixture();
  send("ConfirmDeckTop", { player: 0, count: 2, cards: [
    { ...at(0, 1, 2), code: dragon }, { ...at(0, 1, 1), code: magician }
  ] });
  board.sortedDeck([{ card: dragon, player: 0, zone: 1 }, { card: magician, player: 0, zone: 1 }], [1, 0]);
  for (const slot of [2, 1]) move(0, at(0, 1, slot), at(0, 1, slot));
  assert.deepEqual(board.snapshot().self.deck.known.map(c => c.code), [magician, dragon]);
  assert.equal(board.snapshot().self.deck.count, 3);
  move(0, at(0, 1, 2), at(0, 1, 2));
  assert.deepEqual(board.snapshot().self.deck.known.map(c => c.code), [dragon]);
});

test("separate referee target packets preserve all targets on each chain link", () => {
  const { board, send } = fixture();
  for (const [code, packets, expected] of [
    [53417695, ["530100040101", "530100040501"], [[0, 4, 1], [0, 4, 5]]],
    [67803035, ["530100100c05", "530100100b05", "530100100705"], [[0, 16, 12], [0, 16, 11], [0, 16, 7]]]
  ]) {
    send("Chaining", { ...at(0, 8, 2), code, chainCardLocation: at(0, 8, 2), desc: 0, chainCount: 1 });
    for (const packet of packets) board.receive(Buffer.from(packet, "hex"));
    assert.deepEqual(board.lastChainLink.targets, expected);
    send("ChainEnd", {});
    assert.deepEqual(board.snapshot().recentChains.at(-1).links[0].targets, expected);
  }
});

test("compact grave patches reconstruct ordered duplicates and preserve legacy snapshots", () => {
  const { board, move } = fixture();
  const vision = createVision();
  for (let i = 0; i < 3; i++) move(dragon, at(1, 1, 0), at(1, 16, i, 1));
  const first = vision(board.snapshot());
  move(magician, at(1, 1, 0), at(1, 16, 3, 1));
  const next = vision(board.snapshot(), first.cursor, {}, true);
  const { start, deleteCount, insert } = next.changes.opponent.gravePatch;
  const copy = first.board.opponent.grave.slice();
  copy.splice(start, deleteCount, ...insert);
  assert.deepEqual(copy, board.snapshot().opponent.grave);
  assert.deepEqual(vision(board.snapshot(), first.cursor).changes.opponent.grave, copy);
  assert.equal(board.publicCodeAt(1, 16, 3), magician);
  assert.equal(board.publicCodeAt(1, 2, 0), undefined);
});
