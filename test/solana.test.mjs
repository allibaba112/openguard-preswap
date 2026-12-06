import { test } from "node:test";
import assert from "node:assert/strict";
import { rpcGetMint, parseMint, DEFAULT_RPCS } from "../src/solana.js";
import { SAMPLES } from "../src/samples/index.js";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const okBody = SAMPLES[JUP].rpc;
const env = { SOLANA_RPC_RETRY_MS: 0 };

const jsonRes = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("falls through to the next free RPC after HTTP 403", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.includes("publicnode")) return jsonRes({ error: "blocked" }, 403);
    if (url.includes("leorpc")) return jsonRes(okBody, 200);
    return jsonRes({ error: "no" }, 503);
  };
  const body = await rpcGetMint(JUP, env, fetchImpl);
  assert.equal(parseMint(body).isMint, true);
  assert.equal(parseMint(body).program, "spl-token");
  assert.ok(seen.some((u) => u.includes("publicnode")));
  assert.ok(seen.some((u) => u.includes("leorpc")));
});

test("retries a flaky endpoint before giving up on it", async () => {
  let n = 0;
  const fetchImpl = async (url) => {
    if (!url.includes("publicnode")) return jsonRes({ error: "skip" }, 503);
    n += 1;
    if (n < 3) return jsonRes({ error: "rate limit" }, 403);
    return jsonRes(okBody, 200);
  };
  const body = await rpcGetMint(JUP, env, fetchImpl);
  assert.equal(n, 3);
  assert.equal(parseMint(body).isMint, true);
});

test("JSON-RPC errors also fall through to the next endpoint", async () => {
  const fetchImpl = async (url) => {
    if (url.includes("publicnode")) return jsonRes({ jsonrpc: "2.0", error: { code: -32603, message: "Internal JSON-RPC error." } }, 200);
    if (url.includes("leorpc")) return jsonRes(okBody, 200);
    return jsonRes({ error: "no" }, 503);
  };
  const body = await rpcGetMint(JUP, env, fetchImpl);
  assert.equal(parseMint(body).isMint, true);
});

test("a configured SOLANA_RPC_URL is tried first, then the public list", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url === "https://example-rpc.test") return jsonRes({ error: "down" }, 503);
    if (url === DEFAULT_RPCS[0]) return jsonRes(okBody, 200);
    return jsonRes({ error: "no" }, 503);
  };
  await rpcGetMint(JUP, { ...env, SOLANA_RPC_URL: "https://example-rpc.test" }, fetchImpl);
  assert.equal(seen[0], "https://example-rpc.test");
  assert.equal(seen.at(-1), DEFAULT_RPCS[0]);
});

test("throws once every free endpoint has failed", async () => {
  const fetchImpl = async () => jsonRes({ error: "blocked" }, 403);
  await assert.rejects(() => rpcGetMint(JUP, env, fetchImpl), /Solana RPC HTTP 403/);
});
