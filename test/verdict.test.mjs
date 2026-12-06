import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, summariseTrades } from "../src/verdict.js";
import { parseMint } from "../src/solana.js";
import { cgConfig } from "../src/coingecko.js";
import { handleApi } from "../src/worker.js";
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
