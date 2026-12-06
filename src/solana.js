// Solana RPC reads: the mint account itself, parsed by the RPC node.
// Tells us mint authority, freeze authority, supply, decimals, which token
// program owns it (classic SPL Token or Token-2022) and any Token-2022 extensions.

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
// Solana's own public RPC blocks requests from Cloudflare Workers, so the default
// tries PublicNode first. For production, set SOLANA_RPC_URL (e.g. a free Helius key) as a secret.
const DEFAULT_RPCS = ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"];

export const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function rpcGetMint(mint, env = {}, fetchImpl = fetch) {
  const urls = env.SOLANA_RPC_URL ? [env.SOLANA_RPC_URL] : DEFAULT_RPCS;
  let lastErr;
  for (const url of urls) {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getAccountInfo",
          params: [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
        }),
      });
      if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
      const body = await res.json();
      if (body.error) throw new Error(`Solana RPC error: ${body.error.message}`);
      return body; // raw JSON-RPC response; parsed by parseMint
    } catch (e) { lastErr = e; }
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
