// Solana RPC reads: the mint account itself, parsed by the RPC node.
// Tells us mint authority, freeze authority, supply, decimals, which token
// program owns it (classic SPL Token or Token-2022) and any Token-2022 extensions.

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
// Solana's own public RPC blocks Cloudflare Worker IPs (HTTP 403). PublicNode
// is tried first but can also 403 or rate-limit those IPs, so we retry and
// fall through to other free, no-signup endpoints. Prefer SOLANA_RPC_URL when set.
export const DEFAULT_RPCS = [
  "https://solana-rpc.publicnode.com",
  "https://solana.leorpc.com/?api_key=FREE",
  "https://rpc.magicblock.app/mainnet",
  "https://api.mainnet.solana.com",
  "https://api.mainnet-beta.solana.com",
];

export const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const RETRIES = 2; // 3 attempts per endpoint
const RETRY_MS = 200;
const MAX_UPSTREAM_BYTES = 1_000_000;

async function readJson(res) {
  const len = Number(res.headers.get("content-length"));
  if (Number.isFinite(len) && len > MAX_UPSTREAM_BYTES) {
    const err = new Error("Solana RPC response too large");
    err.status = 502;
    throw err;
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_UPSTREAM_BYTES) {
    const err = new Error("Solana RPC response too large");
    err.status = 502;
    throw err;
  }
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    const err = new Error("Solana RPC response was not JSON");
    err.status = 502;
    throw err;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retryDelay = (env, attempt) => {
  const raw = env.SOLANA_RPC_RETRY_MS;
  const base = raw === undefined || raw === "" ? RETRY_MS : Number(raw);
  if (!Number.isFinite(base) || base <= 0) return 0;
  return base * (attempt + 1);
};

function rpcUrls(env = {}) {
  const preferred = (env.SOLANA_RPC_URL || "").trim();
  const urls = preferred ? [preferred] : [];
  for (const u of DEFAULT_RPCS) if (!urls.includes(u)) urls.push(u);
  return urls;
}

function isHardRpcError(e) {
  // Provider refused this method or request; skip straight to the next URL.
  const code = e?.rpcCode;
  return code === -32601 || code === -32602 || code === -32000;
}

export async function rpcGetMint(mint, env = {}, fetchImpl = fetch) {
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "getAccountInfo",
    params: [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
  });
  let lastErr;
  for (const url of rpcUrls(env)) {
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: payload,
        });
        if (!res.ok) {
          const err = new Error(`Solana RPC HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        const body = await readJson(res);
        if (body.error) {
          // Keep the numeric code for fallback decisions. Drop the provider's
          // message: it can echo the request URL, including an RPC key.
          const err = new Error("Solana RPC error");
          err.rpcCode = body.error.code;
          throw err;
        }
        return body; // raw JSON-RPC response; parsed by parseMint
      } catch (e) {
        lastErr = e;
        if (isHardRpcError(e) || attempt === RETRIES) break;
        const wait = retryDelay(env, attempt);
        if (wait) await sleep(wait);
      }
    }
  }
  throw lastErr;
}

export function parseMint(rpcBody) {
  const value = rpcBody?.result?.value;
  if (!value) return { exists: false };
  const owner = value.owner;
  const parsed = value.data?.parsed;
  if (![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(owner) || parsed?.type !== "mint") {
    return { exists: true, isMint: false, owner };
  }
  const i = parsed.info;
  return {
    exists: true,
    isMint: true,
    program: owner === TOKEN_2022_PROGRAM ? "token-2022" : "spl-token",
    mintAuthority: i.mintAuthority || null,
    freezeAuthority: i.freezeAuthority || null,
    supplyRaw: i.supply,
    decimals: i.decimals,
    supply: Number(i.supply) / 10 ** i.decimals,
    extensions: (i.extensions || []).map((e) => ({ name: e.extension, state: e.state || {} })),
    slot: rpcBody.result.context?.slot,
  };
}
