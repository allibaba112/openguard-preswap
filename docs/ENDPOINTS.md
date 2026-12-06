# CoinGecko endpoints used

All calls go through the Worker (`src/coingecko.js`). The browser never talks to CoinGecko and never sees a key.
Paths are the same on all three bases:

| Mode | Base URL | Auth header |
| --- | --- | --- |
| Keyless (no key set) | `https://api.geckoterminal.com/api/v2` | none (CoinGecko's public onchain API, about 30 calls/min shared) |
| Demo key | `https://api.coingecko.com/api/v3/onchain` | `x-cg-demo-api-key` |
| Analyst key (hackathon) | `https://pro-api.coingecko.com/api/v3/onchain` | `x-cg-pro-api-key` |

| # | Endpoint | What we use it for | Plan needed | Tested |
| --- | --- | --- | --- | --- |
| 1 | `GET /networks/solana/tokens/{mint}?include=top_pools` | Name, symbol, price, market cap, FDV, total liquidity, 24h volume, and the top 3 pools (liquidity, 24h price change) | Keyless / Demo / Analyst | Live, keyless |
| 1b | `GET /networks/solana/tokens/{mint}/pools?page=1&sort=h24_volume_usd_desc` | Up to 20 volume-sorted pools, so token age can use the oldest date we actually see. `include=top_pools` is often only the newest high-reserve pools | Keyless / Demo / Analyst | Live, keyless |
| 2 | `GET /networks/solana/tokens/{mint}/info` | Holder count and distribution (top 10 / 11–20 / 21–40 / rest), CoinGecko's mint and freeze authority reading (fallback if Solana RPC is down), honeypot flag, GeckoTerminal score, verified flag, logo | Keyless / Demo / Analyst | Live, keyless |
| 3 | `GET /networks/solana/pools/{top_pool}/trades` | Last trades in the main pool (up to 300 from the past 24h) for buy vs sell pressure | Keyless / Demo / Analyst | Live, keyless |
| 4 | `GET /networks/solana/tokens/{mint}/trades` | Trades across all of the token's pools (replaces #3) | **Analyst and above** | Unit test with mocked responses only (no key yet) |
| 5 | `GET /networks/solana/tokens/{mint}/top_holders?holders=10` | Top 10 holder wallets and their share (replaces the distribution from #2 and shows a table) | **Analyst and above** (beta) | Unit test with mocked responses only (no key yet) |

Calls per check: 4 on keyless or Demo, 5 on Analyst. Responses are cached for 60 seconds per Worker instance.

Checked on 6 Dec 2026 against docs.coingecko.com: #4 and #5 are marked "Analyst Plan and Above"; #1–#3 are in the Demo / Keyless endpoint list.
Keyless `api.geckoterminal.com` returns 401 for #4, #5 and the holders chart, so those only run when `CG_API_PLAN=analyst`.
`api.coingecko.com/api/v3/onchain/...` without a key returns 401 ("Requests without API key are not allowed"), which is why keyless mode uses the GeckoTerminal host.
