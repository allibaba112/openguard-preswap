// Local dev server with no extra dependencies: serves web/ and runs the same
// API handler the Cloudflare Worker uses. Reads .dev.vars (same file wrangler uses).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { handleApi, SECURITY_HEADERS } from "../src/worker.js";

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
      const r = await handleApi(url, env);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(await r.text());
    }
    const p = normalize(join(root, url.pathname === "/" ? "index.html" : url.pathname));
    if (!p.startsWith(root)) { res.writeHead(403, SECURITY_HEADERS); return res.end(); }
    const body = await readFile(p);
    res.writeHead(200, { "content-type": types[extname(p)] || "application/octet-stream", ...SECURITY_HEADERS });
    res.end(body);
  } catch (e) {
    res.writeHead(e.code === "ENOENT" ? 404 : 500); res.end(String(e.code || "error"));
  }
}).listen(port, () => console.log(`OpenGuard Pre-Swap Check on http://localhost:${port} (CoinGecko mode: ${env.CG_API_KEY ? (env.CG_API_PLAN || "demo") : env.MOCK_MODE === "true" ? "sample" : "keyless"})`));
