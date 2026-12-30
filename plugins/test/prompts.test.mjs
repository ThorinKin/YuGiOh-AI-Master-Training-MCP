import assert from "node:assert/strict";
import test from "node:test";
import * as wire from "ygopro-msg-encode";
import { decodePrompt } from "../../backend/seat/prompts.mjs";
import { lookupCard } from "../../backend/seat/cards.mjs";
import { decodeResult, updateLife } from "../../backend/seat/duel.mjs";

const c = { code: 93920745, controller: 0, location: 4, sequence: 2, subsequence: 0 };
const hidden = { ...c, controller: 1, code: 0 };
const cards = [c, hidden, { ...c, sequence: 3 }];
const prompt = (type, data) => {
  const body = new wire["YGOProMsg" + type]().fromPartial({ player: 0, ...data }).toPayload();
  assert.equal(decodePrompt(body, 1), undefined);
  return decodePrompt(body, 0);
};
const cases = [
  ["SelectBattleCmd", { activatableCount: 0, activatableCards: [], attackableCount: 1,
    attackableCards: [{ ...c, directAttack: 1 }], canM2: 1, canEp: 1 }, 0, [1,0,0,0]],
  ["SelectIdleCmd", { summonableCount: 1, summonableCards: [c], spSummonableCount: 0,
    spSummonableCards: [], reposableCount: 0, reposableCards: [], msetableCount: 0, msetableCards: [],
    ssetableCount: 0, ssetableCards: [], activatableCount: 0, activatableCards: [],
    canBp: 1, canEp: 1, canShuffle: 0 }, 1, [6,0,0,0]],
  ["SelectEffectYn", { ...c, position: 1, desc: 221 }, 0, [1,0,0,0]],
  ["SelectYesNo", { desc: 221 }, 1, [0,0,0,0]],
  ["SelectOption", { count: 2, options: [221,222] }, 1, [1,0,0,0]],
  ["SelectCard", { min: 1, max: 2, count: 3, cards, cancelable: 1 }, [1,2], [2,1,2]],
  ["SelectChain", { count: 1, chains: [{ ...c, edesc: 0, forced: 1, desc: 0 }],
    specialCount: 0, hint0: 0, hint1: 0 }, 0, [0,0,0,0]],
  ["SelectPlace", { count: 1, flag: 0xfffffffb }, 0, [0,4,2]],
  ["SelectPosition", { code: c.code, positions: 5 }, 1, [4,0,0,0]],
  ["SelectTribute", { min: 2, max: 2, count: 1, cancelable: 0,
    cards: [{ ...c, releaseParam: 2 }] }, 0, [1,0]],
  ["SelectCounter", { count: 2, counterType: 1, counterCount: 3,
    cards: [{ ...c, counterCount: 2 }, { ...hidden, counterCount: 2 }] }, [1,2], [1,0,2,0]],
  ["SelectSum", { mode: 0, sumVal: 7, min: 1, max: 2, mustSelectCount: 1,
    mustSelectCards: [{ ...c, opParam: 3 }], count: 2, cards: [
      { ...hidden, opParam: 2 }, { ...c, opParam: 4 }] }, 1, [2,0,1]],
  ["SelectDisField", { count: 2, flag: 0xfffffffc }, [0,1], [0,4,0,0,4,1]],
  ["SortCard", { count: 3, cards }, [2,0,1], [1,2,0]],
  ["SelectUnselectCard", { min: 1, max: 2, finishable: 1, cancelable: 0,
    selectableCount: 1, selectableCards: [c], unselectableCount: 1, unselectableCards: [hidden] }, 1, [1,1]],
  ["AnnounceRace", { count: 2, availableRaces: 5 }, [0,1], [5,0,0,0]],
  ["AnnounceAttrib", { count: 1, availableAttributes: 4 }, 0, [4,0,0,0]],
  ["AnnounceCard", { count: 1, opcodes: [93920745] }, 93920745, [...Buffer.from("e91d9905", "hex")]],
  ["AnnounceNumber", { count: 2, numbers: [8,16] }, 1, [1,0,0,0]]
];
for (const [type, data, choice, expected] of cases) {
  test(type, () => {
    const decision = prompt(type, data);
    assert.deepEqual([...decision.encode(choice)], expected);
    assert.throws(() => decision.encode(-1));
  });
}
test("multi-select rejects duplicates and keeps opposing facedown identity hidden", () => {
  const d = prompt("SelectCard", cases[5][1]);
  assert.equal(d.prompt.actions[0].name, "企鹅士兵");
  assert.equal(d.prompt.actions[1].name, undefined);
  assert.throws(() => d.encode([0,0]));
  assert.throws(() => d.encode([0,1,2]));
  assert.deepEqual([...d.encode(3)], [255,255,255,255]);
});
test("a single declared card exposes the canonical code and rejects artwork aliases", () => {
  const decision = decodePrompt(Buffer.from("8e0002a3a9570500010040", "hex"), 0);
  assert.deepEqual(decision.prompt.actions, [
    { id: 89631139, action: "ANNOUNCE", card: 89631139, name: "青眼白龙" }
  ]);
  assert.deepEqual(Buffer.from(decision.encode(89631139)), Buffer.from("a3a95705", "hex"));
  assert.throws(() => decision.encode(89631146));
  assert.throws(() => decision.encode(0));
  const general = prompt("AnnounceCard", { count: 2, opcodes: [1, wire.OcgcoreCommonConstants.OPCODE_ISTYPE] });
  assert.deepEqual(general.prompt.actions, []);
});

