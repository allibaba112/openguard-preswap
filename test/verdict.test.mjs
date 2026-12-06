import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, summariseTrades } from "../src/verdict.js";
import { parseMint } from "../src/solana.js";
import { cgConfig, fetchCoinGecko, mergePools, PATHS } from "../src/coingecko.js";
import { handleApi } from "../src/worker.js";
import { MAX_CHECKS_PER_WINDOW } from "../src/guard.js";
import { SAMPLES } from "../src/samples/index.js";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const NEW = "14qAxqzXKKR7ykd7vdU8sLydotnrePgyttpPSJYsxd4R";

const fromSample = (mint) => {
  const s = SAMPLES[mint];
  return buildReport({ mint, mintInfo: parseMint(s.rpc), now: Date.parse(s.recordedAt),
    cg: { token: s.token, info: s.info, pools: s.token.included.filter((x) => x.type === "pool"), trades: s.trades } });
};

test("recorded samples give the expected traffic lights", () => {
  assert.equal(fromSample(JUP).verdict, "green");
  assert.equal(fromSample(PYUSD).verdict, "amber");
  assert.equal(fromSample(NEW).verdict, "red");
});

test("PYUSD Token-2022 extensions are explained", () => {
  const ids = fromSample(PYUSD).checks.map((c) => c.id);
  for (const id of ["mint", "freeze", "permanentDelegate", "transferHook", "transferFee"]) assert.ok(ids.includes(id), id);
});

test("unknown token with an active mint authority is red", () => {
  const mintInfo = { exists: true, isMint: true, program: "spl-token", mintAuthority: "Auth1111111111111111111111111111111111111111", freezeAuthority: null, extensions: [] };
  const r = buildReport({ mint: "x", mintInfo, cg: { token: null, info: null, pools: [] } });
  assert.equal(r.verdict, "red");
  assert.equal(r.checks.find((c) => c.id === "mint").sev, "bad");
});

test("no RPC and no CoinGecko info means authorities are unknown, not fine", () => {
  const r = buildReport({ mint: "x", mintInfo: null, cg: { token: null, info: null, pools: [] } });
  assert.equal(r.checks.find((c) => c.id === "mint").sev, "unknown");
});

test("trade summary counts sells", () => {
  const now = Date.parse("2026-12-06T10:00:00Z");
  const mk = (kind, v) => ({ attributes: { kind, volume_in_usd: String(v), block_timestamp: "2026-12-06T09:30:00Z", tx_from_address: kind + v } });
  const s = summariseTrades({ data: [mk("sell", 80), mk("buy", 20)] }, now);
  assert.equal(s.sellShare, 0.8);
  assert.equal(s.windowMs, 30 * 60 * 1000);
});

test("key selection: keyless, demo, analyst", () => {
  assert.equal(cgConfig({}).mode, "keyless");
  assert.equal(cgConfig({ CG_API_KEY: "k", CG_API_PLAN: "demo" }).headers["x-cg-demo-api-key"], "k");
  const a = cgConfig({ CG_API_KEY: "k", CG_API_PLAN: "analyst" });
  assert.equal(a.base, "https://pro-api.coingecko.com/api/v3/onchain");
  assert.equal(a.headers["x-cg-pro-api-key"], "k");
});

