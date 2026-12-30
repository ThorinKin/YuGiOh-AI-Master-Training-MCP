import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { z } from "zod";
import { openDuel } from "../backend/seat/duel.mjs";
import { createVision } from '../backend/seat/vision.mjs';
import { lookupCard } from "../backend/seat/cards.mjs";
import { planInput, planSchema } from "../backend/seat/plan.mjs";
import { registerDeckTools, formatSchema, roomName, verifyRules } from "./deck-tools.mjs";
import { registerKnowledgeTools, read as readKnowledge } from "./knowledge.mjs";
import { download, serveDownloads } from "./downloads.mjs";
import { conversation, checkGuest, resolveBlind, credentials } from "./seat-binding.mjs";
import { deckPath } from "../backend/seat/decks.mjs";

import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
const reply = data => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const sinceSchema = z.string().max(80).optional().describe("Previous cursor. Omit for a full board.");
const positive = z.number().int().positive();
const chainMode = z.enum(["smart", "all"]).describe("smart skips a single optional free-chain effect when the referee has no timing hint. all asks every optional chain. Both accept unique responses.");
const effectId = z.number().int().nonnegative();
const strategy = z.discriminatedUnion("type", [
  z.object({ type: z.literal("attackPass"), card: positive, effect: effectId }).strict(),
  z.object({ type: z.literal("respond"), card: positive, effect: effectId, against: positive }).strict()
]).describe("One call only. attackPass: during this direct attack skip only the specified sole optional effect. respond: activate the exact card/effect once if the next opposing chain link is against (card code). Stops at any new choice or unexpected event.");

const seatKey = z.string().uuid().optional().describe("Private seat key returned by blind open_room or join_room. Never share it.");
const seats = new Map();
let match;
let opening = false;
let writingKnowledge = false;
let lastResult;

function seat(key, meta) {
  if (key || match?.blind) return resolveBlind(seats, key, meta);
  if (opening) throw new Error("Room is opening");
  if (!match && seats.size) {
    const owner = conversation(meta);
    if (owner) return [...seats.values()].find(session => session.owner === owner);
  }
  return match?.host;
}

function status(session, since, compact) {
  if (!session?.player) return { status: "idle", ...(session?.result ?? lastResult) };
  const { hand, opponentHandCount, ...state } = session.player.state;
  return { ...state, ...session.vision(session.player.snapshot(), since, state, compact) };
}

async function writeKnowledge(action) {
  deckGuard();
  if (writingKnowledge) throw new Error("Another strategy update is in progress");
  writingKnowledge = true;
  try { return await action(); }
  finally { writingKnowledge = false; }
}

function deckGuard() {
  if (opening || match?.blind) throw new Error("Shared deck tools are locked during blind play");
}