test("terminal results preserve the reason code and explain surrender", () => {
  const win = Uint8Array.of(5, 0, 0);
  assert.deepEqual(decodeResult(win, 0), { result: "win", reason: 0, reasonText: "按投降结算" });
  assert.equal(decodeResult(win, 1).result, "loss");
  assert.equal(decodeResult(Uint8Array.of(5, 2, 1), 0).result, "draw");
  assert.equal(decodeResult(Uint8Array.of(5, 1, 42), 0).reason, 42);
});

test("card lookup and life updates", () => {
  assert.equal(lookupCard("企鹅士兵")[0].code, c.code);
  assert.equal(lookupCard(c.code)[0].name, "企鹅士兵");
  const state = { lp: [8000,8000] };
  for (const [type, data] of [["Damage",{value: 1500}],["Recover",{value: 500}],
    ["PayLpCost",{cost: 1000}],["LpUpdate",{lp: 2200}]]) {
    updateLife(state, new wire["YGOProMsg" + type]().fromPartial({ player: 1, ...data }).toPayload());
  }
  assert.deepEqual(state.lp, [8000,2200]);
});

test("target labels use the AI perspective even when it plays second", () => {
  const body = new wire.YGOProMsgSelectCard().fromPartial({
    player: 1, min: 1, max: 1, count: 2, cards: [{ ...c, controller: 1 }, { ...hidden, controller: 0 }]
  }).toPayload();
  const d = decodePrompt(body, 1, player => player === 1 ? 1 : 8);
  assert.deepEqual(d.prompt.actions.map(a => a.where), ["己方怪兽区3·表侧攻击", "对方怪兽区3·里侧守备"]);
  assert.equal(d.prompt.actions[1].name, undefined);
  assert.deepEqual([...d.encode([1])], [1, 1]);
});

test("only own field targets trigger a warning without changing the response", () => {
  const d = prompt("SelectCard", { min: 1, max: 1, count: 1, cards: [c] });
  assert.equal(d.prompt.warning, "所有可选目标都在己方场上");
  assert.equal(d.prompt.actions[0].side, "己方");
  assert.deepEqual([...d.encode([0])], [1, 0]);
  assert.equal(prompt("SelectCard", cases[5][1]).prompt.warning, undefined);
});

test("shared extra zones are mirrored, and position choices are readable", () => {
  const d = prompt("SelectCard", { min: 1, max: 1, count: 2, cards: [
    { ...c, sequence: 5 }, { ...hidden, sequence: 6 }
  ] });
  assert.deepEqual(d.prompt.actions.map(a => a.where), ["己方左额外怪兽区", "对方左额外怪兽区"]);
  const options = prompt("SelectPosition", { code: c.code, positions: 5 });
  assert.deepEqual(options.prompt.actions.map(a => a.positionName), ["表侧攻击", "表侧守备"]);
  assert.equal(prompt("SelectPlace", cases[7][1]).prompt.actions[0].where, "己方怪兽区3");
});
test("only known public grave cards fill redacted SELECT and UNSELECT options", () => {
  const grave = { ...hidden, location: 16 };
  const body = new wire.YGOProMsgSelectUnselectCard().fromPartial({
    player: 0, min: 1, max: 2, selectableCount: 1, selectableCards: [grave],
    unselectableCount: 1, unselectableCards: [{ ...grave, sequence: 3 }]
  }).toPayload();
  const actions = decodePrompt(body, 0, undefined, (player, zone, slot) =>
    player === 1 && zone === 16 && slot >= 2 ? c.code : undefined).prompt.actions;
  assert.deepEqual(actions.slice(0, 2).map(a => [a.action, a.card, a.cardSource]),
    [["SELECT", c.code, "public-board"], ["UNSELECT", c.code, "public-board"]]);
  assert.equal(decodePrompt(body, 0).prompt.actions[0].card, 0);
});
