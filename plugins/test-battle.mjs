import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDuel } from "../backend/seat/duel.mjs";

const id = randomUUID().slice(0, 8);
const room = "TIME0,LP1000#" + id.slice(0, 5);
const deck = new URL("./test/normal.ydk", import.meta.url);
const players = [];
const finished = Promise.withResolvers();
const timer = setTimeout(() => finished.reject(new Error("Battle timeout")), 90000);
const results = new Map();
const seen = new Set();
let attacks = 0;
let turns = 0;
let summoned = false;
function handle(index, state) {
  const player = players[index];
  if (state.error) throw new Error(state.error);
  if (state.result) {
    results.set(index, state.result);
    if (results.size === 2) finished.resolve();
    return;
  }
  if (state.bothReady && player.host) player.start();
  const prompt = state.prompt;
  if (!prompt) return;
  const board = player.snapshot();
  if (board) {
    const { self, opponent } = board;
    assert.equal(self.hand.length, state.hand.length);
    assert.ok(self.hand.every(c => c.code));
    assert.equal(self.deck.remaining.reduce((n, c) => n + c.copies, 0), self.deck.count);
    assert.equal(self.deck.count + self.handCount + self.grave.length + self.monsters.filter(Boolean).length, player.deck.main.length);
    assert.equal(opponent.deck.remaining, undefined);
    assert.equal(opponent.hand, undefined);
    for (const card of opponent.monsters) {
      if (card?.position === "SET_DEF") assert.equal(card.code, undefined);
    }
  }
  seen.add(prompt.kind);
  const choose = action => prompt.actions.find(a => a.action === action);
  let action;
  switch (prompt.kind) {
    case "hand": action = prompt.actions[index]; break;
    case "turn": action = choose("first"); break;
    case "place": action = choose("PLACE"); break;
    case "main":
      if (state.player === 0 && turns === 0) {
        turns++;
        action = choose("MSET");
      } else if (state.player === 0) action = choose("TO_EP");
      else if (!summoned) {
        summoned = true;
        action = choose("SUMMON");
      } else action = choose("TO_BP") ?? choose("TO_EP");
      break;
    case "battle":
      action = choose("ATTACK") ?? choose("TO_EP");
      if (action.action === "ATTACK") attacks++;
      break;
    case "card": action = choose("SELECT"); break;
    case "chain": action = choose("PASS"); break;
    default: throw new Error("Unexpected prompt " + prompt.kind);
  }
  assert.ok(action);

  player.act(prompt.id, action.id);
}
try {
  for (const index of [0, 1]) {
    players.push(await openDuel("ws://127.0.0.1:7977", "B" + id + index, room, deck, state => {
      try { handle(index, state); } catch (error) { finished.reject(error); }
    }));
  }
  await finished.promise;
  assert.ok(attacks > 0 && seen.has("card"));
  assert.deepEqual([...results.values()].sort(), ["loss", "win"]);
  assert.deepEqual(players[0].state.lp, players[1].state.lp);
  assert.ok(players[0].state.lp.includes(0));
  console.log("Battle complete", { attacks, prompts: [...seen], lp: players[0].state.lp });
} finally {
  clearTimeout(timer);
  for (const player of players) player.socket.close();
}
