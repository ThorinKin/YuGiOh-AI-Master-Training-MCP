import * as wire from "ygopro-msg-encode";

// A strategy lasts for the current tool call. A new decision always ends it.
export function beginPolicy(prompt, index, strategy) {
  if (!strategy) return;
  const action = prompt?.actions[index];
  if (strategy.type === "attackPass") {
    if (action?.action !== "ATTACK" || !action.direct) {
      throw new Error("attackPass requires a direct attack");
    }
    return { ...strategy, attacker: action, confirmed: false };
  }
  if (strategy.type !== "respond" || !action || !["main", "battle", "chain"].includes(prompt.kind)) {
    throw new Error("respond requires a main, battle or chain action");
  }
  return { ...strategy, confirmed: false };
}

export function trackPolicy(policy, body, player) {
  if (!policy) return;
  const type = body[0];
  if ([wire.YGOProMsgUpdateCard, wire.YGOProMsgUpdateData, wire.YGOProMsgWaiting,
    wire.YGOProMsgHint, wire.YGOProMsgChained, wire.YGOProMsgSelectChain].some(t => t.identifier === type)) {
    return policy;
  }
  if (policy.type === "attackPass") {
    if (type !== wire.YGOProMsgAttack.identifier || policy.confirmed) return;
    const { attacker, defender } = new wire.YGOProMsgAttack().fromPayload(body);
    if (attacker.controller === player && attacker.location === policy.attacker.zone &&
        attacker.sequence === policy.attacker.slot && defender.location === 0) {
      return { ...policy, confirmed: true };
    }
    return;
  }
  if (type === wire.YGOProMsgChaining.identifier) {
    const link = new wire.YGOProMsgChaining().fromPayload(body);
    if (link.controller === player && !policy.confirmed) return policy;
    if (link.controller !== player && link.code === policy.against && !policy.confirmed) {
      return { ...policy, confirmed: true };
    }
  }
}

export function automaticChoice(prompt, mode, policy, link, player) {
  const { kind, actions } = prompt;
  const only = actions.length === 1 && actions[0];
  if (kind === "chain" && only?.action === "PASS") {
    return { index: only.id, reason: "没有可发动的效果" };
  }
  if (!mode) return;
  if (only && (
    (kind === "chain" && only.forced) ||
    (kind === "card" && prompt.min === 1 && only.action === "SELECT") ||
    (["place", "disfield"].includes(kind) && prompt.count === 1 && only.action === "PLACE") ||
    ["position", "number", "option"].includes(kind)
  )) {
    return { index: only.id, reason: "唯一合法响应" };
  }
  if (kind !== "chain" || actions.some(a => a.forced)) return;
  const pass = actions.find(a => a.action === "PASS");
  if (!pass) return;
  const matches = a => a.action === "CHAIN" && a.player === player &&
    a.card === policy.card && a.effect === policy.effect;
  if (policy?.type === "attackPass" && policy.confirmed && !link &&
      actions.length === 2 && actions.some(matches)) {
    return { index: pass.id, reason: "本次直击只询问指定效果，按授权跳过" };
  }
  if (policy?.type === "respond" && policy.confirmed && link?.source[0] !== player &&
      link?.code === policy.against) {
    const options = actions.filter(matches);
    if (options.length === 1) {
      return { index: options[0].id, reason: "按授权响应对方卡片 " + policy.against };
    }
  }
  if (!policy && mode === "smart" && !link && prompt.specialCount === 0 &&
      actions.length === 2 && actions[0].action === "CHAIN" && actions[0].card &&
      !(prompt.timing.self & 0x1000) && !(prompt.timing.opponent & 0x1000)) {
    return { index: pass.id, reason: "智能连锁：只有一个自由时点效果，裁判提示数为 0" };
  }
}