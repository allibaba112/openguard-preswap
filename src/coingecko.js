// CoinGecko onchain (GeckoTerminal) client.
// Three live modes, picked from env:
//   - "analyst": CG_API_KEY + CG_API_PLAN=analyst (or pro/lite) -> pro-api.coingecko.com, x-cg-pro-api-key
//   - "demo":    CG_API_KEY + CG_API_PLAN=demo                  -> api.coingecko.com, x-cg-demo-api-key
//   - "keyless": no key -> CoinGecko's public GeckoTerminal API (api.geckoterminal.com/api/v2)
// The key only ever lives in the Worker's env. It is never sent to the browser.

const NETWORK = "solana";

export function cgConfig(env = {}) {
  const key = (env.CG_API_KEY || "").trim();
  const plan = (env.CG_API_PLAN || "demo").trim().toLowerCase();
  if (key && ["analyst", "pro", "lite", "enterprise"].includes(plan)) {
    return {
      mode: "analyst",
      base: "https://pro-api.coingecko.com/api/v3/onchain",
      headers: { "x-cg-pro-api-key": key, accept: "application/json" },
      paid: true,
    };
  }
  if (key) {
    return {
      mode: "demo",
      base: "https://api.coingecko.com/api/v3/onchain",
      headers: { "x-cg-demo-api-key": key, accept: "application/json" },
      paid: false,
    };
  }
  return {
    mode: "keyless",
    base: "https://api.geckoterminal.com/api/v2",
    headers: { accept: "application/json;version=20230203" },
    paid: false,
  };
}

const cache = new Map(); // tiny per-isolate cache, 60s. Key is the URL path, never the API key.
const TTL_MS = 60_000;
const MAX_CACHE = 200;
const MAX_UPSTREAM_BYTES = 1_000_000;

async function readJson(res) {
  const len = Number(res.headers.get("content-length"));
  if (Number.isFinite(len) && len > MAX_UPSTREAM_BYTES) {
    const err = new Error("CoinGecko response too large");
    err.status = 502;
    throw err;
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_UPSTREAM_BYTES) {
    const err = new Error("CoinGecko response too large");
    err.status = 502;
    throw err;
  }
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    const err = new Error("CoinGecko response was not JSON");
    err.status = 502;
    throw err;
  }
}

function remember(url, value) {
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(url, { t: Date.now(), v: value });
}

async function getJson(cfg, path, fetchImpl) {
  const url = cfg.base + path;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < TTL_MS) return hit.v;
  const res = await fetchImpl(url, { headers: cfg.headers });
  if (res.status === 404) return { notFound: true };
  if (!res.ok) {
    // Status only. The message must not include the URL or the key header.
    const err = new Error("CoinGecko request failed");
    err.status = res.status;
    throw err;
  }
  const v = await readJson(res);
  remember(url, v);
  return v;
}

// The endpoint paths used. Same paths on all three bases.
export const PATHS = {
  token: (mint) => `/networks/${NETWORK}/tokens/${mint}?include=top_pools`,
  info: (mint) => `/networks/${NETWORK}/tokens/${mint}/info`,
  // Volume-sorted list (up to 20). include=top_pools is often the newest
  // high-reserve pools, which is a bad source of token age.
  tokenPools: (mint) => `/networks/${NETWORK}/tokens/${mint}/pools?page=1&sort=h24_volume_usd_desc`,
  poolTrades: (pool) => `/networks/${NETWORK}/pools/${pool}/trades`,
  tokenTrades: (mint) => `/networks/${NETWORK}/tokens/${mint}/trades`, // Analyst+
  topHolders: (mint) => `/networks/${NETWORK}/tokens/${mint}/top_holders?holders=10`, // Analyst+
};

// Top pools first (for trades and the display list), then any extra unique pools.
export function mergePools(topPools, listed) {
  const out = [];
  const seen = new Set();
  for (const p of [...(topPools || []), ...(listed || [])]) {
    const addr = p?.attributes?.address;
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    out.push(p);
  }
  return out;
}

// Fetch everything the verdict needs. Returns raw-ish responses plus a list of
// endpoints that were called and whether each succeeded.
export async function fetchCoinGecko(mint, env = {}, fetchImpl = fetch) {
  const cfg = cgConfig(env);
  const calls = [];
  const call = async (name, path) => {
    try {
      const v = await getJson(cfg, path, fetchImpl);
      calls.push({ name, path: path.split("?")[0], ok: !v.notFound, status: v.notFound ? 404 : 200 });
      return v.notFound ? null : v;
    } catch (e) {
      calls.push({ name, path: path.split("?")[0], ok: false, status: e.status || 0 });
      return null;
    }
  };

  const [token, info, holders, listedPools] = await Promise.all([
    call("token", PATHS.token(mint)),
    call("info", PATHS.info(mint)),
    cfg.paid ? call("top_holders", PATHS.topHolders(mint)) : Promise.resolve(null),
    call("token_pools", PATHS.tokenPools(mint)),
  ]);

  const topPools = (token?.included || []).filter((x) => x.type === "pool");
  const morePools = Array.isArray(listedPools?.data) ? listedPools.data.filter((x) => x.type === "pool" || !x.type) : [];
  const pools = mergePools(topPools, morePools);
  let trades = null;
  if (cfg.paid) trades = await call("token_trades", PATHS.tokenTrades(mint));
  if (!trades && pools[0]) trades = await call("pool_trades", PATHS.poolTrades(pools[0].attributes.address));

  return { mode: cfg.mode, token, info, pools, trades, holders, calls };
}
