import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocketServer } from "ws";
import { joinLobby } from "../../backend/seat/lobby.mjs";

async function mockRoom(t, respond) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
  });
  server.on("connection", socket => {
    const frames = [];
    socket.on("message", data => {
      frames.push(data);
      if (frames.length === 2) respond(socket, frames);
    });
  });
  return "ws://127.0.0.1:" + server.address().port;
}

test("send player info before joining and wait for both room and seat", async t => {
  const url = await mockRoom(t, (socket, frames) => {
    assert.equal(frames[0][2], 0x10);
    assert.equal(frames[0].toString("utf16le", 3, 7), "AI");
    assert.equal(frames[1][2], 0x12);
    assert.equal(frames[1].readUInt16LE(3), 4962);
    assert.equal(frames[1].toString("utf16le", 11, 19), "test");
    socket.send(Buffer.from([1, 0, 0x12, 2]));
    socket.send(Buffer.from([0, 0x13, 1]));
  });
  const { socket, seat } = await joinLobby(url, "AI", "test");
  assert.equal(seat, 1);
  socket.close();
});

test("reject a server error instead of reporting a seat", async t => {
  const url = await mockRoom(t, socket => socket.send(Buffer.from([1, 0, 2])));
  await assert.rejects(joinLobby(url, "AI", "test"), /Server rejected/);
});
