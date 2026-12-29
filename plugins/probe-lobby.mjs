import { joinLobby } from "../backend/seat/lobby.mjs";

const { DUEL_URL, DUEL_ROOM } = process.env;
if (!DUEL_URL || !DUEL_ROOM) {
  throw new Error("Set DUEL_URL and DUEL_ROOM for the private test room");
}
const { socket, seat } = await joinLobby(DUEL_URL, "AI", DUEL_ROOM);
console.log("Room confirmed, seat", seat);
socket.close();
