import * as wire from "ygopro-msg-encode";
import versions from "../../upstream.json" with { type: "json" };

export function joinFrames(name, room) {
  for (const value of [name, room]) {
    if (typeof value !== "string" || !value || value.length > 19 || value.includes("\0")) {
      throw new Error("Invalid player name or room code");
    }
  }
  return [
    new wire.YGOProCtosPlayerInfo().fromPartial({ name }).toFullPayload(),
    new wire.YGOProCtosJoinGame().fromPartial({
      version: versions.protocol, gameid: 0, pass: room
    }).toFullPayload()
  ];
}

export function readFrames(state, bytes, onFrame) {
  const data = Buffer.concat([state.pending, bytes]);
  let offset = 0;
  while (data.length - offset >= 2) {
    const length = data.readUInt16LE(offset);
    if (!length) throw new Error("Invalid frame length");
    const end = offset + 2 + length;
    if (end > data.length) break;
    const opcode = data[offset + 2];
    const body = data.subarray(offset + 3, end);
    onFrame(opcode, body);
    offset = end;
  }
  state.pending = data.subarray(offset);
}

export function readLobby(state, opcode, body) {
  if (opcode === wire.YGOProStocErrorMsg.identifier) {
    throw new Error("Server rejected lobby request");
  }
  if (opcode === wire.YGOProStocJoinGame.identifier) {
    if (body.length && body.length < 20) throw new Error("Invalid room response");
    state.joined = true;
    if (body.length >= 20) state.info = new wire.YGOProStocJoinGame().fromPayload(body).info;
  }
  if (opcode === wire.YGOProStocTypeChange.identifier) {
    if (body.length !== 1) throw new Error("Invalid seat response");
    state.seat = body[0] & 15;
    state.host = Boolean(body[0] & 0x10);
  }
}

export async function joinLobby(url, name, room) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "wss:" &&
      !(endpoint.protocol === "ws:" && endpoint.hostname === "127.0.0.1")) {
    throw new Error("Use WSS or a local tunnel");
  }
  const frames = joinFrames(name, room);
  const socket = new WebSocket(endpoint);
  socket.binaryType = "arraybuffer";
  const state = { pending: Buffer.alloc(0), joined: false, seat: null };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error("Lobby timeout")), 10000);
    function fail(error) {
      clearTimeout(timer);
      reject(error);
      socket.close();
    }
    socket.onerror = () => fail(new Error("Lobby connection failed"));
    socket.onclose = () => fail(new Error("Lobby closed"));
    socket.onopen = () => {
      for (const frame of frames) socket.send(frame);
    };
    socket.onmessage = event => {
      try {
        readFrames(state, Buffer.from(event.data), (opcode, body) => readLobby(state, opcode, body));
        if (!state.joined || state.seat === null) return;
        if (state.seat > 1) throw new Error("Expected a two-player seat");
        clearTimeout(timer);
        socket.onmessage = null;
        resolve({ socket, seat: state.seat, host: state.host, info: state.info, pending: state.pending });
      } catch (error) {
        fail(error);
      }
    };
  });
}
