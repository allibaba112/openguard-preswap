# OpenGuard Pre-Swap Check

**Paste a Solana token address. Get a plain-language answer before you swap.**

Someone sends you a "hot new token" link. Before you swap, OpenGuard checks who controls the token and how it really trades, then gives you a traffic light with reasons in everyday words: *"Someone can still print new tokens"*, *"It started trading 4 minutes ago"*, *"Only $27K of liquidity, keep your swap small"*.

It's built for people new to crypto: no wallet connection, no charts, no jargon. It's read-only and never asks you to sign anything.

- **Live demo:** https://openguard-preswap.allibaba112.workers.dev
- **Demo video (≤ 3 min):** [Watch on X](https://x.com/ayuba_alli/status/2129514814934589448)
- **Track:** Long Tail: Consumer Apps with CoinGecko Data (Superteam × CoinGecko API)

| Home | Green: Jupiter (live data) |
| --- | --- |
| ![Home](docs/01-home.png) | ![Green verdict for JUP](docs/02-green-jup-live.png) |
| **Amber: PayPal USD (live data)** | **Red: brand-new meme token (labelled sample data)** |
| ![Amber verdict for PYUSD](docs/03-amber-pyusd-live.png) | ![Red verdict for a new token](docs/04-red-new-token-sample.png) |

## What it checks

| Check | Source | Red / amber when… |
| --- | --- | --- |
| Can more tokens be created? (mint authority) | Solana RPC | the mint authority is still set |
| Can your tokens be frozen? (freeze authority) | Solana RPC | the freeze authority is still set |
| Token-2022 extensions | Solana RPC | permanent delegate, active transfer hook, transfer fee, non-transferable, default-frozen accounts, pausable |
| Liquidity | CoinGecko | under $10K (red) or $100K (amber) |
| Market age (oldest of the top pools) | CoinGecko | under 1 day (red) or 7 days (amber) |
| Sell pressure (recent trades) | CoinGecko | 70%+ of recent trade volume is selling while the price is falling |
| Price crash | CoinGecko | down 25% (amber) or 50% (red) in 24h |
| Holder concentration | CoinGecko | top 10 wallets own 70% (amber) or 90% (red) |
| Trading activity | CoinGecko | under $1K volume in 24h |
| Honeypot flag / GeckoTerminal score | CoinGecko | flagged as a honeypot, or score below 30/100 |

Any red reason makes the verdict **red**; otherwise any amber reason makes it **amber**; otherwise **green**.
Tokens that are listed on CoinGecko and have verified info (stablecoins, big projects) still get their authority and delegate flags, but as amber with a note that you are trusting the issuer, rather than red.

## How CoinGecko API is used

CoinGecko's onchain (GeckoTerminal) data drives every market-side reason on the screen. For each check the Worker calls:

1. **Token data with top pools**: `GET /onchain/networks/solana/tokens/{mint}?include=top_pools`: price, liquidity, 24h volume, market cap, and the top pools with their creation dates (pool age) and 24h price change.
2. **Token info**: `GET /onchain/networks/solana/tokens/{mint}/info`: holder count and holder distribution (top 10 / 11–20 / 21–40 / rest), honeypot flag, GeckoTerminal score, verified flag, logo, and CoinGecko's own mint and freeze authority reading (a fallback if the RPC is down).
3. **Recent trades in the main pool**: `GET /onchain/networks/solana/pools/{pool}/trades`: buy vs sell volume, used for "heavy selling" warnings.
4. **With the Analyst plan:** `GET /onchain/networks/solana/tokens/{mint}/trades` (trades across all pools) and `GET /onchain/networks/solana/tokens/{mint}/top_holders` (the actual top 10 holder wallets).

Endpoint-by-endpoint plan requirements are in [docs/ENDPOINTS.md](docs/ENDPOINTS.md). The app works on the free Demo plan (and even keyless). The Analyst plan adds top holders and token-wide trades. The [live demo](https://openguard-preswap.allibaba112.workers.dev) uses the Analyst plan, so those two endpoints are included in each check.

Attribution ("On-chain market data provided by GeckoTerminal · Powered by CoinGecko API", linked) sits directly under every result, and in the footer of every page, following CoinGecko's attribution guide.

## How Solana is used

The Worker reads the token's **mint account directly from Solana mainnet** (`getAccountInfo` with `jsonParsed`), so the most important safety facts don't depend on any third party:

- **Mint authority:** can anyone still create new tokens?
- **Freeze authority:** can anyone freeze the token in your wallet?
- **Supply and decimals**
- **Token program:** classic SPL Token vs **Token-2022**, and every Token-2022 extension on the mint (permanent delegate, transfer hook, transfer fee config, non-transferable, default account state, pausable, metadata…), each explained in plain words.

It also rejects addresses that aren't token mints (for example a wallet or program) with a friendly message.

## Run it locally

Requirements: Node.js 20+.

```bash
git clone https://github.com/allibaba112/openguard-preswap.git && cd openguard-preswap
npm install
cp .env.example .dev.vars     # optional: add CG_API_KEY and set CG_API_PLAN
npm run dev                    # http://localhost:8787  (plain Node server, same code as the Worker)
# or run it inside the real Workers runtime:
npx wrangler dev               # http://localhost:8787
```

With no key, it uses CoinGecko's keyless public onchain API (low shared rate limit, fine for trying it). Add a Demo or Analyst key to `.dev.vars` for reliable use.

Other scripts:

```bash
npm test               # verdict rules, key handling, sample mode (no network)
npm run record         # re-record the sample tokens (keyless, real responses)
npm run screenshots    # regenerate docs/*.png with headless Chrome (needs `npm run dev` running)
```

### Configuration (`.env.example`)

| Variable | Meaning |
| --- | --- |
| `CG_API_KEY` | CoinGecko key. Secret: `.dev.vars` locally, `wrangler secret put` in production. Never in the frontend or git. |
| `CG_API_PLAN` | `demo` (api.coingecko.com, `x-cg-demo-api-key`) or `analyst` (pro-api.coingecko.com, `x-cg-pro-api-key`) |
| `MOCK_MODE` | `true` serves only the recorded sample tokens |
| `SOLANA_RPC_URL` | Optional RPC URL (e.g. Helius). Default: PublicNode, then `api.mainnet-beta.solana.com` |

## Deploy (Cloudflare)

One Worker serves both the static site (`web/`) and the API (`/api/*`):

```bash
npx wrangler login
npx wrangler secret put CG_API_KEY        # paste the key when prompted
npx wrangler deploy                       # prints https://openguard-preswap.<you>.workers.dev
```

Want the site on Cloudflare Pages instead? Deploy `web/` to Pages and set `window.OPENGUARD_API_BASE` in `web/config.js` to the Worker URL.

Note: Solana's own public RPC refuses requests from Cloudflare Workers, which is why the default is PublicNode. For production, set `SOLANA_RPC_URL` to your own RPC (a free Helius key works).

## Sample data, and being honest about it

The three example tokens have **real responses recorded** from the keyless CoinGecko onchain API and Solana mainnet (`src/samples/index.js`, recorded 6 Dec 2026). They're only used when you tick "Use recorded sample data", when `MOCK_MODE=true`, or when you choose "Show the recorded sample instead" after a rate-limit error. Whenever sample data is on screen, the result carries a **SAMPLE DATA · Not live** banner with the recording time, and the header pill changes to "Showing SAMPLE DATA (not live)". Live results never use samples.

## API

`GET /api/check?mint=<address>` returns the verdict, reasons, token facts, top pools and on-chain facts, plus `dataMode` (`keyless` / `demo` / `analyst` / `sample`) and which CoinGecko calls succeeded. `GET /api/status` returns the active mode (never the key). Everything is `GET`, and nothing writes anywhere.

## What was built for the hackathon

This is a new, standalone project started on 6 Dec 2026 during the hackathon (1–15 Dec). It doesn't share code with other OpenGuard repositories.

## Limitations

- A green light means no red flags were found, **not** that a token is safe. Not financial advice.
- Holder concentration counts pools and exchange wallets as holders. The Analyst `top_holders` table shows labels where CoinGecko has them.
- Keyless mode shares CoinGecko's public rate limit. If it's busy, you'll be asked to wait or view the sample.
- Each isolate allows 30 checks a minute per IP (no paid Cloudflare rate-limit product). Repeated checks for the same token are cached for 60 seconds.

## Project layout

```
src/worker.js       Cloudflare Worker: /api/* + static assets
src/coingecko.js    CoinGecko onchain client (keyless / Demo / Analyst)
src/solana.js       Solana RPC mint-account reads
src/verdict.js      Traffic-light rules and plain-language reasons
src/samples/        Recorded real responses for the sample tokens
web/                Static frontend (no build step)
scripts/            Local dev server, sample recorder, screenshot script
test/               node:test unit tests
docs/               Screenshots and the endpoint list
```

Built by [OpenGuard Labs](https://allibaba.pages.dev). Data provided by [CoinGecko](https://www.coingecko.com/en/api?utm_source=openguard-preswap&utm_medium=referral) and [GeckoTerminal](https://www.geckoterminal.com?utm_source=openguard-preswap&utm_medium=referral). Not affiliated with or endorsed by CoinGecko.
