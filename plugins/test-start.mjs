import { prepareSeat } from "../backend/seat/prepare.mjs";
import { randomUUID } from "node:crypto";

const url = "ws://127.0.0.1:7977";
const room = "Check" + randomUUID().slice(0, 8);
const deck = new URL("./test/normal.ydk", import.meta.url);
const players = [];
const timer = setTimeout(() => finish("Timeout"), 15000);
let finished = false;
function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  for (const player of players) player.socket.close();
  if (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
const prompts = new Set();
for (const name of ["TestA", "TestB"]) {
  const player = await prepareSeat(url, name, room, deck, event => {
    console.log(name, event);
    if (event.type === "error") finish(event.message);
    if (event.both && name === "TestA") players[0].start();
    if (event.type === "choose-hand") {
      prompts.add(name);
      if (prompts.size === 2) finish();
    }
  });
  if (finished) {
    player.socket.close();
    break;
  }
  players.push(player);
  console.log(name, player.seat, player.host);
}
