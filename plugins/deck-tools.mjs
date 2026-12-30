import Deck from "ygopro-deck-encode";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { prepareSeat } from "../backend/seat/prepare.mjs";
import { inventory, getDeck, saveDeck, copyDeck, removeDeck, clearDecks } from "../backend/seat/decks.mjs";
import { cardName } from "../backend/seat/cards.mjs";

const name = z.string().min(1).max(180);
const version = z.string().regex(/^[a-f0-9]{64}$/);
const codes = z.array(z.number().int().min(1).max(0x7fffffff));
const cards = { main: codes.max(60), extra: codes.max(15), side: codes.max(15) };

export const formats = {
  OCG: { version: "2026.10", rule: 0, hash: 2892294049, prefix: "TIME0" },
  MD: { version: "2026.12.04", rule: 5, hash: 2666390032, prefix: "OT,TM0,LF106" }
};
export const formatSchema = z.enum(["OCG", "MD"]).default("OCG");

export function roomName(format, id) {
  const prefix = formats[format].prefix;
  return prefix + "#" + id.slice(0, 18 - prefix.length);
}

export function verifyRules(info, format) {
  const rules = formats[format];
  const hash = info?.lflist >>> 0;
  if (hash !== rules.hash || info?.no_check_deck || info?.rule !== rules.rule || info?.time_limit !== 0) {
    throw new Error("Referee rules mismatch for " + format);
  }
  return { format, version: rules.version, hash };
}

export async function validateDeck(deck, format) {
  const id = randomUUID().slice(0, 8);
  const ready = Promise.withResolvers();
  const seat = await prepareSeat("ws://127.0.0.1:7977", "Check" + id, roomName(format, id), deck, event => {
    if (event.type === "error") ready.resolve(event);
    if (event.type === "ready" && event.ready && event.seat === 0) ready.resolve(event);
  });
  const timer = setTimeout(() => ready.resolve(null), 5000);
  try {
    const banlist = verifyRules(seat.info, format);
    const result = await ready.promise;
    if (!result) throw new Error("Referee did not return a deck verdict");
    if (result.type === "error" && !result.deckError) throw new Error(result.message);
    const error = result.deckError;
    return { valid: !error, banlist, ...(error && { error: { ...error, name: cardName(error.card) } }) };
  } finally {
    clearTimeout(timer);
    seat.socket.close();
  }
}

export function registerDeckTools(server, reply, guard, download) {
  const tool = (name, description, inputSchema, action) => {
    server.registerTool(name, { description, inputSchema }, async args => {
      guard();
      return reply(await action(args));
    });
  };
  tool("import_deck", "Register a new deck after referee validation. Use name, format (MD or OCG), and main, extra, side arrays of numeric card IDs. No overwrite. Invalid decks are never saved.", {
    name, format: z.enum(["MD", "OCG"]), ...cards, main: codes.min(40).max(60)
  }, async ({ name, format, main, extra, side }) => {
    const deck = { main, extra, side };
    const unknown = [...new Set([...main, ...extra, ...side])].filter(code => !cardName(code));
    if (unknown.length) return { saved: false, valid: false, unknown };
    const verdict = await validateDeck(deck, format);
    guard();
    if (!verdict.valid) return { saved: false, ...verdict };
    const { version } = saveDeck(name, deck);
    return { saved: true, name, version, ...verdict, counts: { main: main.length, extra: extra.length, side: side.length } };
  });
  tool("export_deck", "Export the current deck as YDK. Use ydk verbatim to create a downloadable file with ChatGPT file tools. The direct downloadUrl works only on a machine with the SSH forward to port 18793. Do not publish private decks.", {
    name, version: version.optional()
  }, ({ name, version }) => {
    const deck = getDeck(name);
    if (version && deck.version !== version) throw new Error("Deck changed. Read the current version first.");
    const filename = name + ".ydk";
    const ydk = new Deck(deck).toYdkString();
    return { filename, version: deck.version, ydk, ...download(filename, ydk) };
  });
  tool("list_decks", "List shared decks and their versions. Unavailable during blind play.", {}, inventory);
  tool("read_deck", "Read a deck by name, including main, extra, side and version.", { name }, args => getDeck(args.name));
  tool("validate_deck", "Check a saved deck with the actual MD or OCG referee. Uses a temporary room and does not play.", {
    name, format: formatSchema
  }, async args => {
    const deck = getDeck(args.name);
    return { name: deck.name, version: deck.version, ...await validateDeck(deck, args.format) };
  });
  tool("save_deck", "Create a new deck from card-code arrays. Drafts may be incomplete. Never overwrites an existing deck.", {
    name, ...cards
  }, args => saveDeck(args.name, args));
  tool("copy_deck", "Save a copy under a new name.", { name, target: name }, args => copyDeck(args.name, args.target));
  tool("edit_deck", "Replace the three card lists of any deck. Supply the version from read_deck to prevent stale edits.", {
    name, version, ...cards
  }, args => saveDeck(args.name, args, args.version));
  tool("delete_deck", "Move a named deck to the server archive, only when explicitly requested. Supply its current version.", {
    name, version
  }, args => removeDeck(args.name, args.version));
  tool("clear_decks", "Archive ALL shared decks only on explicit user request. Supply the revision from list_decks and confirm ALL.", {
    revision: version, confirm: z.literal("ALL")
  }, args => clearDecks(args.revision));
}
