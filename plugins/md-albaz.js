"use strict";

// The engine counts the two Albaz cards together for the three-copy rule.
// The MD limit applies only to the printed card, across main, extra and side.
const WHITE_DRAGON = 73819701;
const blocked = new WeakSet();

function isMd(client) {
  return global.ROOM_all[client.rid]?.hostinfo?.lflist === 105;
}

global.ygopro.ctos_follow_before("UPDATE_DECK", true, (buffer, info, client) => {
  if (!isMd(client)) return false;
  const total = info.mainc + info.sidec;
  const cards = info.deckbuf.slice(0, total);
  const invalid = cards.filter(code => code === WHITE_DRAGON).length > 1;
  if (invalid) blocked.add(client);
  else blocked.delete(client);
  return invalid;
});

global.ygopro.ctos_follow_before("HS_READY", true, (buffer, info, client) => {
  if (!isMd(client) || !blocked.has(client)) return false;
  global.ygopro.stoc_send(client, "HS_PLAYER_CHANGE", { status: (client.pos << 4) | 10 });
  global.ygopro.stoc_send(client, "ERROR_MSG", { msg: 2, code: 0x10000000 | WHITE_DRAGON });
  return true;
});