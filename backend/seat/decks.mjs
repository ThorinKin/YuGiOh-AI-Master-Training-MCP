import { readFileSync, readdirSync, mkdirSync, renameSync, writeFileSync, unlinkSync, linkSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import Deck from "ygopro-deck-encode";

const directory = new URL("../decks/", import.meta.url);
const trash = new URL("../deck-trash/", import.meta.url);

function file(name) {
  if (typeof name !== "string" || !name || name !== name.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(name) ||
      name.startsWith(".") || name.endsWith(".") || /\.ydk$/i.test(name) || Buffer.byteLength(name) > 180) {
    throw new Error("Invalid deck name");
  }
  return new URL(encodeURIComponent(name + ".ydk"), directory);
}

export function listDecks() {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".ydk"))
    .map(entry => entry.name.slice(0, -4)).sort();
}

export function deckPath(name) {
  const path = file(name);
  if (!listDecks().includes(name)) throw new Error("Unknown deck: " + name);
  return path;
}

export function readDeck(path) {
  const deck = Deck.fromYdkString(readFileSync(path, "utf8"));
  if (deck.main.length < 40 || deck.main.length > 60 ||
      deck.extra.length > 15 || deck.side.length > 15) {
    throw new Error("Invalid deck size");
  }
  return deck;
}

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export function getDeck(name) {
  const bytes = readFileSync(deckPath(name));
  const { main, extra, side } = Deck.fromYdkString(bytes.toString("utf8"));
  return { name, version: hash(bytes), main, extra, side };
}

export function inventory() {
  const decks = listDecks().map(name => {
    const { version, main, extra, side } = getDeck(name);
    return { name, version, main: main.length, extra: extra.length, side: side.length };
  });
  return { decks, revision: hash(JSON.stringify(decks)) };
}

function checkVersion(name, version) {
  if (getDeck(name).version !== version) throw new Error("Deck changed. Read the current version first.");
}

export function saveDeck(name, cards, version) {
  const path = file(name);
  if (version !== undefined) checkVersion(name, version);
  const data = new Deck(cards).toYdkString();
  const temp = new URL("." + randomUUID() + ".tmp", directory);
  writeFileSync(temp, data, { flag: "wx", mode: 0o600 });
  try {
    if (version === undefined) linkSync(temp, path);
    else renameSync(temp, path);
  } finally {
    if (version === undefined) unlinkSync(temp);
  }
  return getDeck(name);
}

export function copyDeck(name, target) {
  const source = deckPath(name);
  linkSync(source, file(target));
  return getDeck(target);
}

export function removeDeck(name, version) {
  checkVersion(name, version);
  mkdirSync(trash, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  renameSync(deckPath(name), new URL(id + ".ydk", trash));
  return { removed: name, archive: id };
}

export function clearDecks(revision) {
  const current = inventory();
  if (current.revision !== revision) throw new Error("Deck list changed. List decks again.");
  mkdirSync(trash, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const archive = new URL(id + "/", trash);
  renameSync(directory, archive);
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    renameSync(archive, directory);
    throw error;
  }
  return { removed: current.decks.length, archive: id };
}