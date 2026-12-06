// Free-plan abuse controls. No Rate Limiting binding (that is a separate
// product): a small in-memory window per isolate, plus an allowlist that
// keeps upstream strings out of the JSON we send to the browser.
// The CoinGecko key is never read here.

export const MAX_CHECKS_PER_WINDOW = 30;
export const WINDOW_MS = 60_000;

const buckets = new Map();
const MAX_BUCKETS = 4096;

// Best-effort. Each isolate has its own counters, which is what the free
// plan can do without a paid rate-limiting product. Empty ip skips the
// limit so unit tests that don't pass one are unaffected.
export function allowCheck(ip, now = Date.now()) {
  if (!ip) return true;
  if (buckets.size > MAX_BUCKETS) {
    for (const [key, bucket] of buckets) {
      if (now - bucket.start >= WINDOW_MS) buckets.delete(key);
    }
    if (buckets.size > MAX_BUCKETS) buckets.clear();
  }
  let bucket = buckets.get(ip);
  if (!bucket || now - bucket.start >= WINDOW_MS) {
    bucket = { start: now, count: 0 };
    buckets.set(ip, bucket);
  }
  bucket.count += 1;
  return bucket.count <= MAX_CHECKS_PER_WINDOW;
}

const reports = new Map();
const REPORT_TTL_MS = 60_000;
const MAX_REPORTS = 200;

export function recallReport(key, now = Date.now()) {
  const hit = reports.get(key);
  if (!hit) return null;
  if (now - hit.t >= REPORT_TTL_MS) {
    reports.delete(key);
    return null;
  }
  return hit.body;
}

export function rememberReport(key, body, now = Date.now()) {
  if (!key || !body) return;
  if (reports.size >= MAX_REPORTS) {
    const oldest = reports.keys().next().value;
    reports.delete(oldest);
  }
  reports.set(key, { t: now, body });
}

export function cleanText(value, max = 280) {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

// Only https URLs, with no embedded credentials. Rejects javascript:, data:,
// and protocol-relative strings so a logo URL cannot become a script URL.
export function cleanHttpsUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 500) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url.href;
}

export function cleanNum(value) {
  const n = typeof value === "number" ? value : (value === null || value === undefined || value === "" ? NaN : Number(value));
  return Number.isFinite(n) ? n : null;
}

const VERDICTS = new Set(["red", "amber", "green"]);
const SEVS = new Set(["bad", "warn", "ok", "info", "unknown"]);
const SOURCES = new Set(["solana", "coingecko"]);
const MODES = new Set(["keyless", "demo", "analyst", "sample"]);
const PROGRAMS = new Set(["spl-token", "token-2022"]);
const HOLDER_SOURCES = new Set(["top_holders", "distribution"]);

function int(value) {
  const n = cleanNum(value);
  return n === null ? 0 : Math.max(0, Math.round(n));
}

// Allowlist the public report. Drops rpc error strings, raw upstream bodies,
// and anything that is not a field the page renders.
export function sanitizeReport(report) {
  const token = report?.token || {};
  const holders = Array.isArray(token.topHolders) ? token.topHolders.slice(0, 10).map((h) => ({
    rank: int(h?.rank),
    address: cleanText(h?.address, 64),
    label: cleanText(h?.label, 80),
    percentage: cleanNum(h?.percentage),
  })) : null;
  const dist = token.holderDistribution && typeof token.holderDistribution === "object" ? {
    top_10: cleanNum(token.holderDistribution.top_10),
    "11_20": cleanNum(token.holderDistribution["11_20"]),
    "21_40": cleanNum(token.holderDistribution["21_40"]),
    rest: cleanNum(token.holderDistribution.rest),
  } : null;
  const onchain = report?.onchain && typeof report.onchain === "object" ? {
    program: PROGRAMS.has(report.onchain.program) ? report.onchain.program : null,
    decimals: cleanNum(report.onchain.decimals),
    supply: cleanNum(report.onchain.supply),
    mintAuthority: cleanText(report.onchain.mintAuthority, 64),
    freezeAuthority: cleanText(report.onchain.freezeAuthority, 64),
    extensions: Array.isArray(report.onchain.extensions)
      ? report.onchain.extensions.slice(0, 30).map((name) => cleanText(name, 60)).filter(Boolean)
      : [],
    slot: cleanNum(report.onchain.slot),
  } : null;
  const checks = Array.isArray(report?.checks) ? report.checks.slice(0, 40).map((c) => ({
    id: cleanText(c?.id, 40),
    sev: SEVS.has(c?.sev) ? c.sev : "unknown",
    source: SOURCES.has(c?.source) ? c.source : "coingecko",
    title: cleanText(c?.title, 180) || "Check",
    text: cleanText(c?.text, 600) || "",
  })) : [];
  const pools = Array.isArray(report?.pools) ? report.pools.slice(0, 3).map((p) => ({
    address: cleanText(p?.address, 64),
    name: cleanText(p?.name, 120),
    dex: cleanText(p?.dex, 40),
    liquidityUsd: cleanNum(p?.liquidityUsd),
    createdAt: cleanText(p?.createdAt, 40),
    ageMs: cleanNum(p?.ageMs),
    volume24hUsd: cleanNum(p?.volume24hUsd),
    priceChange24h: cleanNum(p?.priceChange24h),
  })) : [];
  const out = {
    mint: cleanText(report?.mint, 44),
    verdict: VERDICTS.has(report?.verdict) ? report.verdict : "amber",
    headline: cleanText(report?.headline, 180) || "Check again in a moment.",
    counts: { bad: int(report?.counts?.bad), warn: int(report?.counts?.warn) },
    token: {
      name: cleanText(token.name, 120),
      symbol: cleanText(token.symbol, 32),
      image: cleanHttpsUrl(token.image),
      priceUsd: cleanNum(token.priceUsd),
      marketCapUsd: cleanNum(token.marketCapUsd),
      fdvUsd: cleanNum(token.fdvUsd),
      liquidityUsd: cleanNum(token.liquidityUsd),
      volume24hUsd: cleanNum(token.volume24hUsd),
      coingeckoCoinId: cleanText(token.coingeckoCoinId, 80),
      gtScore: cleanNum(token.gtScore),
      gtVerified: typeof token.gtVerified === "boolean" ? token.gtVerified : null,
      holderCount: cleanNum(token.holderCount),
      holderDistribution: dist,
      topHolders: holders,
      holderSource: HOLDER_SOURCES.has(token.holderSource) ? token.holderSource : null,
    },
    onchain,
    pools,
    checks,
  };
  const trades = report?.trades;
  if (trades && typeof trades === "object") {
    out.trades = {
      count: int(trades.count),
      buys: int(trades.buys),
      sells: int(trades.sells),
      buyUsd: cleanNum(trades.buyUsd),
      sellUsd: cleanNum(trades.sellUsd),
      uniqueSellers: int(trades.uniqueSellers),
      sellShare: cleanNum(trades.sellShare),
      windowMs: cleanNum(trades.windowMs),
    };
  }
  return out;
}

export function sanitizeCalls(calls) {
  if (!Array.isArray(calls)) return [];
  return calls.slice(0, 8).map((c) => ({
    name: cleanText(c?.name, 40),
    ok: Boolean(c?.ok),
    status: int(c?.status),
  }));
}

export function sanitizeMode(mode) {
  return MODES.has(mode) ? mode : "keyless";
}
