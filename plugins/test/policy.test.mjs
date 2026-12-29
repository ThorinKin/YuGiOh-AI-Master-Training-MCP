import assert from "node:assert/strict";
import test from "node:test";
import * as wire from "ygopro-msg-encode";
import { automaticChoice, beginPolicy, trackPolicy } from "../../backend/seat/policy.mjs";
import { decodePrompt } from "../../backend/seat/prompts.mjs";
import { createVision } from "../../backend/seat/vision.mjs";
import { createBoard } from "../../backend/seat/board.mjs";

const card = 69248256, effect = 1107972097;
const location = { controller: 0, location: 4, sequence: 2, position: 1 };
const chain = { ...location, code: card, desc: effect, forced: 0, edesc: 0, subsequence: 0 };
const message = (type, data) => new wire["YGOProMsg" + type]().fromPartial(data).toPayload();
function chainPrompt(chains = [chain], specialCount = 1) {
  return decodePrompt(message("SelectChain", {
    player: 0, chains, count: chains.length, specialCount, hint0: 0x1000, hint1: 0
  }), 0).prompt;
}

test("smart mode respects timing, forced effects and extra candidates", () => {
  const prompt = chainPrompt([chain], 0);
  assert.deepEqual(prompt.timing, { self: 4096, opponent: 0 });
  assert.equal(automaticChoice(prompt, "smart"), undefined);
  prompt.timing.self = 0;
  assert.equal(automaticChoice(prompt, "smart").index, 1);
  assert.equal(automaticChoice(prompt, "all"), undefined);
  prompt.actions[0].effect = 0;
  assert.equal(automaticChoice(prompt, "smart").index, 1);
  assert.equal(automaticChoice(chainPrompt([chain, chain], 0), "smart"), undefined);
  assert.equal(automaticChoice(chainPrompt([{ ...chain, forced: 1 }]), "smart").index, 0);
  assert.equal(automaticChoice(chainPrompt([chain, { ...chain, forced: 1 }]), "smart"), undefined);
});

test("direct attack permission requires the actual attack and ends on changes", () => {
  const attack = { action: "ATTACK", direct: 1, zone: 4, slot: 2 };
  const policy = beginPolicy({ actions: [attack] }, 0, { type: "attackPass", card, effect });
  const prompt = chainPrompt();
  assert.equal(automaticChoice(prompt, "all", policy, undefined, 0), undefined);
  const body = message("Attack", { attacker: location, defender: {
    controller: 0, location: 0, sequence: 0, position: 0
  } });
  const active = trackPolicy(policy, body, 0);
  assert.equal(automaticChoice(prompt, "all", active, undefined, 0).index, 1);
  assert.equal(automaticChoice(chainPrompt([chain, chain]), "all", active, undefined, 0), undefined);
  assert.equal(automaticChoice(chainPrompt([{ ...chain, desc: 99 }]), "all", active, undefined, 0), undefined);
  assert.equal(trackPolicy(active, body, 0), undefined);
  assert.equal(trackPolicy(active, Uint8Array.of(70), 0), undefined);
  assert.equal(trackPolicy(active, Uint8Array.of(113), 0), undefined);
  assert.equal(trackPolicy(active, Uint8Array.of(255), 0), undefined);
  assert.equal(trackPolicy(policy, message("Attack", { attacker: location, defender: location }), 0), undefined);
});

test("conditional activation matches the actual opposing chain and one exact effect", () => {
  const against = 12345;
  const policy = beginPolicy({ kind: "main", actions: [{ action: "SUMMON" }] }, 0,
    { type: "respond", card, effect, against });
  const body = message("Chaining", { ...chain, controller: 1, code: against,
    chainCardLocation: location, chainCount: 1 });
  const active = trackPolicy(policy, body, 0);
  const link = { source: [1, 4, 2], code: against };
  assert.equal(automaticChoice(chainPrompt(), "all", active, link, 0).index, 0);
  assert.equal(automaticChoice(chainPrompt([chain, chain]), "all", active, link, 0), undefined);
  assert.equal(automaticChoice(chainPrompt(), "all", active, { ...link, code: 9 }, 0), undefined);
  assert.equal(trackPolicy(active, body, 0), undefined);
});

test("only a complete unique choice is automatic", () => {
  const prompt = { kind: "card", min: 1, actions: [{ id: 0, action: "SELECT" }] };
  assert.equal(automaticChoice(prompt, "all").index, 0);
  prompt.actions.push({ id: 1, action: "CANCEL" });
  assert.equal(automaticChoice(prompt, "all"), undefined);
  assert.equal(automaticChoice({ kind: "main", actions: [{ id: 0, action: "TO_EP" }] }, "all"), undefined);
});

test("life and phase advance the cursor without mutating older frames", () => {
  const vision = createVision();
  const state = { lp: [8000, 8000], phase: 4, turnPlayer: 0 };
  const initial = vision({}, undefined, state);
  state.lp[1] -= 1200;
  state.phase = 8;
  const delta = vision({}, initial.cursor, state);
  assert.notEqual(initial.cursor, delta.cursor);
  assert.deepEqual(delta.changes, { lp: [8000, 6800], phase: 8 });
});

test("position follows placement and only public face-up targets get a fallback name", () => {
  const position = message("SelectPosition", { player: 0, code: card, positions: 5 });
  assert.equal(decodePrompt(position, 0).prompt.actions[0].side, "未知");
  assert.equal(decodePrompt(position, 0, undefined, undefined, { player: 1 }).prompt.actions[0].side, "对方");
  const info = { deckCount: 1, extraCount: 0 };
  const board = createBoard({ playerNumber: 0, player0: info, player1: info }, { main: [card], extra: [] });
  const target = { ...location, controller: 1 };
  const query = message("SelectCard", { player: 0, min: 1, max: 1, count: 1, cancelable: 0,
    cards: [{ ...target, code: 0, subsequence: 0 }] });
  const read = () => decodePrompt(query, 0, board.positionAt, board.publicCodeAt).prompt.actions[0];
  board.receive(message("Move", { code: card, previous: { ...target, location: 1, sequence: 0 },
    current: target, reason: 0 }));
  assert.equal(read().card, card);
  assert.equal(read().cardSource, "public-board");
  board.receive(message("PosChange", { code: card, card: target, previousPosition: 1, currentPosition: 8 }));
  assert.equal(read().card, 0);
});