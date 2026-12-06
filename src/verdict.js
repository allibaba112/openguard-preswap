// Turns Solana + CoinGecko data into a traffic-light verdict with plain-language reasons.
// Pure function: no network, easy to test.

const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");

export function usd(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "unknown";
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${n.toFixed(2)}`;
  if (a === 0) return "$0";
  return `$${n.toPrecision(3)}`;
}

export function age(ms) {
  const pl = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const h = ms / 3.6e6;
  if (h < 1) return pl(Math.max(1, Math.round(h * 60)), "minute");
  if (h < 48) return pl(Math.round(h), "hour");
  const d = h / 24;
  if (d < 60) return pl(Math.round(d), "day");
  if (d < 730) return pl(Math.round(d / 30), "month");
  return `${(d / 365).toFixed(1)} years`;
}

const WEEK_MS = 7 * 864e5;

// Signals that a young pool list is probably incomplete, not a new token.
// We never invent an age from these; we only refuse to flag the token as new.
export function looksEstablished(tok, info) {
  const mcap = num(tok?.market_cap_usd);
  const liq = num(tok?.total_reserve_in_usd);
  const holders = num(info?.holders?.count);
  return Boolean(
    tok?.coingecko_coin_id
    || info?.gt_verified
    || (mcap !== null && mcap >= 10_000_000)
    || (liq !== null && liq >= 1_000_000)
    || (holders !== null && holders >= 10_000),
  );
}

export function oldestPoolAgeMs(pools) {
  const ages = (pools || []).map((p) => p.ageMs).filter((x) => x !== null && Number.isFinite(x) && x >= 0);
  return ages.length ? Math.max(...ages) : null;
}

// Summarise recent trades into buy/sell volume.
// A trade is a sell of *this* token when the token is what left the trader's wallet.
export function summariseTrades(tradesResp, now, mint) {
  const rows = tradesResp?.data || [];
  if (!rows.length) return null;
  let buyUsd = 0, sellUsd = 0, buys = 0, sells = 0, oldest = now;
  const sellers = new Set();
  for (const t of rows) {
    const a = t.attributes || {};
    const v = num(a.volume_in_usd) || 0;
    const ts = Date.parse(a.block_timestamp);
    if (ts < oldest) oldest = ts;
    const isSell = mint && (a.from_token_address === mint || a.to_token_address === mint) ? a.from_token_address === mint : a.kind === "sell";
    if (isSell) { sellUsd += v; sells++; if (a.tx_from_address) sellers.add(a.tx_from_address); }
    else { buyUsd += v; buys++; }
  }
  const total = buyUsd + sellUsd;
  return { count: rows.length, buys, sells, buyUsd, sellUsd, uniqueSellers: sellers.size,
    sellShare: total > 0 ? sellUsd / total : null, windowMs: Math.max(0, now - oldest) };
}

export function buildReport({ mint, mintInfo, cg, now = Date.now() }) {
  const checks = [];
  const add = (c) => checks.push(c);
  const tok = cg?.token?.data?.attributes || null;
  const info = cg?.info?.data?.attributes || null;
  const pools = (cg?.pools || []).map((p) => {
    const a = p.attributes;
    return {
      address: a.address,
      name: a.name,
      dex: p.relationships?.dex?.data?.id || null,
      liquidityUsd: num(a.reserve_in_usd),
      createdAt: a.pool_created_at,
      ageMs: a.pool_created_at ? now - Date.parse(a.pool_created_at) : null,
      volume24hUsd: num(a.volume_usd?.h24),
      priceChange24h: num(a.price_change_percentage?.h24),
      tx24h: a.transactions?.h24 || null,
    };
  });

  // An issuer-run token (stablecoin, big listed project) often keeps authorities on purpose.
  // We still flag it, but as "be careful" rather than "high risk".
  const established = Boolean(tok?.coingecko_coin_id && info?.gt_verified);
  const issuerSev = established ? "warn" : "bad";
  const issuerNote = established
    ? " This is common for stablecoins and big listed projects, but it means you have to trust whoever controls it."
    : "";

  // ---- Solana on-chain checks ----
  let mintAuth, freezeAuth, authSource = "solana"; // undefined = unknown
  if (mintInfo?.isMint) {
    mintAuth = mintInfo.mintAuthority; freezeAuth = mintInfo.freezeAuthority;
  } else if (info) {
    // RPC failed: fall back to CoinGecko's reading of the same fields.
    authSource = "coingecko";
    mintAuth = info.mint_authority === "yes" ? "(set)" : info.mint_authority === "no" ? null : undefined;
    freezeAuth = info.freeze_authority === "yes" ? "(set)" : info.freeze_authority === "no" ? null : undefined;
  }

  if (mintAuth === undefined) {
    add({ id: "mint", sev: "unknown", source: authSource, title: "Can more be created?", text: "We couldn't read this right now." });
  } else if (mintAuth) {
    add({ id: "mint", sev: issuerSev, source: authSource, title: "More tokens can be created",
      text: `Someone (${short(mintAuth) || "the creator"}) can still print new tokens at any time, which can water down what you hold.${issuerNote}` });
  } else {
    add({ id: "mint", sev: "ok", source: authSource, title: "Fixed supply", text: "No one can create more of this token. The mint authority is switched off." });
  }

  if (freezeAuth === undefined) {
    add({ id: "freeze", sev: "unknown", source: authSource, title: "Can your tokens be frozen?", text: "We couldn't read this right now." });
  } else if (freezeAuth) {
    add({ id: "freeze", sev: issuerSev, source: authSource, title: "Your tokens can be frozen",
      text: `Someone (${short(freezeAuth) || "the creator"}) can freeze the tokens in your wallet, so you couldn't sell or send them.${issuerNote}` });
  } else {
    add({ id: "freeze", sev: "ok", source: authSource, title: "Can't be frozen", text: "No one can freeze this token in your wallet." });
  }

  if (mintInfo?.isMint) {
    const ext = Object.fromEntries((mintInfo.extensions || []).map((e) => [e.name, e.state]));
    if (mintInfo.program === "spl-token") {
      add({ id: "program", sev: "ok", source: "solana", title: "Standard token", text: "Uses the classic Solana token program, with no hidden extra features." });
    } else {
      let flagged = false;
      if (ext.permanentDelegate?.delegate) { flagged = true;
        add({ id: "permanentDelegate", sev: issuerSev, source: "solana", title: "Tokens can be taken from any wallet",
          text: `This token has a "permanent delegate" (${short(ext.permanentDelegate.delegate)}) that can move or burn tokens from any wallet, including yours.${issuerNote}` }); }
      if (ext.nonTransferable) { flagged = true;
        add({ id: "nonTransferable", sev: "bad", source: "solana", title: "Can't be sent or sold", text: "This token is non-transferable. Once you hold it, you can't move it." }); }
      if (ext.defaultAccountState?.accountState === "frozen") { flagged = true;
        add({ id: "defaultFrozen", sev: "bad", source: "solana", title: "New holders start frozen", text: "Wallets that receive this token start frozen until the creator unfreezes them." }); }
      if (ext.pausableConfig || ext.pausable) { flagged = true;
        add({ id: "pausable", sev: issuerSev, source: "solana", title: "Transfers can be paused", text: `The creator can pause all transfers of this token.${issuerNote}` }); }
      if (ext.transferHook) {
        if (ext.transferHook.programId) { flagged = true;
          add({ id: "transferHook", sev: "warn", source: "solana", title: "Custom code runs on every transfer", text: "Each transfer calls the creator's own program, which could block or tax your sale." });
        } else if (ext.transferHook.authority) {
          add({ id: "transferHook", sev: "info", source: "solana", title: "Transfer hook switched off (for now)", text: `No custom code runs on transfers today, but ${short(ext.transferHook.authority)} can turn it on later.` });
        }
      }
      const fee = ext.transferFeeConfig;
      if (fee) {
        const bps = Math.max(num(fee.newerTransferFee?.transferFeeBasisPoints) || 0, num(fee.olderTransferFee?.transferFeeBasisPoints) || 0);
        if (bps > 0) { flagged = true;
          add({ id: "transferFee", sev: bps >= 500 ? "bad" : "warn", source: "solana", title: `${(bps / 100).toFixed(2)}% fee on every transfer`, text: `Every time this token moves, ${(bps / 100).toFixed(2)}% is taken as a fee, including when you sell.` });
        } else if (fee.transferFeeConfigAuthority) {
          add({ id: "transferFee", sev: "info", source: "solana", title: "Transfer fee is 0% today", text: `There's no fee now, but ${short(fee.transferFeeConfigAuthority)} can switch one on later.` });
        }
      }
      if (!flagged) add({ id: "program", sev: "ok", source: "solana", title: "Token-2022, no risky features", text: "Uses the newer Token-2022 program, without features that let the creator take or block your tokens." });
    }
  }

  // ---- CoinGecko market checks ----
  if (!tok || !pools.length) {
    add({ id: "market", sev: "bad", source: "coingecko", title: "No market found", text: "CoinGecko has no trading pools for this token. You may not be able to sell it after you buy." });
  } else {
    const liq = num(tok.total_reserve_in_usd) ?? pools.reduce((s, p) => s + (p.liquidityUsd || 0), 0);
    if (liq < 10_000) add({ id: "liquidity", sev: "bad", source: "coingecko", title: `Very little liquidity (${usd(liq)})`, text: "Even a small sale will move the price a lot, and you may get much less back than you expect." });
    else if (liq < 100_000) add({ id: "liquidity", sev: "warn", source: "coingecko", title: `Thin liquidity (${usd(liq)})`, text: "Bigger trades will move the price. Keep your swap small." });
    else add({ id: "liquidity", sev: "ok", source: "coingecko", title: `Healthy liquidity (${usd(liq)})`, text: "There's enough money in the pools to buy and sell normal amounts." });

    // Oldest pool we were given is a lower bound, not a complete history.
    // Volume-sorted or "top" lists often omit early pools, so a young date
    // on a well-known token is treated as unknown rather than a false flag.
    const oldest = oldestPoolAgeMs(pools);
    if (oldest !== null && oldest >= WEEK_MS) {
      add({ id: "age", sev: "ok", source: "coingecko", title: `Trading for ${age(oldest)}`, text: "It has a track record, which lowers (but doesn't remove) the risk of a quick rug pull." });
    } else if (oldest !== null && !looksEstablished(tok, info)) {
      if (oldest < 864e5) add({ id: "age", sev: "bad", source: "coingecko", title: `Brand new (${age(oldest)} old)`, text: "It only started trading recently. Most rug pulls happen in a token's first days." });
      else add({ id: "age", sev: "warn", source: "coingecko", title: `Very young (${age(oldest)} old)`, text: "It has been trading for less than a week, so there's little track record." });
    } else {
      add({ id: "age", sev: "unknown", source: "coingecko", title: "Age unknown", text: "We couldn't find a reliable first-trade date, so we aren't treating this token as new or as established." });
    }

    const vol = num(tok.volume_usd?.h24);
    if (vol !== null && vol < 1000) add({ id: "volume", sev: "warn", source: "coingecko", title: `Hardly traded (${usd(vol)} in 24h)`, text: "Very few people traded it in the last day, so it may be hard to sell." });

    const ch = pools[0]?.priceChange24h;
    if (ch !== null && ch !== undefined) {
      if (ch <= -50) add({ id: "dump", sev: "bad", source: "coingecko", title: `Price down ${Math.abs(ch).toFixed(0)}% today`, text: "The price has crashed in the last 24 hours." });
      else if (ch <= -25) add({ id: "dump", sev: "warn", source: "coingecko", title: `Price down ${Math.abs(ch).toFixed(0)}% today`, text: "The price has dropped sharply in the last 24 hours." });
    }
  }

  const tr = summariseTrades(cg?.trades, now, mint);
  if (tr && tr.count >= 10 && tr.sellShare !== null && tr.buyUsd + tr.sellUsd >= 500) {
    const pct = Math.round(tr.sellShare * 100);
    const win = age(tr.windowMs || 1);
    const steady = pools[0]?.priceChange24h !== null && pools[0]?.priceChange24h !== undefined && Math.abs(pools[0].priceChange24h) < 2;
    if (tr.sellShare >= 0.7 && steady) add({ id: "sells", sev: "info", source: "coingecko", title: `Mostly sells, price steady (${pct}% sells)`, text: `In the last ${tr.count} trades (about ${win}), most of the money traded was selling, but the price barely moved in 24 hours, so buyers are absorbing it.` });
    else if (tr.sellShare >= 0.7) add({ id: "sells", sev: "warn", source: "coingecko", title: `Heavy selling (${pct}% sells)`, text: `In the last ${tr.count} trades (about ${win}), ${pct}% of the money traded was people selling. Sellers may know something.` });
    else add({ id: "sells", sev: "ok", source: "coingecko", title: `Normal buying and selling (${pct}% sells)`, text: `In the last ${tr.count} trades (about ${win}), buys and sells were reasonably balanced.` });
  }

  // Holder concentration: Analyst top_holders if we have it, else the keyless distribution.
  const th = cg?.holders?.data?.attributes?.holders;
  let top10 = null, holderSource = null;
  if (Array.isArray(th) && th.length) { top10 = th.slice(0, 10).reduce((s, h) => s + (num(h.percentage) || 0), 0); holderSource = "top_holders"; }
  else if (info?.holders?.distribution_percentage?.top_10) { top10 = num(info.holders.distribution_percentage.top_10); holderSource = "distribution"; }
  if (top10 !== null) {
    const count = info?.holders?.count;
    const cTxt = count ? ` It has about ${Number(count).toLocaleString("en-US")} holders.` : "";
    if (top10 >= 90) add({ id: "holders", sev: "bad", source: "coingecko", title: `Top 10 wallets own ${top10.toFixed(0)}%`, text: `Almost everything sits in a few wallets. If they sell, the price can collapse.${cTxt}` });
    else if (top10 >= 70) add({ id: "holders", sev: "warn", source: "coingecko", title: `Top 10 wallets own ${top10.toFixed(0)}%`, text: `A few wallets hold most of the supply (some may be pools or exchanges). Big sales by them would hit the price.${cTxt}` });
    else add({ id: "holders", sev: "ok", source: "coingecko", title: `Top 10 wallets own ${top10.toFixed(0)}%`, text: `Ownership is reasonably spread out.${cTxt}` });
  }

  if (info?.is_honeypot === "yes") add({ id: "honeypot", sev: "bad", source: "coingecko", title: "Flagged as a honeypot", text: "You may be able to buy this token but not sell it." });
  if (num(info?.gt_score) !== null && num(info.gt_score) < 30) add({ id: "gtscore", sev: "warn", source: "coingecko", title: `Low trust score (${Math.round(info.gt_score)}/100)`, text: "GeckoTerminal's score, based on pools, trading, age, info and holders, is low." });

  const bad = checks.filter((c) => c.sev === "bad").length;
  const warn = checks.filter((c) => c.sev === "warn").length;
  const verdict = bad ? "red" : warn ? "amber" : "green";
  const headline = { red: "High risk. We wouldn't swap this.", amber: "Be careful. Some things need your attention.", green: "No red flags found." }[verdict];
  const order = { bad: 0, warn: 1, unknown: 2, info: 3, ok: 4 };
  checks.sort((a, b) => order[a.sev] - order[b.sev]);

  return {
    mint,
    verdict,
    headline,
    counts: { bad, warn },
    token: {
      name: tok?.name || info?.name || null,
      symbol: tok?.symbol || info?.symbol || null,
      image: info?.image?.small || tok?.image_url || null,
      priceUsd: num(tok?.price_usd),
      marketCapUsd: num(tok?.market_cap_usd),
      fdvUsd: num(tok?.fdv_usd),
      liquidityUsd: num(tok?.total_reserve_in_usd) ?? (pools.length ? pools.reduce((s, p) => s + (p.liquidityUsd || 0), 0) : null),
      volume24hUsd: num(tok?.volume_usd?.h24) ?? (pools.length ? pools.reduce((s, p) => s + (p.volume24hUsd || 0), 0) : null),
      coingeckoCoinId: tok?.coingecko_coin_id || null,
      gtScore: num(info?.gt_score),
      gtVerified: info?.gt_verified ?? null,
      holderCount: info?.holders?.count ?? null,
      holderDistribution: info?.holders?.distribution_percentage || null,
      topHolders: Array.isArray(th) ? th.slice(0, 10).map((h) => ({ rank: h.rank, address: h.address, label: h.label, percentage: num(h.percentage) })) : null,
      holderSource,
    },
    onchain: mintInfo?.isMint ? {
      program: mintInfo.program, decimals: mintInfo.decimals, supply: mintInfo.supply,
      mintAuthority: mintInfo.mintAuthority, freezeAuthority: mintInfo.freezeAuthority,
      extensions: (mintInfo.extensions || []).map((e) => e.name), slot: mintInfo.slot,
    } : null,
    pools: pools.slice(0, 3),
    trades: tr,
    checks,
  };
}
