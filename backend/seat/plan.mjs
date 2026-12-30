import { z } from "zod";

const uint = z.number().int().min(0).max(0xffffffff);
const cardCode = uint.min(1);
const selector = z.object({
  action: z.string().min(1).max(32),
  card: cardCode.optional(),
  effect: uint.optional(),
  side: z.enum(["self", "opponent"]).optional(),
  zone: uint.optional(),
  slot: uint.optional(),
  position: uint.optional(),
  direct: z.boolean().optional(),
  number: z.number().int().optional()
}).strict();
const effectScope = z.object({
  card: cardCode, effect: uint, zone: uint, slot: uint.optional()
}).strict();
const passRule = effectScope.extend({
  phase: uint, turn: z.enum(["self", "opponent"]), chainEmpty: z.boolean()
});
const step = z.object({
  optional: z.boolean().optional(),
  activate: effectScope.optional(),
  kind: z.string().min(1).max(32),
  phase: uint.optional(),
  turn: z.enum(["self", "opponent"]).optional(),
  select: z.array(selector).min(1).max(32).optional(),
  counts: z.array(uint).min(1).max(32).optional(),
  announce: cardCode.optional(),
  firstOpenZone: z.boolean().optional(),
  firstCopy: z.boolean().optional(),
  hint: uint.optional(),
  chainCard: cardCode.optional()
}).strict().refine(s => [s.select, s.counts, s.announce, s.firstOpenZone, s.activate].filter(Boolean).length === 1,
  "Use one of select, counts, announce, firstOpenZone, or activate")
  .refine(s => !s.activate || ["effect", "chain"].includes(s.kind), "activate requires effect or chain");
export const planInput = z.object({
  duelId: z.string().min(1).max(32),
  prompt: uint.min(1),
  steps: z.array(step).min(1).max(40),
  onOpponent: z.enum(["stop", "continue"]).default("stop"),
  continueAgainst: z.array(cardCode).max(20).default([]),
  crossTurn: z.boolean().default(false),
  passOptional: z.boolean().default(false),
  passRules: z.array(passRule).max(20).optional(),
  compact: z.boolean().optional(),
  seconds: uint.min(1).max(45).default(20),
  since: z.string().max(80).optional()
}).strict();
export const planSchema = planInput.refine(p => !(p.passOptional && p.passRules?.length), "Use passRules or passOptional, not both");

export function planChoice(step, prompt, state, link) {
  if ((!step.activate && step.kind !== prompt.kind) || (step.phase !== undefined && step.phase !== state.phase) ||
      (step.turn && (step.turn === "self") !== (state.player === state.turnPlayer)) ||
      (step.hint !== undefined && step.hint !== prompt.hint) ||
      (step.chainCard !== undefined && step.chainCard !== link?.code)) return;
  if (step.activate) {
    const action = { effect: "YES", chain: "CHAIN" }[prompt.kind];
    if (!action) return;
    const choices = prompt.actions.filter(a => a.action === action && a.player === state.player &&
      Object.entries(step.activate).every(([key, value]) => a[key] === value));
    return choices.length === 1 ? choices[0].id : undefined;
  }
  if (step.announce !== undefined) {
    if (prompt.kind === "announce-card" && prompt.actions.some(a => a.card === step.announce)) return step.announce;
    return;
  }
  if (step.counts) return prompt.kind === "counter" && step.counts.length === prompt.actions.length ? step.counts : undefined;
  if (step.firstOpenZone) {
    if (prompt.kind === "place" && prompt.count === 1) {
      return prompt.actions.find(a => a.action === "PLACE" && a.player === state.player)?.id;
    }
    return;
  }
  const matches = step.select.map(({ side, direct, ...criteria }) => prompt.actions.filter(a =>
    (!side || a.side === (side === "self" ? "己方" : "对方")) &&
    (direct === undefined || Boolean(a.direct) === direct) &&
    Object.entries(criteria).every(([key, value]) => a[key] === value)));
  if (matches.some(options => options.length !== 1 && !(step.firstCopy && options.length > 1 &&
      options[0].card && [1, 2].includes(options[0].zone) &&
      options.every(a => a.card === options[0].card && a.zone === options[0].zone &&
        a.player === options[0].player && a.effect === options[0].effect)))) return;
  const ids = matches.map(([a]) => a.id);
  if (new Set(ids).size !== ids.length) return;
  return ids.length === 1 ? ids[0] : ids;
}

export function planPass(prompt, passOptional) {
  if (prompt.kind !== "chain" || prompt.actions.some(a => a.forced)) return;
  if (prompt.actions.length === 1 || passOptional) return prompt.actions.find(a => a.action === "PASS")?.id;
}
// Optional steps can disappear, but never skip a mandatory step or guess between matches.
export function matchPlan(steps, offset, prompt, state, link) {
  let match;
  for (let i = offset; i < steps.length; i++) {
    const step = steps[i];
    const index = planChoice(step, prompt, state, link);
    if (index === undefined && step.optional && (step.kind === prompt.kind ||
        (step.activate && ["effect", "chain"].includes(prompt.kind)))) {
      return { mismatch: "optional_selection", expected: step };
    }
    if (index !== undefined) {
      if (match) return { mismatch: "ambiguous_steps" };
      match = { index, skipped: i - offset };
    }
    if (!step.optional) break;
  }
  if (match) return match;
  const step = steps[offset];
  const actual = { phase: state.phase, hint: prompt.hint, chainCard: link?.code,
    turn: state.player === state.turnPlayer ? "self" : "opponent" };
  const mismatch = step.kind !== prompt.kind && !step.activate ? "kind" :
    Object.keys(actual).find(key => step[key] !== undefined && step[key] !== actual[key]);
  if (mismatch) return { mismatch, expected: step, actual: actual[mismatch] };
  const criteria = step.select?.[0] ?? step.activate;
  if (criteria) {
    let candidates = prompt.actions;
    for (const [key, value] of Object.entries(criteria)) {
      const expected = key === "side" ? (value === "self" ? "己方" : "对方") : value;
      candidates = candidates.filter(a => (key === "direct" ? Boolean(a.direct) : a[key]) === expected);
      if (!candidates.length) return { mismatch: key, expected: step };
    }
  }
  return { mismatch: "selection", expected: step };
}

export function scopedPass(prompt, rules, state, link) {
  if (!rules?.length || prompt.kind !== "chain" || prompt.actions.some(a => a.forced)) return;
  const effects = prompt.actions.filter(a => a.action === "CHAIN");
  if (!effects.length || !effects.every(a => a.player === state.player && rules.some(rule =>
    rule.phase === state.phase && rule.chainEmpty === !link &&
    (rule.turn === "self") === (state.turnPlayer === state.player) &&
    a.card === rule.card && a.effect === rule.effect && a.zone === rule.zone &&
    (rule.slot === undefined || a.slot === rule.slot)))) return;
  return prompt.actions.find(a => a.action === "PASS")?.id;
}
