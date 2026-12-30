import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseDocument } from "yaml";
import { z } from "zod";

const repository = "ThorinKin/YuGiOh-AI-Master-Training-MCP";
const path = "knowledge/YGO_Strategy_KB.yaml";
const endpoint = "https://api.github.com/repos/" + repository + "/contents/" + path;
const sections = [
  "general.recognition", "general.decision", "general.handtrap", "cards", "engines",
  "deck_index", "routes", "matchups", "research_queue.priorities", "reviews",
  "sources", "formats", "deck_revisions", "experiments"
];
const maps = new Set(["sources", "formats", "deck_revisions", "experiments"]);
const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/);
const section = z.enum(sections);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const update = z.object({
  section, id,
  record: z.record(z.unknown()).describe("New or changed top-level fields, excluding id. Nested values replace existing values.")
}).strict();
const tokenPath = new URL("../.github-token", import.meta.url);

function token() {
  try { return readFileSync(tokenPath, "utf8").trim(); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return "";
  }
}

async function github(method, body) {
  const key = token();
  if (method === "PUT" && !key) throw new Error("GitHub write access has not been configured");
  const response = await fetch(endpoint + (method === "GET" ? "?ref=main" : ""), {
    method, redirect: "error", signal: AbortSignal.timeout(15000),
    headers: {
      Accept: "application/vnd.github+json", "Content-Type": "application/json",
      "User-Agent": "YGO-Training-MCP", "X-GitHub-Api-Version": "2022-11-28",
      ...(key && { Authorization: "Bearer " + key })
    },
    body: JSON.stringify(body)
  });
  if (response.status === 409 || response.status === 422) {
    throw new Error("GitHub rejected the update. Read the latest SHA and review conflicts before retrying.");
  }
  if (!response.ok) throw new Error("GitHub HTTP " + response.status);
  return response.json();
}

function parse(text) {
  const doc = parseDocument(text, { uniqueKeys: true, version: "1.2" });
  if (doc.errors.length || doc.warnings.length) throw new Error("Invalid strategy YAML");
  const data = doc.toJS({ maxAliasCount: 0 });
  if (data.meta?.schema_version !== "1.1" || !/^\d+\.\d+\.\d+$/.test(data.meta.revision)) {
    throw new Error("Unsupported strategy schema or revision");
  }
  const records = new Map();
  for (const name of sections) {
    const [root, child] = name.split(".");
    const group = child ? data[root]?.[child] : data[root];
    if (!group || Array.isArray(group) === maps.has(name)) throw new Error("Invalid section " + name);
    const entries = maps.has(name) ? Object.entries(group) : group.map(row => [row.id, row]);
    for (const [key, value] of entries) {
      if (!value || typeof value !== "object" || Array.isArray(value) || !id.safeParse(key).success || records.has(key)) throw new Error("Invalid or duplicate ID " + key);
      records.set(key, { section: name, id: key, record: value });
    }
  }
  return { doc, data, records };
}

const references = {
  deck: "deck_index", deck_id: "deck_index", against_deck: "deck_index",
  engines: "engines", against_engine: "engines", routes: "routes", parent_route: "routes",
  used_routes: "routes", evidence: "sources", sources: "sources", format_ref: "formats",
  format_refs: "formats", parent_revision_id: "deck_revisions", baseline_revision_id: "deck_revisions",
  candidate_revision_id: "deck_revisions", review_ids: "reviews"
};

function checkReferences(records) {
  for (const row of records.values()) {
    for (const [field, target] of Object.entries(references)) {
      const value = row.record[field];
      if (value == null) continue;
      for (const key of [value].flat()) {
        if (records.get(key)?.section !== target) throw new Error(row.id + " has invalid " + field + " reference " + key);
      }
    }
  }
}

function checkPublic(value, depth = 0) {
  if (depth > 16) throw new Error("Record nested too deeply");
  if (typeof value === "string" && /github_pat_|gh[pousr]_|sk-[a-z0-9_-]{12,}|TIME0#|TM0,LF\d+#|Bearer\s+|-----BEGIN .*PRIVATE KEY/i.test(value)) {
    throw new Error("Private credential or room code detected");
  }
  if (typeof value === "number" && !Number.isSafeInteger(value) && Number.isInteger(value)) {
    throw new Error("Use strings for large integers");
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (/^(?:__proto__|constructor|prototype|seat_?key|room|password|token|secret|api_?key|authorization|opponent_?hand|hidden_?cards)$/i.test(key)) {
      throw new Error("Forbidden field " + key);
    }
    checkPublic(item, depth + 1);
  }
}

