import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = resolve(root, "backend/ygopro");
const { server } = JSON.parse(readFileSync(resolve(root, "upstream.json"), "utf8"));
function hash(name, data) {
  const bytes = name.endsWith(".conf") ? data.toString("utf8").replaceAll("\r\n", "\n") : data;
  return createHash("sha256").update(bytes).digest("hex");
}
const files = {
  "cards.cdb": "549e2ba224b0e30cb177181d1f4da9aa84c874d21096352402a1e84d2ffdce19",
  "strings.conf": "067f5033451eaedbe4d31296c62fb2c1f6096612bc950f20b671da209a4a64f7",
  "lflist.conf": "3d393b93863a39cde7725a95b0859c5c315e103c378beec7c12bfadefc8f4989"
};

mkdirSync(source, { recursive: true });
mkdirSync(resolve(root, "backend/decks"), { recursive: true });
mkdirSync(resolve(root, "runtime"), { recursive: true });

for (const [name, expected] of Object.entries(files)) {
  const path = resolve(source, name);
  if (!existsSync(path)) {
    const response = await fetch(`https://raw.githubusercontent.com/mycard/ygopro/${server}/${name}`);
    if (!response.ok) throw new Error(`Download failed for ${name}: ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    assert.equal(hash(name, data), expected, name);
    writeFileSync(path, data, { flag: "wx" });
  }
  assert.equal(hash(name, readFileSync(path)), expected, name);
}

const { formats } = await import("../plugins/deck-tools.mjs");
const base = readFileSync(resolve(source, "lflist.conf"), "utf8").replaceAll("\r\n", "\n").trimEnd();
const md = readFileSync(resolve(root, "rules/md-2026.12.04.conf"), "utf8").replaceAll("\r\n", "\n").trimEnd();
const lists = (base + "\n" + md).split(/^!/m).slice(1);
function listHash(list) {
  let value = 0x7dfcee6a;
  for (const line of list.split("\n")) {
    const match = line.match(/^(\d+) ([012])\b/);
    if (!match) continue;
    const code = Number(match[1]), count = Number(match[2]);
    value ^= (code << 18 | code >>> 14) ^ (code << (27 + count) | code >>> (5 - count));
  }
  return value >>> 0;
}
assert.equal(lists.length, 106);
assert.equal(listHash(lists[0]), formats.OCG.hash);
assert.equal(listHash(lists[105]), formats.MD.hash);
writeFileSync(resolve(root, "runtime/lflist.conf"), base + "\n" + md + "\n");
console.log("Card database, strings and both referee hashes verified.");
