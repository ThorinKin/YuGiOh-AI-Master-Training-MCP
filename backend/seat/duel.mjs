import * as wire from "ygopro-msg-encode";
import { createBoard } from './board.mjs';
import { prepareSeat } from "./prepare.mjs";

import { decodePrompt } from "./prompts.mjs";
import { matchPlan, planPass, scopedPass } from "./plan.mjs";
import { automaticChoice, beginPolicy, trackPolicy } from "./policy.mjs";

export function decodeResult(body, player) {
  const win = new wire.YGOProMsgWin().fromPayload(body);
  const reasons = ["按投降结算", "生命值归零", "无法抽卡", "超时", "玩家离房或断线"];
  return {
    result: win.player === 2 ? "draw" : win.player === player ? "win" : "loss",
    reason: win.type,
    reasonText: reasons[win.type] ?? "未识别的裁判原因码"
  };
}

export function updateLife(state, body) {
  const Type = [wire.YGOProMsgDamage, wire.YGOProMsgRecover, wire.YGOProMsgPayLpCost,
    wire.YGOProMsgLpUpdate].find(t => t.identifier === body[0]);
  if (!Type) return false;
  const m = new Type().fromPayload(body);
  const lp = state.lp[m.player];
  if (Type === wire.YGOProMsgLpUpdate) state.lp[m.player] = m.lp;
  if (Type === wire.YGOProMsgDamage) state.lp[m.player] = Math.max(0, lp - m.value);
  if (Type === wire.YGOProMsgRecover) state.lp[m.player] = lp + m.value;
  if (Type === wire.YGOProMsgPayLpCost) state.lp[m.player] = Math.max(0, lp - m.cost);
  return true;
}
export async function openDuel(url, name, room, path, notify, log = () => {}) {
  let policy, mode, placement, route, selectionHint;
  function finishPlan(status, detail) {
    if (!route) return;
    route = undefined;
    Object.assign(state.plan, { status, detail });
    log("plan_stop", state.plan);
  }
  function stopPolicy() {
    finishPlan("paused", "authorization_ended");
    mode = undefined;
    policy = undefined;
  }
  const state = { hand: [], opponentHandCount: 0 };
  let request = 0;
  let offset = 0;
  let board;

  let encode;
  function prompt(decision) {
    delete state.error;
    state.prompt = { id: ++request, ...decision.prompt, ...(selectionHint !== undefined && { hint: selectionHint }) };
    selectionHint = undefined;
    encode = decision.encode;
    log("prompt", { prompt: state.prompt, lp: state.lp, phase: state.phase, turnPlayer: state.turnPlayer });
    if (route) {
      if (advancePlan()) return;
      notify(state);
      return;
    }
    const choice = automaticChoice(state.prompt, mode, policy, board?.lastChainLink, state.player);
    if (choice) {
      if (state.prompt.kind !== "chain" || state.prompt.actions[choice.index].action !== "PASS") {
        policy = undefined;
      }
      act(state.prompt.id, choice.index, choice.reason);
      return;
    }
    stopPolicy();
    notify(state);
  }
  function preduel(kind, options, reply) {
    prompt({
      prompt: { kind, actions: options.map((action, id) => ({ id, action })) },
      encode: index => reply(index).toFullPayload()
    });
  }
  function handleGame(body) {
    const type = body[0];
    log("receive", { type, payload: Buffer.from(body).toString("hex") });
    if (policy) {
      policy = trackPolicy(policy, body, state.player);
      if (!policy) mode = "all";
    }
    if (board) {
      board.receive(body);
      state.hand = board.hand;
      state.opponentHandCount = board.opponentHandCount;
    }
    if (type === wire.YGOProMsgHint.identifier && body[1] === 3 && body[2] === state.player) {
      selectionHint = new wire.YGOProMsgHint().fromPayload(body).desc;
    }
    if (route) {
      if (type === wire.YGOProMsgChaining.identifier) {
        const link = new wire.YGOProMsgChaining().fromPayload(body);
        if (link.controller !== state.player && route.onOpponent === "stop" && !route.continueAgainst.includes(link.code)) {
          finishPlan("paused", { reason: "opponent_effect", card: link.code, effect: link.desc });
          notify(state);
        }
      } else if (type === wire.YGOProMsgNewTurn.identifier && !route.crossTurn) {
        finishPlan("paused", "turn_changed");
        notify(state);
      } else if ([wire.YGOProMsgChainNegated.identifier, wire.YGOProMsgChainDisabled.identifier].includes(type)) {
        finishPlan("paused", "chain_negated_or_disabled");
        notify(state);
      }
    }
    if (type === wire.YGOProMsgStart.identifier) {
      const start = new wire.YGOProMsgStart().fromPayload(body);
      board = createBoard(start, player.deck);
      state.player = start.playerNumber;
      state.lp = [start.startLp0, start.startLp1];
    } else if (type === wire.YGOProMsgNewTurn.identifier) {
      state.turnPlayer = new wire.YGOProMsgNewTurn().fromPayload(body).player;
    } else if (type === wire.YGOProMsgNewPhase.identifier) {
      state.phase = new wire.YGOProMsgNewPhase().fromPayload(body).phase;
    } else if (type === wire.YGOProMsgWin.identifier) {
      const result = decodeResult(body, state.player);
      Object.assign(state, result);
      log("result", { ...result, lp: state.lp });
      finishPlan("ended", "duel_finished");
      stopPolicy();
      delete state.prompt;
      notify(state);
    } else if (type === wire.YGOProMsgRetry.identifier) {
      finishPlan("paused", "referee_retry");
      stopPolicy();
      state.error = "Referee rejected the previous response";
      notify(state);
    } else if (!updateLife(state, body)) {
      const decision = decodePrompt(body, state.player, board?.positionAt, board?.publicCodeAt, placement);
      if (decision) {
        placement = undefined;
        prompt({ prompt: decision.prompt, encode: value =>
          new wire.YGOProCtosResponse().fromPartial({ response: decision.encode(value) }).toFullPayload() });
      }
    }
  }
  const player = await prepareSeat(url, name, room, path, event => {
    if (event.type === "ready") {
      state.bothReady = event.both;
      if (event.seat === player.seat) state.ready = event.ready;
      notify(state);
    } else if (event.type === "choose-hand") {
      preduel("hand", ["scissors", "rock", "paper"], index =>
        new wire.YGOProCtosHandResult().fromPartial({ res: index + 1 }));
    } else if (event.type === "choose-turn") {
      preduel("turn", ["first", "second"], index =>
        new wire.YGOProCtosTpResult().fromPartial({ res: 1 - index }));
    } else if (event.type === "clock" && event.clock.player === state.player) {
      state.seconds = event.clock.left_time;
      player.socket.send(new wire.YGOProCtosTimeConfirm().toFullPayload());
    } else if (event.type === "game") {
      handleGame(event.body);
    } else if (event.type === "error") {
      finishPlan("paused", "referee_error");
      state.error = event.message;
      notify(state);
    }
  });
  state.seat = player.seat;
  state.host = player.host;
  state.timeLimit = player.info?.time_limit;
  function act(id, index, reason) {
    if (!state.prompt || id !== state.prompt.id || state.error || state.result) {
      throw new Error("Invalid or expired action");
    }
    if (player.socket.readyState !== WebSocket.OPEN) throw new Error("Disconnected");
    if (["hand", "turn"].includes(state.prompt.kind) && (!Number.isInteger(index) || !state.prompt.actions[index]?.action)) {
      throw new Error("Invalid selection");
    }
    const packet = encode(index);
    const prompt = state.prompt;
    const selected = prompt.kind === "announce-card"
      ? prompt.actions.find(action => action.id === index)
      : prompt.actions[index];
    player.socket.send(packet);
    log("send", { prompt: id, action: index, selected, reason, payload: Buffer.from(packet).toString("hex") });
    if (reason && selected && reason !== "连续计划" && (selected.action !== "PASS" || prompt.actions.length > 1)) {
      state.automatic ??= [];
      const skippedEffects = selected.action === "PASS" ? prompt.actions.filter(a => a.action === "CHAIN")
        .map(({ card, name, effect, zone, slot }) => ({ card, name, effect, zone, slot })) : undefined;
      state.automatic.push({ prompt: id, action: selected.action, card: selected.card, reason, skippedEffects });
      if (state.automatic.length > 32) state.automatic.shift();
    }
    if (prompt.kind === "place" && prompt.count === 1 && selected?.action === "PLACE" && selected.zone === 4) {
      placement = selected;
    }
    if (state.prompt.kind === "sort") board?.sortedDeck(state.prompt.actions, index);
    delete state.prompt;
    encode = undefined;
  }
  function advancePlan() {
    if (offset === route.steps.length) {
      finishPlan("completed", "next_prompt");
      return false;
    }
    const { prompt } = state;
    const link = board?.lastChainLink;
    const match = matchPlan(route.steps, offset, prompt, state, link);
    const { index } = match;
    const rulePass = index === undefined && match.mismatch !== "ambiguous_steps"
      ? scopedPass(prompt, route.passRules, state, link) : undefined;
    const pass = index === undefined && match.mismatch !== "ambiguous_steps"
      ? rulePass ?? planPass(prompt, route.passOptional && route.steps[offset].kind !== "chain")
      : undefined;
    if (index === undefined && pass === undefined) {
      finishPlan("paused", { reason: "unmatched_prompt", prompt: prompt.id, kind: prompt.kind,
        step: offset + 1, mismatch: match.mismatch, expected: match.expected, actual: match.actual });
      return false;
    }
    try {
      const reason = index !== undefined ? "连续计划" : rulePass !== undefined ? "按指定时点跳过连锁" :
        prompt.actions.length === 1 ? "没有可发动的效果" : "计划授权跳过连锁";
      act(prompt.id, index ?? pass, reason);
    } catch (error) {
      finishPlan("paused", { reason: "invalid_response", message: error.message });
      return false;
    }
    if (index === undefined) state.plan.passes++;
    else {
      offset += match.skipped + 1;
      state.plan.skipped += match.skipped;
      state.plan.submitted++;
    }
    log("plan_step", { id: state.plan.id, prompt: prompt.id, submitted: state.plan.submitted });
    return true;
  }

  function runPlan(args, id) {
    if (state.duelId !== args.duelId || state.prompt?.id !== args.prompt ||
        (state.player === undefined && !["hand", "turn"].includes(state.prompt.kind)) ||
        state.error || state.result) throw new Error("Plan requires the latest live duelId and prompt");
    stopPolicy();
    route = args;
    offset = 0;
    state.plan = { id, status: "running", submitted: 0, total: args.steps.length, passes: 0, skipped: 0 };
    advancePlan();
  }

  function submit(id, index, chainMode, strategy) {
    const next = beginPolicy(state.prompt, index, strategy);
    act(id, index);
    policy = next;
    mode = chainMode;
  }
  return {
    ...player, state, act, submit, stopPolicy, runPlan,
    setMode(value) { mode = value; },
    snapshot: () => board?.snapshot()
  };
}