export function mergeKnowledge(text, upserts, change) {
  const { doc, data, records } = parse(text);
  const seen = new Set();
  const date = new Date().toISOString().slice(0, 10);
  const revision = data.meta.revision.replace(/\d+$/, n => String(Number(n) + 1));
  checkPublic(change);
  for (const item of upserts) {
    const { section, id, record } = update.parse(item);
    if (seen.has(id) || (records.has(id) && records.get(id).section !== section)) {
      throw new Error("Duplicate or moved ID " + id);
    }
    seen.add(id);
    checkPublic(record);
    if (!Object.keys(record).length || Object.hasOwn(record, "id")) throw new Error("Invalid record " + id);
    const keys = section.split(".");
    const current = records.get(id)?.record;
    if (current && ["reviews", "deck_revisions"].includes(section)) throw new Error("Historical record is immutable: " + id);
    const merged = { ...current, ...record };
    if (section === "routes") {
      merged.updated = date;
      if (!merged.deck || !merged.title || !Object.hasOwn(data.meta.validation_status, merged.status)) {
        throw new Error("Routes require deck, title and a valid status");
      }
      if (merged.status === "verified_live" && !merged.duelId && !merged.replay && !merged.verified_duel_id) {
        throw new Error("verified_live requires a duelId or replay");
      }
    }
    if (section === "reviews") {
      if (!merged.duelId || !["win", "loss", "draw", "unknown"].includes(merged.result)) throw new Error("Review requires duelId and result");
      doc.setIn(["meta", "last_reviewed_duel_id"], merged.duelId);
    }
    if (maps.has(section)) doc.setIn([...keys, id], merged);
    else if (current) {
      const group = doc.getIn(keys, true);
      const index = group.items.findIndex(row => row.get("id") === id);
      for (const [field, value] of Object.entries(merged)) {
        if (value !== current[field]) doc.setIn([...keys, index, field], value);
      }
    } else doc.getIn(keys, true).add({ id, ...merged });
  }
  doc.setIn(["meta", "revision"], revision);
  doc.setIn(["meta", "updated_at"], date);
  doc.get("changelog", true).add({ revision, date, change });
  const output = doc.toString({ lineWidth: 0, indentSeq: false });
  const result = parse(output);
  checkReferences(result.records);
  for (const [key, row] of records) {
    if (!seen.has(key) && JSON.stringify(row) !== JSON.stringify(result.records.get(key))) {
      throw new Error("Unexpected change to " + key);
    }
  }
  if (Buffer.byteLength(output) > 1000000) throw new Error("Strategy file exceeds 1 MB");
  return output;
}

export async function read() {
  const file = await github("GET");
  if (file.encoding !== "base64" || !sha.safeParse(file.sha).success) throw new Error("Unexpected GitHub file response");
  const bytes = Buffer.from(file.content, "base64");
  const hash = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
  if (hash !== file.sha) throw new Error("GitHub file integrity check failed");
  const text = bytes.toString("utf8");
  const { records, data } = parse(text);
  return { text, records, meta: {
    sha: file.sha, revision: data.meta.revision, updated_at: data.meta.updated_at,
    last_reviewed_duel_id: data.meta.last_reviewed_duel_id, writeConfigured: Boolean(token())
  }};
}

export function registerKnowledgeTools(server, reply, guard, write, frozenRead) {
  server.registerTool("kb_read", {
    description: "Read public GitHub strategy records by stable IDs, section or search terms. No filters returns a compact index. Use sha for kb_update. Before joining a blind room, pass frozenRoom to read only its pre-game snapshot. Locked after joining.",
    inputSchema: {
      frozenRoom: z.string().max(19).optional(),
      ids: z.array(id).min(1).max(20).optional(), section: section.optional(),
      query: z.string().trim().min(1).max(100).optional(),
      offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(10)
    }
  }, async args => {
    const frozen = args.frozenRoom !== undefined;
    if (!frozen) guard();
    const { records, meta } = frozen ? frozenRead(args.frozenRoom) : await read();
    if (!frozen) guard();
    const rows = [...records.values()].filter(row =>
      (!args.ids || args.ids.includes(row.id)) && (!args.section || row.section === args.section) &&
      (!args.query || JSON.stringify(row).toLowerCase().includes(args.query.toLowerCase())));
    const selected = rows.slice(args.offset, args.offset + args.limit).map(row => {
      if (args.ids || args.query || args.section) return row;
      const { title, name, server_name, status, deck } = row.record;
      return { id: row.id, section: row.section, title: title ?? name ?? server_name, status, deck };
    });
    const next = args.offset + selected.length;
    return reply({ ...meta, ...(frozen && { frozen: true, writeConfigured: false }), total: rows.length, nextOffset: next < rows.length ? next : null,
      missing: args.ids?.filter(key => !records.has(key)), records: selected });
  });
  server.registerTool("kb_update", {
    description: "Update public strategies in main by stable ID. Read kb_read first. Pass its sha, change summary, and upserts [{section,id,record}]. Top-level fields merge, arrays and nested fields replace. Never include credentials, hidden information or private deck lists. On conflicts reread and reconcile.",
    inputSchema: { sha, change: z.string().trim().min(1).max(300), upserts: z.array(update).min(1).max(20), dryRun: z.boolean().default(false) }
  }, async args => {
    guard();
    const base = await read();
    if (args.sha !== base.meta.sha) throw new Error("Stale SHA. Read latest records and reconcile before retrying.");
    const text = mergeKnowledge(base.text, args.upserts, args.change);
    const ids = args.upserts.map(item => item.id);
    guard();
    if (args.dryRun) return reply({ dryRun: true, written: false, ids, baseSha: args.sha, revision: parse(text).data.meta.revision });
    const result = await write(() => github("PUT", {
      message: "Update YGO strategies: " + ids.join(", "), branch: "main", sha: args.sha,
      content: Buffer.from(text).toString("base64")
    }));
    const committed = result.content.sha;
    const latest = await read().catch(() => null);
    return reply({ written: true, verified: latest?.meta.sha === committed && latest.text === text,
      commit: result.commit.sha, sha: committed, latestSha: latest?.meta.sha ?? null, ids, revision: parse(text).data.meta.revision });
  });
}
