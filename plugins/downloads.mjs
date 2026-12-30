import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const downloads = new Map();
const port = 18793;
const lifetime = 10 * 60 * 1000;

export function download(filename, ydk) {
  const id = randomBytes(24).toString("hex");
  if (downloads.size >= 64) downloads.delete(downloads.keys().next().value);
  downloads.set(id, { filename, ydk });
  setTimeout(() => downloads.delete(id), lifetime).unref();
  return { downloadUrl: "http://127.0.0.1:" + port + "/ydk/" + id, expiresInSeconds: lifetime / 1000 };
}

export function serveDownloads(guard) {
  const server = createServer((req, res) => {
    const match = /^\/ydk\/([a-f0-9]{48})$/.exec(req.url);
    const file = match && downloads.get(match[1]);
    if (req.method !== "GET" || !file) return res.writeHead(404).end();
    try { guard(); }
    catch { return res.writeHead(403).end(); }
    const name = encodeURIComponent(file.filename).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment; filename=\"deck.ydk\"; filename*=UTF-8''" + name,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(file.ydk);
  });
  server.listen(port, "127.0.0.1");
  return server;
}
