import test from "node:test";
import assert from "node:assert/strict";
import { planChoice, planPass, planInput, planSchema, matchPlan, scopedPass } from "../../backend/seat/plan.mjs";

const state = { player: 0, turnPlayer: 0, phase: 4 };
const select = { action: "SELECT", card: 87746184, side: "self", zone: 64 };
const prompt = { kind: "card", actions: [
  { id: 3, action: "SELECT", card: 87746184, side: "己方", zone: 64 },
  { id: 0, action: "SELECT", card: 87746184, side: "对方", zone: 64 }
] };

test("plan matches live options and stops on ambiguous or unexpected selections", () => {
  const step = { kind: "card", select: [select], turn: "self", phase: 4 };
  assert.equal(planChoice(step, prompt, state), 3);
  assert.equal(planChoice(step, prompt, { ...state, phase: 8 }), undefined);
  assert.equal(planChoice({ ...step, hint: 501 }, prompt, state), undefined);
  assert.equal(planChoice({ ...step, chainCard: 1 }, prompt, state, { code: 2 }), undefined);
  assert.equal(planChoice(step, { ...prompt, actions: [...prompt.actions, { ...prompt.actions[0], id: 2 }] }, state), undefined);
  assert.equal(planChoice({ ...step, select: [select, select] }, prompt, state), undefined);
});

test("optional passes need authorization and cannot bypass forced effects", () => {
  const chain = { kind: "chain", actions: [{ id: 0, action: "CHAIN" }, { id: 1, action: "PASS" }] };
  assert.equal(planPass(chain, false), undefined);
  assert.equal(planPass(chain, true), 1);
  chain.actions[0].forced = true;
  assert.equal(planPass(chain, true), undefined);
});

test("plans have bounded lifetime and explicit scope", () => {
  const args = { duelId: "id", prompt: 1, steps: [{ kind: "card", select: [select] }] };
  const plan = planSchema.parse(args);
  assert.ok(planInput.shape.steps && planInput.shape.duelId && planInput.shape.prompt);
  assert.equal(plan.crossTurn, false);
  assert.equal(plan.onOpponent, "stop");
  assert.equal(plan.passOptional, false);
  assert.throws(() => planSchema.parse({ ...args, seconds: 46 }));
  assert.throws(() => planSchema.parse({ ...args, steps: [{ kind: "card" }] }));
});
test("optional steps only skip to a unique authorized choice", () => {
  const target = { kind: "card", select: [select] };
  const optional = { kind: "place", firstOpenZone: true, optional: true };
  assert.deepEqual(matchPlan([optional, target], 0, prompt, state), { index: 3, skipped: 1 });
  assert.equal(matchPlan([{ ...target, optional: true }, target], 0, prompt, state).mismatch, "ambiguous_steps");
  assert.equal(matchPlan([{ ...optional, optional: false }, target], 0, prompt, state).index, undefined);
  assert.equal(matchPlan([{ kind: "card", select: [{ ...select, card: 7 }] }], 0, prompt, state).mismatch, "card");
});

test("activation and scoped passes require the exact live effect and timing", () => {
  const activate = { card: 53417695, effect: 0, zone: 8 };
  const step = { kind: "effect", activate };
  const effect = { ...activate, player: 0, id: 0, action: "CHAIN" };
  const chain = { kind: "chain", actions: [effect, { id: 1, action: "PASS" }] };
  assert.equal(planChoice(step, chain, state), 0);
  assert.equal(planChoice(step, { kind: "effect", actions: [{ ...effect, action: "YES" }] }, state), 0);
  assert.equal(planChoice(step, { kind: "yesno", actions: [{ ...effect, action: "YES" }] }, state), undefined);
  const rules = [{ ...activate, phase: 4, turn: "self", chainEmpty: true }];
  assert.equal(scopedPass(chain, rules, state), 1);
  assert.equal(scopedPass(chain, rules, state, { code: 4 }), undefined);
  assert.equal(scopedPass(chain, rules, { ...state, phase: 8 }), undefined);
  chain.actions.push({ ...effect, effect: 1 });
  assert.equal(scopedPass(chain, rules, state), undefined);
  chain.actions.pop();
  effect.forced = true;
  assert.equal(scopedPass(chain, rules, state), undefined);
  assert.throws(() => planSchema.parse({ duelId: "id", prompt: 1, steps: [step], passRules: rules, passOptional: true }));
});
