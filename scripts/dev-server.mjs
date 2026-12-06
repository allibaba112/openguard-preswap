// Local dev server with no extra dependencies: serves web/ and runs the same
// API handler the Cloudflare Worker uses. Reads .dev.vars (same file wrangler uses).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { handleApi, securityHeaders } from "../src/worker.js";

const root = new URL("../web/", import.meta.url).pathname;
const env = { ...process.env };
if (existsSync(".dev.vars")) {
  for (const line of readFileSync(".dev.vars", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m) env[m[1]] = m[2];
  }
}
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const port = Number(process.env.PORT || 8787);

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      const r = await handleApi(url, env, fetch, { ip: req.socket?.remoteAddress || "" });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(await r.text());
    }
    const p = normalize(join(root, url.pathname === "/" ? "index.html" : url.pathname));
    const headers = securityHeaders(url);
    if (!p.startsWith(root)) { res.writeHead(403, headers); return res.end("Not found"); }
    const body = await readFile(p);
    const type = types[extname(p)] || "application/octet-stream";
    res.writeHead(200, { "content-type": type.includes("text/") || type.includes("javascript") ? `${type}; charset=utf-8` : type, ...headers });
    res.end(body);
  } catch (e) {
    const status = e.code === "ENOENT" ? 404 : 500;
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...securityHeaders(url) });
    res.end(status === 404 ? "Not found" : "Something went wrong.");
  }
}).listen(port, () => console.log(`OpenGuard Pre-Swap Check on http://localhost:${port} (CoinGecko mode: ${env.CG_API_KEY ? (env.CG_API_PLAN || "demo") : env.MOCK_MODE === "true" ? "sample" : "keyless"})`));
