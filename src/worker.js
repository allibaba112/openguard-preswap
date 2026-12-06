// Cloudflare Worker: serves the static frontend (web/) and a tiny read-only API.
//   GET /api/check?mint=<address>[&sample=1]  -> verdict JSON
//   GET /api/status                           -> which data mode is active (never the key)
//   GET /api/samples                          -> the recorded sample tokens
// The CoinGecko key (CG_API_KEY) stays in Worker secrets. No wallet, no signing, no writes.

import { fetchCoinGecko, cgConfig } from "./coingecko.js";
import { rpcGetMint, parseMint, MINT_RE } from "./solana.js";
import { buildReport } from "./verdict.js";
import { SAMPLES } from "./samples/index.js";

// Applied to every response (API and static assets). CSP is tight but allows
// same-origin scripts/styles, data: favicon, and https: token logos.
export const SECURITY_HEADERS = {
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; "),
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

export function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

const json = (body, status = 200) =>
  withSecurityHeaders(new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" },
  }));

const isTrue = (v) => String(v || "").toLowerCase() === "true" || v === "1";

export async function handleApi(url, env = {}, fetchImpl = fetch) {
  const forceSample = isTrue(env.MOCK_MODE);
  if (url.pathname === "/api/status") {
    const cfg = cgConfig(env);
    return json({ mode: forceSample ? "sample" : cfg.mode, samplesAvailable: Object.keys(SAMPLES).length });
  }
  if (url.pathname === "/api/samples") {
    return json(Object.entries(SAMPLES).map(([mint, s]) => ({ mint, label: s.label, recordedAt: s.recordedAt })));
  }
  if (url.pathname !== "/api/check") return json({ error: "Not found" }, 404);

  const mint = (url.searchParams.get("mint") || "").trim();
  if (!MINT_RE.test(mint)) return json({ error: "That doesn't look like a Solana token address. It should be 32 to 44 letters and numbers." }, 400);

  const wantSample = forceSample || isTrue(url.searchParams.get("sample"));
  if (wantSample) {
    const s = SAMPLES[mint];
    if (!s) return json({ error: "Sample mode only has recorded data for the example tokens.", dataMode: "sample" }, 404);
    const mintInfo = parseMint(s.rpc);
    const now = Date.parse(s.recordedAt);
    const cg = { mode: "sample", token: s.token, info: s.info, pools: (s.token?.included || []).filter((x) => x.type === "pool"), trades: s.trades, holders: s.holders || null };
    const report = buildReport({ mint, mintInfo, cg, now });
    return json({ ...report, dataMode: "sample", sampleRecordedAt: s.recordedAt, sampleSource: s.source, checkedAt: s.recordedAt });
  }

  const [rpcRes, cg] = await Promise.all([
    rpcGetMint(mint, env, fetchImpl).then((b) => ({ ok: true, b }), (e) => ({ ok: false, e: String(e.message || e) })),
    fetchCoinGecko(mint, env, fetchImpl),
  ]);
  const mintInfo = rpcRes.ok ? parseMint(rpcRes.b) : null;
  if (mintInfo && mintInfo.exists === false && !cg.token) {
    return json({ error: "No token exists at this address on Solana mainnet." }, 404);
  }
  if (mintInfo && mintInfo.exists && mintInfo.isMint === false) {
    return json({ error: "This address is a wallet or a program, not a token. Paste the token's mint address (the 'contract address')." }, 422);
  }
  if (!cg.token && !cg.info && cg.calls.some((c) => c.status === 429)) {
    return json({ error: "CoinGecko's free tier is busy. Wait a minute and try again, or try the sample tokens.", dataMode: cg.mode }, 503);
  }
  const report = buildReport({ mint, mintInfo, cg });
  return json({ ...report, dataMode: cg.mode, rpcOk: rpcRes.ok, rpcError: rpcRes.ok ? null : rpcRes.e, coingeckoCalls: cg.calls, checkedAt: new Date().toISOString() });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    if (url.pathname.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") return json({ error: "Read-only API" }, 405);
      try {
        const res = await handleApi(url, env);
        if (method === "HEAD") return withSecurityHeaders(new Response(null, { status: res.status, headers: res.headers }));
        return res;
      } catch (e) { return json({ error: "Something went wrong while checking. Please try again." }, 500); }
    }
    if (method !== "GET" && method !== "HEAD") return json({ error: "Read-only API" }, 405);
    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};
