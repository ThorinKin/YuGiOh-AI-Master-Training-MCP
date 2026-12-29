import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

test("deck writes and archives respect versions and never affect the source deck", async t => {
  const root = mkdtempSync(fileURLToPath(new URL("./.deck-test-", import.meta.url)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "decks"));
  mkdirSync(join(root, "seat"));
  const module = join(root, "seat", "decks.mjs");
  copyFileSync(new URL("../../backend/seat/decks.mjs", import.meta.url), module);
  const store = await import(pathToFileURL(module));
  const original = store.saveDeck("原版", { main: [73819701], extra: [], side: [] });
  const first = store.inventory();
  const copy = store.copyDeck("原版", "测试");
  assert.throws(() => store.saveDeck("../other", copy));
  assert.throws(() => store.saveDeck("原版", copy));
  assert.throws(() => store.clearDecks(first.revision));
  const updated = store.saveDeck("测试", { ...copy, side: [68468459] }, copy.version);
  assert.throws(() => store.removeDeck("测试", copy.version));
  assert.throws(() => store.saveDeck("测试", copy, copy.version));
  assert.deepEqual(store.getDeck("原版"), original);
  store.removeDeck("测试", updated.version);
  assert.equal(store.clearDecks(store.inventory().revision).removed, 1);
  assert.deepEqual(store.listDecks(), []);
});