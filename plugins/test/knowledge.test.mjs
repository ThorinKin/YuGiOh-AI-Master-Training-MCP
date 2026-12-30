import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parse } from "yaml";
import { mergeKnowledge, registerKnowledgeTools } from "../knowledge.mjs";

const original = readFileSync(new URL("../../knowledge/YGO_Strategy_KB.yaml", import.meta.url), "utf8");
const patch = { section: "general.decision", id: "GEN-004", record: { notes: "对手有补点时复核" } };

test("update only the intended record, preserving its fields and existing references", () => {
  const old = parse(original);
  const updated = parse(mergeKnowledge(original, [patch], "补充判断"));
  assert.equal(updated.meta.revision, old.meta.revision.replace(/\d+$/, n => String(+n + 1)));
  assert.equal(updated.changelog.at(-1).change, "补充判断");
  assert.deepEqual(updated.general.decision[0], { ...old.general.decision[0], ...patch.record });
  assert.deepEqual(updated.routes, old.routes);
  assert.deepEqual(updated.sources, old.sources);
});

test("reject duplicate IDs, invalid links, private data, and changes to historical evidence", () => {
  const update = (...items) => mergeKnowledge(original, items, "test");
  assert.throws(() => update(patch, patch), /Duplicate/);
  assert.throws(() => update({ ...patch, record: { evidence: ["S-MISSING"] } }), /invalid evidence/);
  assert.throws(() => update({ ...patch, record: { notes: { seatKey: "private" } } }), /Forbidden/);
  assert.throws(() => update({ ...patch, record: { notes: "TIME0#test" } }), /room code/);
  assert.throws(() => update({ section: "reviews", id: "REV-0001", record: { result: "win" } }), /immutable/);
});

test("knowledge calls stop during blind play and stale SHA never reaches PUT", async t => {
  const methods = [];
  const handlers = {};
  let locked = false;
  const bytes = Buffer.from(original);
  const file = { encoding: "base64", content: bytes.toString("base64"),
    sha: createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex") };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    methods.push(options.method);
    return Response.json(file);
  });
  registerKnowledgeTools({ registerTool: (name, spec, action) => { handlers[name] = action; } },
    data => data, () => { if (locked) throw new Error("blind"); }, action => action());
  const data = await handlers.kb_read({ ids: [patch.id], offset: 0, limit: 10 });
  assert.equal(data.records[0].id, patch.id);
  const args = { sha: file.sha, change: "test", upserts: [patch] };
  assert.equal((await handlers.kb_update({ ...args, dryRun: true })).written, false);
  await assert.rejects(handlers.kb_update({ ...args, sha: "0".repeat(40) }), /Stale SHA/);
  locked = true;
  await assert.rejects(handlers.kb_read({}), /blind/);
  await assert.rejects(handlers.kb_update(args), /blind/);
  assert.deepEqual(methods, ["GET", "GET", "GET"]);
});
test("all deck tools register before any requests", async () => {
  const { registerDeckTools } = await import("../deck-tools.mjs");
  const names = [];
  registerDeckTools({ registerTool: name => names.push(name) }, data => data, () => {}, () => {});
  assert.ok(names.includes("import_deck"));
  assert.ok(names.includes("export_deck"));
  assert.equal(names.length, new Set(names).size);
});