test("API never leaks the key and uses Analyst endpoints when the plan allows", async () => {
  const seen = [];
  const s = SAMPLES[JUP];
  const fakeFetch = async (url, opts = {}) => {
    seen.push({ url, headers: opts.headers });
    let body;
    if (opts.method === "POST") body = s.rpc;
    else if (url.includes("/top_holders")) body = { data: { attributes: { holders: [{ rank: 1, address: "a", percentage: "12.5" }] } } };
    else if (url.includes("/trades")) body = s.trades;
    else if (url.includes("/info")) body = s.info;
    else body = s.token;
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const env = { CG_API_KEY: "SECRET_TEST_KEY", CG_API_PLAN: "analyst" };
  const res = await handleApi(new URL(`http://x/api/check?mint=${JUP}`), env, fakeFetch);
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.ok(!text.includes("SECRET_TEST_KEY"));
  const d = JSON.parse(text);
  assert.equal(d.dataMode, "analyst");
  assert.equal(d.token.holderSource, "top_holders");
  assert.ok(seen.some((c) => c.url.includes("/tokens/" + JUP + "/trades")));
  assert.ok(seen.filter((c) => c.url.startsWith("https://pro-api")).every((c) => c.headers["x-cg-pro-api-key"] === "SECRET_TEST_KEY"));
});

test("sample mode is labelled and refuses unknown mints", async () => {
  const ok = await (await handleApi(new URL(`http://x/api/check?mint=${JUP}&sample=1`), {})).json();
  assert.equal(ok.dataMode, "sample");
  assert.ok(ok.sampleRecordedAt);
  const no = await handleApi(new URL(`http://x/api/check?mint=MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa`), { MOCK_MODE: "true" });
  assert.equal(no.status, 404);
});

test("rejects things that aren't addresses", async () => {
  const r = await handleApi(new URL("http://x/api/check?mint=hello"), {});
  assert.equal(r.status, 400);
});

test("API responses include security headers and still never leak the key", async () => {
  const r = await handleApi(new URL("http://x/api/check?mint=hello"), {});
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.match(r.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
  assert.match(r.headers.get("content-security-policy") || "", /script-src 'self'/);
  assert.equal(r.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  assert.match(r.headers.get("permissions-policy") || "", /camera=\(\)/);
  const body = await r.json();
  assert.match(body.error, /32 to 44/);
});

test("rejects addresses that are the wrong length or not base58", async () => {
  for (const mint of ["", "abc", "0".repeat(32), "O" + "1".repeat(32), "1".repeat(31), "1".repeat(45)]) {
    const r = await handleApi(new URL(`http://x/api/check?mint=${encodeURIComponent(mint)}`), {});
    assert.equal(r.status, 400, mint);
  }
});

test("https pages keep HSTS and a CSP that blocks inline scripts", async () => {
  const r = await handleApi(new URL("https://openguard.example/api/check?mint=hello"), {});
  const csp = r.headers.get("content-security-policy") || "";
  assert.match(csp, /upgrade-insecure-requests/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /script-src-attr 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(r.headers.get("permissions-policy") || "", /clipboard-write=\(self\)/);
  assert.match(r.headers.get("permissions-policy") || "", /camera=\(\)/);
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("cross-origin-opener-policy"), "same-origin");
});

test("plain http responses omit upgrade-insecure-requests so local dev still loads", async () => {
  const r = await handleApi(new URL("http://127.0.0.1:8787/api/check?mint=hello"), {});
  assert.doesNotMatch(r.headers.get("content-security-policy") || "", /upgrade-insecure-requests/);
});

test("upstream failures and unsafe logo URLs never reach the client", async () => {
  const secret = "super-secret-rpc-key";
  const fakeFetch = async (url, opts = {}) => {
    if (opts.method === "POST") throw new Error(`connect failed https://rpc.example/?api_key=${secret}`);
    const name = "Bad\u0000Name";
    if (String(url).includes("/info")) {
      return new Response(JSON.stringify({ data: { attributes: { name, image: { small: "javascript:alert(1)" }, gt_score: 80 } } }), { status: 200 });
    }
    if (String(url).includes("/trades")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    return new Response(JSON.stringify({
      data: { attributes: { name, symbol: "BAD", price_usd: "1", total_reserve_in_usd: "500000", volume_usd: { h24: "1000" }, image_url: "javascript:alert(1)" } },
      included: [{ type: "pool", attributes: { address: "pool", name: "Pool", reserve_in_usd: "500000", pool_created_at: "2020-01-01T00:00:00Z", volume_usd: { h24: "10" }, price_change_percentage: { h24: "1" } }, relationships: { dex: { data: { id: "raydium" } } } }],
    }), { status: 200 });
  };
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const res = await handleApi(new URL(`https://openguard.example/api/check?mint=${mint}`), { CG_API_KEY: secret, CG_API_PLAN: "demo", SOLANA_RPC_RETRY_MS: "0" }, fakeFetch, { ip: "203.0.113.50" });
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes("rpc.example"), false);
  assert.equal(text.includes("javascript:"), false);
  assert.equal(text.includes("\\u0000"), false);
  assert.equal(text.includes("\u0000"), false);
  const body = JSON.parse(text);
  assert.equal(body.rpcOk, false);
  assert.equal("rpcError" in body, false);
  assert.equal(body.token.image, null);
  assert.equal(body.token.name, "BadName");
  assert.equal(body.coingeckoCalls.some((c) => "path" in c), false);
});

test("per-IP limit is a friendly 429 and does not echo internals", async () => {
  const ip = "203.0.113.77";
  let last;
  for (let i = 0; i < MAX_CHECKS_PER_WINDOW + 1; i++) {
    last = await handleApi(new URL(`http://x/api/check?mint=${JUP}&sample=1`), {}, fetch, { ip });
  }
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("retry-after"), "60");
  const body = await last.json();
  assert.match(body.error, /Too many checks/);
  assert.equal(JSON.stringify(body).includes(ip), false);
});

const NOW = Date.parse("2026-12-06T15:00:00Z");
const mkPool = (address, createdAt, reserve = "250000") => ({
  type: "pool",
  attributes: {
    address,
    name: `${address.slice(0, 4)} / USDC`,
    reserve_in_usd: reserve,
    pool_created_at: createdAt,
    volume_usd: { h24: "10000" },
    price_change_percentage: { h24: "0.1" },
  },
  relationships: { dex: { data: { id: "raydium" } } },
});

const mkCg = ({ pools, coinId = null, verified = false, marketCap = "1000", liq = "50000", holders = 100 }) => ({
  token: {
    data: { attributes: {
      name: "Test", symbol: "TST", price_usd: "1",
      market_cap_usd: marketCap, total_reserve_in_usd: liq,
      volume_usd: { h24: "5000" },
      coingecko_coin_id: coinId,
    } },
    included: pools,
  },
  info: { data: { attributes: {
    name: "Test", symbol: "TST", gt_verified: verified,
    holders: { count: holders, distribution_percentage: { top_10: "20" } },
  } } },
  pools,
  trades: { data: [] },
});

const mintInfoOff = { exists: true, isMint: true, program: "spl-token", mintAuthority: null, freezeAuthority: null, extensions: [] };

test("USDC-like token ages from the oldest pool, not a young top pool", () => {
  const youngTop = mkPool("YoungTop111111111111111111111111111111111", "2026-12-05T05:48:22Z", "5925457165");
  const younger = mkPool("Younger1111111111111111111111111111111111", "2026-12-06T06:40:04Z", "2779789701");
  const oldHistory = mkPool("OldHist1111111111111111111111111111111111", "2024-11-07T22:38:00Z", "14000000");
  const r = buildReport({
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    mintInfo: mintInfoOff,
    now: NOW,
    cg: mkCg({
      pools: [youngTop, younger, oldHistory],
      coinId: "usd-coin",
      verified: true,
      marketCap: "69063685393",
      liq: "303002311",
      holders: 9680622,
    }),
  });
  const ageCheck = r.checks.find((c) => c.id === "age");
  assert.equal(ageCheck.sev, "ok");
  assert.match(ageCheck.title, /Trading for /);
  assert.doesNotMatch(ageCheck.title, /Very young|Brand new/i);
  // Top (display) pools stay first; age still uses the older one further down the list.
  assert.equal(r.pools[0].address, youngTop.attributes.address);
});

test("a genuinely new token with only a young pool is flagged", () => {
  const fresh = mkPool("Fresh111111111111111111111111111111111111", "2026-12-06T05:00:00Z", "20000");
  const r = buildReport({
    mint: "14qAxqzXKKR7ykd7vdU8sLydotnrePgyttpPSJYsxd4R",
    mintInfo: mintInfoOff,
    now: NOW,
    cg: mkCg({ pools: [fresh], marketCap: "8000", liq: "20000", holders: 80 }),
  });
  const ageCheck = r.checks.find((c) => c.id === "age");
  assert.equal(ageCheck.sev, "bad");
  assert.match(ageCheck.title, /Brand new \(/);
  assert.equal(r.verdict, "red");
});

test("established token with only a young top-pool sample is Age unknown, not a false flag", () => {
  const young = mkPool("YoungTop111111111111111111111111111111111", "2026-12-05T05:48:22Z", "5925457165");
  const r = buildReport({
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    mintInfo: mintInfoOff,
    now: NOW,
    cg: mkCg({
      pools: [young],
      coinId: "usd-coin",
      verified: true,
      marketCap: "69063685393",
      liq: "303002311",
      holders: 9680622,
    }),
  });
  const ageCheck = r.checks.find((c) => c.id === "age");
  assert.equal(ageCheck.sev, "unknown");
  assert.equal(ageCheck.title, "Age unknown");
  assert.doesNotMatch(ageCheck.title, /Very young|Brand new/i);
  assert.equal(r.verdict, "green");
});

test("pools without a created date are Age unknown, not a young-token flag", () => {
  const undated = mkPool("NoDate11111111111111111111111111111111111", null, "20000");
  const r = buildReport({
    mint: "x".padEnd(32, "1"),
    mintInfo: mintInfoOff,
    now: NOW,
    cg: mkCg({ pools: [undated], marketCap: "8000", liq: "20000", holders: 80 }),
  });
  const ageCheck = r.checks.find((c) => c.id === "age");
  assert.equal(ageCheck.sev, "unknown");
  assert.equal(ageCheck.title, "Age unknown");
});

test("mergePools keeps top pools first and adds unique older ones", () => {
  const top = [mkPool("Top11111111111111111111111111111111111111", "2026-12-06T00:00:00Z")];
  const listed = [
    mkPool("Top11111111111111111111111111111111111111", "2026-12-06T00:00:00Z"),
    mkPool("Old11111111111111111111111111111111111111", "2024-01-01T00:00:00Z"),
  ];
  const merged = mergePools(top, listed);
  assert.deepEqual(merged.map((p) => p.attributes.address), [
    "Top11111111111111111111111111111111111111",
    "Old11111111111111111111111111111111111111",
  ]);
});

test("fetchCoinGecko asks for the volume-sorted pool list and ages from the oldest", async () => {
  const young = mkPool("YoungTop111111111111111111111111111111111", "2026-12-05T05:48:22Z", "5925457165");
  const old = mkPool("OldHist1111111111111111111111111111111111", "2024-11-07T22:38:00Z", "14000000");
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const seen = [];
  const fakeFetch = async (url) => {
    seen.push(url);
    let body;
    if (url.includes(`/tokens/${mint}/pools`)) body = { data: [old] };
    else if (url.includes("/info")) body = { data: { attributes: { name: "USD Coin", symbol: "USDC", gt_verified: true, holders: { count: 9680622, distribution_percentage: { top_10: "38.7" } } } } };
    else if (url.includes("/trades")) body = { data: [] };
    else body = {
      data: { attributes: { name: "USD Coin", symbol: "USDC", price_usd: "1", market_cap_usd: "69063685393", total_reserve_in_usd: "303002311", volume_usd: { h24: "1000" }, coingecko_coin_id: "usd-coin" } },
      included: [young],
    };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const cg = await fetchCoinGecko(mint, {}, fakeFetch);
  assert.ok(seen.some((u) => u.includes(PATHS.tokenPools(mint).split("?")[0]) && u.includes("sort=h24_volume_usd_desc")));
  assert.equal(cg.pools[0].attributes.address, young.attributes.address);
  assert.ok(cg.pools.some((p) => p.attributes.address === old.attributes.address));
  const r = buildReport({ mint, mintInfo: mintInfoOff, now: NOW, cg });
  const ageCheck = r.checks.find((c) => c.id === "age");
  assert.equal(ageCheck.sev, "ok");
  assert.match(ageCheck.title, /Trading for /);
});
