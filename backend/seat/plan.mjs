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
const step = z.object({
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
}).strict().refine(s => [s.select, s.counts, s.announce, s.firstOpenZone].filter(Boolean).length === 1,
  "Use one of select, counts, announce, or firstOpenZone");
export const planSchema = z.object({
  duelId: z.string().min(1).max(32),
  prompt: uint.min(1),
  steps: z.array(step).min(1).max(40),
  onOpponent: z.enum(["stop", "continue"]).default("stop"),
  continueAgainst: z.array(cardCode).max(20).default([]),
  crossTurn: z.boolean().default(false),
  passOptional: z.boolean().default(false),
  seconds: uint.min(1).max(45).default(20),
  since: z.string().max(80).optional()
}).strict();

export function planChoice(step, prompt, state, link) {
  if (step.kind !== prompt.kind || (step.phase !== undefined && step.phase !== state.phase) ||
      (step.turn && (step.turn === "self") !== (state.player === state.turnPlayer)) ||
      (step.hint !== undefined && step.hint !== prompt.hint) ||
      (step.chainCard !== undefined && step.chainCard !== link?.code)) return;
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