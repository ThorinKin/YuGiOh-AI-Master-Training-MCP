import * as wire from "ygopro-msg-encode";
import { readDeck } from "./decks.mjs";
import { joinLobby, readFrames } from "./lobby.mjs";

export async function prepareSeat(url, name, room, path, onEvent) {
  const deck = path instanceof URL || typeof path === "string" ? readDeck(path) : path;
  const { socket, seat, host, info, pending } = await joinLobby(url, name, room);
  const state = { pending };
  const ready = new Set();
  let started = false;
  function start() {
    if (!host || ready.size !== 2 || started) return false;
    socket.send(new wire.YGOProCtosHsStart().toFullPayload());
    started = true;
    return true;
  }
  function handle(opcode, body) {
    if (opcode === wire.YGOProStocErrorMsg.identifier) {
      const error = new wire.YGOProStocErrorMsg().fromPayload(body);
      if (error.msg === wire.ErrorMessageType.DECKERROR) {
        const reason = error.code >>> 28;
        const card = error.code & 0x0fffffff;
        const labels = { 1: "禁限表冲突", 2: "仅限OCG", 3: "仅限TCG", 4: "裁判不识别卡号",
          5: "同名卡合计超过3张", 6: "主卡组不合规", 7: "额外卡组不合规", 8: "副卡组不合规", 9: "卡池不允许" };
        const message = labels[reason] ?? "卡组错误";
        const deckError = { reason, message, ...(reason < 6 || reason === 9 ? { card } : { count: card }) };
        throw Object.assign(new Error(message + "，" + (deckError.card ? "卡号 " : "数量 ") + card), { deckError });
      }
      throw new Error("Server error " + error.msg + " code " + error.code);
    }
    if (opcode === wire.YGOProStocHsPlayerChange.identifier) {
      const change = new wire.YGOProStocHsPlayerChange().fromPayload(body);
      const position = change.playerPosition;
      if (position > 1) return;
      if (change.playerState === wire.PlayerChangeState.READY) ready.add(position);
      else ready.delete(position);
      onEvent({ type: "ready", seat: position, ready: ready.has(position), both: ready.size === 2 });
    }
    if (opcode === wire.YGOProStocDuelStart.identifier) onEvent({ type: "duel-start" });
    if (opcode === wire.YGOProStocSelectHand.identifier) onEvent({ type: "choose-hand" });
    if (opcode === wire.YGOProStocSelectTp.identifier) onEvent({ type: "choose-turn" });
    if (opcode === wire.YGOProStocTimeLimit.identifier) {
      onEvent({ type: "clock", clock: new wire.YGOProStocTimeLimit().fromPayload(body) });
    }
    if (opcode === wire.YGOProStocGameMsg.identifier) onEvent({ type: "game", body });
  }
  socket.onmessage = event => {
    try {
      readFrames(state, Buffer.from(event.data), handle);
    } catch (error) {
      onEvent({ type: "error", message: error.message, deckError: error.deckError });
      socket.close();
    }
  };
  socket.send(new wire.YGOProCtosUpdateDeck().fromPartial({ deck }).toFullPayload());
  socket.send(new wire.YGOProCtosHsReady().toFullPayload());
  return { socket, seat, host, info, start, deck };
}
