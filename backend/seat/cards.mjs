import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const data = new URL("../ygopro/", import.meta.url);
const db = new DatabaseSync(fileURLToPath(new URL("cards.cdb", data)), { readOnly: true });
// SQLite setcode is a packed 64-bit mask. Only read fields used by the seat.
const byId = db.prepare(`
  SELECT texts.*, datas.type, datas.atk, datas.def, datas.level, datas.race, datas.attribute
  FROM texts JOIN datas USING(id)
  WHERE id = ?
`);
const byName = db.prepare("SELECT id FROM texts WHERE name = ? ORDER BY id");
const system = new Map();
for (const line of readFileSync(new URL("strings.conf", data), "utf8").split(/\r?\n/)) {
  const match = line.match(/^!system (\d+) (.*)$/);
  if (match) system.set(Number(match[1]), match[2]);
}
const cache = new Map();
function record(code) {
  if (!cache.has(code)) cache.set(code, byId.get(code));
  return cache.get(code);
}

export function cardType(code) {
  return record(code)?.type;
}

export function cardName(code) {
  return code ? record(code)?.name : undefined;
}

export function effectText(id) {
  if (!id) return undefined;
  if (id < 10000) return system.get(id);
  return record(id >>> 4)?.["str" + ((id & 15) + 1)] || undefined;
}

export function lookupCard(query) {
  const codes = typeof query === "string" ? byName.all(query).map(row => row.id) : [query];
  const unique = new Set();
  const records = codes.map(record).filter(c => {
    if (!c) return false;
    const key = JSON.stringify([c.name, c.desc, c.type, c.atk, c.def, c.level, c.race, c.attribute]);
    if (unique.has(key)) return false;
    unique.add(key);
    return true;
  });
  return records.map(c => ({
    code: c.id, name: c.name, text: c.desc, type: c.type,
    ...(c.type & 1 ? {
      atk: c.atk, def: c.def, level: c.level & 255,
      race: system.get(1020 + Math.log2(c.race)), attribute: system.get(1010 + Math.log2(c.attribute))
    } : {}),
    effects: Array.from({ length: 16 }, (_, i) => ({ id: c.id * 16 + i, text: c["str" + (i + 1)] }))
      .filter(e => e.text)
  }));
}

export function labelAction(action) {
  const name = cardName(action.card);
  const effect = effectText(action.effect)?.replace(/%ls/g, name || "卡片");
  return { ...action, ...(name && { name }), ...(effect && { effectText: effect }) };
}