async function connectSeat(game, deck, guest) {
  const key = game.blind ? randomUUID() : undefined;
  const id = guest ? game.id + "-B" : game.id;
  const log = createLog(id);
  const session = { key, log, vision: createVision() };
  const ready = Promise.withResolvers();
  const signal = () => {
    if (session.player?.state.ready || session.player?.state.error) ready.resolve();
    session.wake?.();
  };
  const path = deckPath(deck);
  log("open", { deck, room: game.room, format: game.format });
  const player = await openDuel("ws://127.0.0.1:7977", "AI" + id, game.room, path, signal, log);
  session.player = player;
  player.state.duelId = game.id;
  player.state.blind = game.blind;
  player.socket.onclose = () => {
    player.stopPolicy();
    const { lp, result, reason, reasonText, automatic, error, plan } = player.state;
    session.result = { duelId: game.id, result: result ?? "unknown", reason, reasonText, lp, automatic, error, plan };
    log("close", session.result);
    session.result.metrics = log.metrics;
    session.player = undefined;
    if (!game.blind) lastResult = session.result;
    if (match === game && !game.host?.player && !game.guest?.player) match = undefined;
    ready.resolve();
    signal();
  };
  const timer = setTimeout(() => ready.resolve(), 5000);
  try {
    player.state.banlist = verifyRules(player.info, game.format);
    if (player.seat !== (guest ? 1 : 0) || player.host === guest) throw new Error("Unexpected seat");
    signal();
    await ready.promise;
    if (!session.player || !player.state.ready || player.state.error) {
      throw new Error(player.state.error ?? "Referee did not confirm readiness");
    }

    return session;
  } catch (error) {
    player.socket.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function active(key, meta) {
  const session = seat(key, meta);
  if (!session?.player) throw new Error("No active seat");
  if (session.wake) throw new Error("A wait is already pending");
  return session;
}

function createLog(id) {
  const started = performance.now();
  let prompted;
  let submitted = 0;
  const metrics = {
    calls: {}, planSubmittedSteps: 0, autoPassCount: 0, planPauseReasons: {},
    timeoutCount: 0, responseBytes: 0, promptToResponseMs: 0, toolElapsedMs: 0
  };
  let failed = false;
  function log(event, data) {
    if (event === "prompt") prompted = performance.now();
    if (event === "send") {
      metrics.promptToResponseMs += Math.round(performance.now() - prompted);
      if (data.reason && data.reason !== "连续计划" && data.selected?.action === "PASS") metrics.autoPassCount++;
    }
    if (event === "run_plan") submitted = 0;
    if (event === "plan_step") {
      metrics.planSubmittedSteps += data.submitted - submitted;
      submitted = data.submitted;
    }
    if (event === "plan_stop" && data.status === "paused") {
      const reason = data.detail?.reason ?? data.detail;
      metrics.planPauseReasons[reason] = (metrics.planPauseReasons[reason] ?? 0) + 1;
    }
    if (event === "tool_result" && data.status === "waiting") metrics.timeoutCount++;
    if (event === "result" || event === "close") metrics.durationSeconds ??= Math.round((performance.now() - started) / 1000);
    if (failed) return;
    try {
      mkdirSync("duel-logs", { recursive: true, mode: 0o700 });
      appendFileSync("duel-logs/" + id + ".jsonl",
        JSON.stringify({ time: new Date().toISOString(), event, ...data }) + "\n", { mode: 0o600 });
    } catch {
      failed = true;
      console.error("Duel log unavailable", id);
    }
  }
  log.metrics = metrics;
  return log;
}

function seatReply(session, tool, data, started = performance.now()) {
  if (!session) return reply(data);
  const metrics = session.log.metrics;
  metrics.calls[tool] = (metrics.calls[tool] ?? 0) + 1;
  metrics.toolElapsedMs += Math.round(performance.now() - started);
  const response = reply(data.result ? { ...data, metrics } : data);
  metrics.responseBytes += Buffer.byteLength(response.content[0].text);
  return response;
}

async function waitForDecision(session, seconds, since, abort, { submitted = false, planId, compact } = {}) {
  const started = performance.now();
  const current = session.player;
  const ready = current?.state.bothReady;
  const pending = Promise.withResolvers();
  session.wake = () => {
    if (session.player !== current || current.state.prompt || current.state.error || current.state.result ||
        current.state.unsupported || current.state.bothReady !== ready ||
        (planId && current.state.plan?.status !== "running")) pending.resolve(false);
  };
  const cancel = () => {
    current?.stopPolicy();
    pending.resolve(true);
  };
  const timer = setTimeout(cancel, seconds * 1000);
  abort.addEventListener("abort", cancel, { once: true });
  if (abort.aborted) cancel();
  session.wake();
  try {
    const timedOut = await pending.promise;
    if (timedOut && planId) current.stopPolicy();
    const data = { ...status(session, since, compact), ...(submitted && { submitted: true }) };
    if (timedOut && session.player === current && current) data.status = "waiting";
    session.log("tool_result", { cursor: data.cursor, status: data.status, prompt: data.prompt?.id, result: data.result });
    return seatReply(session, planId ? "run_plan" : submitted ? "act" : "wait", data, started);
  } finally {
    current?.stopPolicy();
    clearTimeout(timer);
    abort.removeEventListener("abort", cancel);
    session.wake = undefined;
  }
}

function frozenRead(room) {
  if (opening || !match?.blind || match.room !== room || match.guest || !match.host.player || !match.frozen) {
    throw new Error("No pre-game strategy snapshot available");
  }
  return match.frozen;
}

function registerTools(server) {
  registerDeckTools(server, reply, deckGuard, download);
  registerKnowledgeTools(server, reply, deckGuard, writeKnowledge, frozenRead);
  server.registerTool("open_room", {
    description: "Open an untimed room with your deck. For two AI players set blind:true. Share only room with the opponent and spectator. If seatBound is true, continue in the same conversation without seatKey. Otherwise keep seatKey private and pass it on all duel calls. Pick decks before opening: shared deck tools lock during blind play.",
    inputSchema: { deck: z.string().min(1), format: formatSchema, blind: z.boolean().default(false) }
  }, async ({ deck, format, blind }, { _meta }) => {
    if (opening || match) throw new Error("Already in a room");
    if (blind && writingKnowledge) throw new Error("Wait for the strategy update before blind play");
    opening = true;
    try {
      const id = randomUUID().slice(0, 8);
      const game = { id, room: roomName(format, id), format, blind };
      if (blind) game.frozen = await readKnowledge().catch(() => null);
      game.host = await connectSeat(game, deck, false);
      if (blind) game.host.owner = conversation(_meta);
      match = game;
      lastResult = undefined;
      seats.clear();
      if (game.host.key) seats.set(game.host.key, game.host);
      return seatReply(game.host, "open_room", { room: game.room, ...credentials(game.host), ...status(game.host),
        ...(blind && { frozenRevision: game.frozen?.meta.revision ?? null }) });
    } finally {
      opening = false;
    }
  });

  server.registerTool("join_room", {
    description: "Join a blind game using its exact room password and your own preselected deck. If seatBound is true, keep using the same conversation. Otherwise pass your private seatKey on every duel call. Only the host starts the duel.",
    inputSchema: { room: z.string().max(19), deck: z.string().min(1) }
  }, async ({ room, deck }, { _meta }) => {
    const game = match;
    if (opening || !game?.blind || game.room !== room || !game.host?.player || game.guest) {
      throw new Error("Blind room unavailable");
    }
    const owner = conversation(_meta);
    checkGuest(game.host, owner);
    opening = true;
    try {
      const guest = await connectSeat(game, deck, true);
      if (match !== game || !game.host.player) {
        guest.player.socket.close();
        throw new Error("Host disconnected");
      }
      guest.owner = owner;
      game.guest = guest;
      game.frozen = undefined;
      seats.set(guest.key, guest);
      return seatReply(guest, "join_room", { ...credentials(guest), ...status(guest) });
    } finally {
      opening = false;
    }
  });

  server.registerTool("state", {
    description: "Read the seat and current decision. Board self/opponent are relative to player. Action side and where are relative to the AI. Read the Chinese location label before choosing. Human labels are one-based, raw slots are zero-based, extraZones are from self left to right, fromTop starts at 1. Null is empty, a card without code is unknown. With since and compact:true, apply gravePatch by splicing grave at zero-based start, deleting deleteCount and inserting insert. Otherwise replace changed zones, clear null zones and apply changedCopies as absolute counts (0 removes).",
    inputSchema: { since: sinceSchema, seatKey, compact: z.boolean().optional() }
  }, async ({ since, seatKey, compact }, { _meta }) => {
    const session = seat(seatKey, _meta);
    return seatReply(session, "state", status(session, since, compact));
  });

  server.registerTool("card", {
    description: "Look up card text and stats by exact Chinese name or numeric card code.",
    inputSchema: { query: z.union([positive, z.string().min(1)]) }
  }, async ({ query }) => reply(lookupCard(query)));

  server.registerTool("start", { description: "Start only when both players have readied. In blind play only the host may start.", inputSchema: { seatKey } }, async ({ seatKey }, { _meta }) => {
    const session = active(seatKey, _meta);
    const { player } = session;
    if (match.blind && (!match.guest?.player || player !== match.host.player)) throw new Error("Only the blind host can start after both AIs join");
    if (!player?.start()) throw new Error("Both players must be ready");
    return seatReply(session, "start", { submitted: true });
  });

  server.registerTool("act", {
    description: "Use the latest prompt ID and action ID(s). For announce-card, submit the card code, never the list index. Check side, where and warnings. Set waitSeconds: 12 to submit and read the next decision in one call. This enables unique responses and smart chaining. Use chainMode: all to ask every optional chain. For a direct attack, optionally set strategy: {type:'attackPass',card,effect} using the exact CHAIN card and effect. For a single conditional activation use {type:'respond',card,effect,against}. Review automatic for reasons. After an error call state before retrying.",
    inputSchema: {
      seatKey,
      prompt: positive,
      action: z.union([z.number().int().nonnegative(), z.array(z.number().int().nonnegative()).max(255)]),
      waitSeconds: positive.max(45).optional(),
      since: sinceSchema,
      compact: z.boolean().optional(),
      chainMode: chainMode.optional(),
      strategy: strategy.optional()
    }
  }, async (args, { signal: abort, _meta }) => {
    const session = active(args.seatKey, _meta);
    const { player, log } = session;
    if (abort.aborted) throw new Error("Cancelled");
    const { prompt, action, waitSeconds, since, chainMode, strategy } = args;
    log("act", { ...args, seatKey: undefined });
    if (!waitSeconds && !strategy && !chainMode) {
      player.act(prompt, action);
      return seatReply(session, "act", { submitted: true });
    }
    player.submit(prompt, action, chainMode ?? "smart", strategy);
    return waitForDecision(session, waitSeconds ?? 12, since, abort, { submitted: true, compact: args.compact });
  });

  server.registerTool("run_plan", {
    description: "Execute an ordered duel plan against live prompts. Start with the latest duelId and prompt. Each step selects by action/card/effect/side/zone/slot, never future option IDs. Use kind and optional phase, turn, hint or chainCard to guard steps. optional:true allows a missing step only if a later step uniquely matches. For effect or chain use activate:{card,effect,zone} to match YES or CHAIN. passRules:[{card,effect,zone,phase,turn,chainEmpty}] authorizes PASS only if every effect matches. compact:true enables gravePatch. Only uniquely matched selections are sent. By default stop on opponent effects or turn changes. continueAgainst authorizes named card codes; onOpponent continue accepts all, but unmatched prompts and negations stop execution. passOptional explicitly permits passing unmatched optional chains. Returns plan.submitted (sent steps), plan.status and the latest prompt. Authorization expires at timeout, cancellation or pause. Read state before resubmitting.",
    inputSchema: { ...planInput.shape, seatKey }
  }, async (args, { signal: abort, _meta }) => {
    const session = active(args.seatKey, _meta);
    const { player, log } = session;
    if (abort.aborted) throw new Error("Cancelled");
    const { seatKey, ...input } = args;
    const plan = planSchema.parse(input);
    const id = randomUUID();
    log("run_plan", { id, ...plan });
    player.runPlan(plan, id);
    return waitForDecision(session, plan.seconds, plan.since, abort, { planId: id, compact: plan.compact });
  });

  server.registerTool("wait", {
    description: "Wait for a decision or room change. Use since to return changes. Optional chainMode: smart enables automatic unique replies and skips low-priority optional chains during this call only.",
    inputSchema: { seatKey, compact: z.boolean().optional(), seconds: positive.max(150).default(45), since: sinceSchema, chainMode: chainMode.optional() }
  }, async ({ seconds, since, chainMode, seatKey, compact }, { signal: abort, _meta }) => {
    const session = seat(seatKey, _meta);
    const player = session?.player;
    if (!player || player.state.prompt || player.state.error || player.state.result || player.state.unsupported) return seatReply(session, "wait", status(session, since, compact));
    if (session.wake) throw new Error("A wait is already pending");
    session.log("wait", { seconds, since, chainMode });
    if (chainMode && !abort.aborted) player.setMode(chainMode);
    return waitForDecision(session, seconds, since, abort, { compact });
  });

  server.registerTool("leave", { description: "Disconnect only your AI seat.", inputSchema: { seatKey } }, async ({ seatKey }, { _meta }) => {
    const session = seat(seatKey, _meta);
    const player = session?.player;
    player?.socket.close();
    return seatReply(session, "leave", { closing: Boolean(player) });
  });

}
const key = Buffer.from("Bearer " + readFileSync(".mcp-key", "utf8").trim());
const tunnelMode = process.argv.includes("--tunnel");
let transport;

async function handleTunnelRequest(req, res, body) {
  // ChatGPT can discover or invoke tools without a preceding MCP initialization.
  // Each request gets its own transport. Blind seats are selected by an explicit key.
  const server = new McpServer({ name: "NeosDuel", version: "0.6.0" });
  registerTools(server);
  const stateless = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(stateless);
  try {
    await stateless.handleRequest(req, res, body);
  } finally {
    await server.close();
  }
}

const http = createServer(async (req, res) => {
  const provided = Buffer.from(req.headers.authorization || "");
  if (provided.length !== key.length || !timingSafeEqual(key, provided)) {
    res.writeHead(401).end();
    return;
  }
  if (req.url !== "/mcp") {
    res.writeHead(404).end();
    return;
  }
  try {
    if (!tunnelMode && transport) {
      await transport.handleRequest(req, res);
      return;
    }
    if (req.method !== "POST" || req.headers["mcp-session-id"]) return res.writeHead(404).end();
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 65536) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (tunnelMode) {
      await handleTunnelRequest(req, res, body);
      return;
    }
    if (!isInitializeRequest(body) || transport) return res.writeHead(409).end();
    const server = new McpServer({ name: "NeosDuel", version: "0.6.0" });
    registerTools(server);
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID, enableJsonResponse: true
    });
    server.server.onclose = () => { transport = undefined; };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
const downloads = serveDownloads(deckGuard);
http.listen(tunnelMode ? 18791 : 18790, "127.0.0.1", () => console.log("MCP ready"));
function shutdown() {
  match?.host?.player?.socket.close();
  match?.guest?.player?.socket.close();
  downloads.close();
  http.close();
  http.closeAllConnections();
}
if (tunnelMode) process.on("SIGTERM", shutdown);
else {
  process.stdin.on("end", shutdown);
  process.stdin.resume();
}
