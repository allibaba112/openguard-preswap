// Cloudflare Worker: serves the static frontend (web/) and a tiny read-only API.
//   GET /api/check?mint=<address>[&sample=1]  -> verdict JSON
//   GET /api/status                           -> which data mode is active (never the key)
//   GET /api/samples                          -> the recorded sample tokens
// The CoinGecko key (CG_API_KEY) stays in Worker secrets. No wallet, no signing, no writes.
// Nothing in this file logs env, request headers, or upstream error text.

import { fetchCoinGecko, cgConfig } from "./coingecko.js";
import { rpcGetMint, parseMint, MINT_RE } from "./solana.js";
import { buildReport } from "./verdict.js";
import { SAMPLES } from "./samples/index.js";
import { allowCheck, recallReport, rememberReport, sanitizeReport, sanitizeCalls, sanitizeMode, cleanText, MAX_CHECKS_PER_WINDOW } from "./guard.js";

// Applied to every response (API and static assets). CSP matches what the
// page actually loads: same-origin scripts and styles (no inline), a data:
// favicon, and https token logos. upgrade-insecure-requests is added only
// on https so local http:// dev is not rewritten to https.
const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self'",
  "style-src-attr 'none'",
  "img-src 'self' data: https:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "media-src 'none'",
];

// clipboard-write stays available to this origin so "Copy link" works.
// Everything else is denied. interest-cohort / browsing-topics opt out of
// legacy cohort advertising.
const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "autoplay=()",
  "camera=()",
  "clipboard-read=()",
  "clipboard-write=(self)",
  "display-capture=()",
  "encrypted-media=()",
  "fullscreen=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "interest-cohort=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "picture-in-picture=()",
  "publickey-credentials-get=()",
  "screen-wake-lock=()",
  "serial=()",
  "usb=()",
  "browsing-topics=()",
  "xr-spatial-tracking=()",
].join(", ");

export function securityHeaders(url) {
  const csp = [...CSP_DIRECTIVES];
  if (url && url.protocol === "https:") csp.push("upgrade-insecure-requests");
  return {
    "content-security-policy": csp.join("; "),
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
    "permissions-policy": PERMISSIONS_POLICY,
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "cross-origin-opener-policy": "same-origin",
    "x-dns-prefetch-control": "off",
    "x-permitted-cross-domain-policies": "none",
  };
}

// Kept for callers that spread the static set. Local http responses go
// through securityHeaders(url) so upgrade-insecure-requests is omitted.
export const SECURITY_HEADERS = securityHeaders(new URL("https://openguard.local/"));

export function withSecurityHeaders(res, url) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(securityHeaders(url))) out.headers.set(k, v);
  return out;
}

const isTrue = (v) => String(v || "").toLowerCase() === "true" || v === "1";

function clientIp(ctx) {
  const ip = ctx && typeof ctx.ip === "string" ? ctx.ip.trim() : "";
  return ip.slice(0, 80);
}

export async function handleApi(url, env = {}, fetchImpl = fetch, ctx = {}) {
  const json = (body, status = 200, extra = {}) =>
    withSecurityHeaders(new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
        ...extra,
      },
    }), url);

  if (url.search.length > 512) return json({ error: "That request is too long." }, 400);

  const forceSample = isTrue(env.MOCK_MODE);
  if (url.pathname === "/api/status") {
    const cfg = cgConfig(env);
    return json({ mode: forceSample ? "sample" : sanitizeMode(cfg.mode), samplesAvailable: Object.keys(SAMPLES).length });
  }
  if (url.pathname === "/api/samples") {
    return json(Object.entries(SAMPLES).map(([mint, s]) => ({
      mint,
      label: cleanText(s.label, 80) || mint,
      recordedAt: cleanText(s.recordedAt, 40),
    })));
  }
  if (url.pathname !== "/api/check") return json({ error: "Not found" }, 404);

  const mint = (url.searchParams.get("mint") || "").trim();
  if (!MINT_RE.test(mint)) return json({ error: "That doesn't look like a Solana token address. It should be 32 to 44 letters and numbers." }, 400);

  // Light per-IP limit on the expensive route only. Free plan: in-memory,
  // per isolate. See guard.js. Invalid addresses above are not counted.
  const ip = clientIp(ctx);
  if (!allowCheck(ip)) {
    return json(
      { error: `Too many checks from this network. Wait a minute and try again (${MAX_CHECKS_PER_WINDOW} per minute).` },
      429,
      { "retry-after": "60" },
    );
  }

  const wantSample = forceSample || isTrue(url.searchParams.get("sample"));
  if (wantSample) {
    const s = SAMPLES[mint];
    if (!s) return json({ error: "Sample mode only has recorded data for the example tokens.", dataMode: "sample" }, 404);
    const mintInfo = parseMint(s.rpc);
    const now = Date.parse(s.recordedAt);
    const cg = { mode: "sample", token: s.token, info: s.info, pools: (s.token?.included || []).filter((x) => x.type === "pool"), trades: s.trades, holders: s.holders || null };
    const report = sanitizeReport(buildReport({ mint, mintInfo, cg, now }));
    return json({
      ...report,
      dataMode: "sample",
      sampleRecordedAt: cleanText(s.recordedAt, 40),
      sampleSource: cleanText(s.source, 160),
      checkedAt: cleanText(s.recordedAt, 40),
    });
  }

  const mode = sanitizeMode(cgConfig(env).mode);
  const cacheKey = `${mode}:${mint}`;
  const cached = recallReport(cacheKey);
  if (cached) return json(cached);

  const [rpcRes, cg] = await Promise.all([
    rpcGetMint(mint, env, fetchImpl).then((b) => ({ ok: true, b }), () => ({ ok: false })),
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
    return json({ error: "CoinGecko's free tier is busy. Wait a minute and try again, or try the sample tokens.", dataMode: sanitizeMode(cg.mode) }, 503);
  }
  const report = sanitizeReport(buildReport({ mint, mintInfo, cg }));
  const payload = {
    ...report,
    dataMode: sanitizeMode(cg.mode),
    rpcOk: rpcRes.ok,
    coingeckoCalls: sanitizeCalls(cg.calls),
    checkedAt: new Date().toISOString(),
  };
  rememberReport(cacheKey, payload);
  return json(payload);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    if (url.pathname.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") {
        return withSecurityHeaders(Response.json({ error: "Read-only API" }, {
          status: 405,
          headers: { "cache-control": "no-store", "access-control-allow-origin": "*" },
        }), url);
      }
      try {
        const ip = request.headers.get("cf-connecting-ip") || "";
        const res = await handleApi(url, env, fetch, { ip });
        if (method === "HEAD") return withSecurityHeaders(new Response(null, { status: res.status, headers: res.headers }), url);
        return res;
      } catch {
        // Deliberately discard the exception. Upstream messages can contain
        // request URLs (and an RPC key, if one is configured).
        return withSecurityHeaders(Response.json(
          { error: "Something went wrong while checking. Please try again." },
          { status: 500, headers: { "cache-control": "no-store", "content-type": "application/json; charset=utf-8" } },
        ), url);
      }
    }
    if (method !== "GET" && method !== "HEAD") {
      return withSecurityHeaders(Response.json({ error: "Read-only API" }, { status: 405 }), url);
    }
    return withSecurityHeaders(await env.ASSETS.fetch(request), url);
  },
};
