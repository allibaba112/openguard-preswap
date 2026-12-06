const API = (window.OPENGUARD_API_BASE || "").replace(/\/$/, "");
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Same rule as the Worker (src/solana.js): Solana base58, 32–44 characters.
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MINT_HINT = "That doesn't look like a Solana token address. It should be 32 to 44 letters and numbers.";
const usd = (n) => {
  if (n === null || n === undefined || Number.isNaN(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${n.toFixed(a >= 100 ? 0 : 4).replace(/\.?0+$/, "")}`;
  return `$${n.toPrecision(3)}`;
};
const when = (iso) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
const MODE_TEXT = {
  keyless: "Live data · CoinGecko keyless API",
  demo: "Live data · CoinGecko Demo API",
  analyst: "Live data · CoinGecko Analyst API",
  sample: "Showing SAMPLE DATA (not live)",
};
let forcedSample = false;
let samples = [];
let runId = 0;
let shownMint = "";
let shownSample = false;

function mintFromUrl() {
  return (new URLSearchParams(location.search).get("mint") || "").trim();
}
function sampleWanted() {
  return forcedSample || $("useSample").checked;
}
function sampleFromUrl() {
  return new URLSearchParams(location.search).get("sample") === "1";
}

// Never write the token address into the address bar. Shared ?mint= links are
// honoured, then immediately cleaned back to / with replaceState.
function cleanUrl() {
  const path = location.pathname || "/";
  if (location.search || location.hash) history.replaceState(null, "", path);
}

function shareUrl(mint, sample) {
  const u = new URL(location.pathname || "/", location.origin);
  u.searchParams.set("mint", mint);
  if (sample) u.searchParams.set("sample", "1");
  return u.toString();
}

async function copyShareLink() {
  if (!shownMint) return;
  const url = shareUrl(shownMint, shownSample);
  const btn = $("copyLink");
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url); ok = true; }
  } catch { /* try the fallback below */ }
  if (!ok) {
    try {
      const ta = document.createElement("textarea");
      ta.className = "clipboard-shim";
      ta.value = url;
      ta.readOnly = true;
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand("copy");
      ta.remove();
    } catch (e) { console.error(e); }
  }
  if (ok && btn) {
    btn.textContent = "Copied";
    btn.disabled = true;
    setTimeout(() => { btn.textContent = "Copy link"; btn.disabled = false; }, 1600);
  }
}

function hideResult() {
  const res = $("result");
  res.hidden = true;
  res.className = "result";
  $("sampleBanner").hidden = true;
  $("sampleBanner").innerHTML = "";
  $("tokenrow").innerHTML = "";
  $("checks").innerHTML = "";
  $("details").innerHTML = "";
  $("headline").textContent = "";
  $("vlabel").textContent = "";
  $("vsub").textContent = "";
  $("status").hidden = true;
  $("status").innerHTML = "";
  shownMint = "";
  shownSample = false;
}

function clearCheck() {
  runId += 1;
  hideResult();
  cleanUrl();
}

async function init() {
  try {
    const [st, sm] = await Promise.all([fetch(`${API}/api/status`).then((r) => r.json()), fetch(`${API}/api/samples`).then((r) => r.json())]);
    samples = sm;
    forcedSample = st.mode === "sample";
    setPill(st.mode);
    if (forcedSample) { $("useSample").checked = true; $("useSample").disabled = true; }
  } catch { /* status is optional */ }
  $("chips").innerHTML = samples.map((s) => `<button class="chip" data-mint="${esc(s.mint)}">${esc(s.label.split(":")[0])}</button>`).join("");
  $("chips").addEventListener("click", (e) => { const b = e.target.closest(".chip"); if (b) { $("mint").value = b.dataset.mint; run(); } });
  $("form").addEventListener("submit", (e) => { e.preventDefault(); run(); });
  $("mint").addEventListener("input", () => {
    const v = $("mint").value.trim();
    if (!v) { clearCheck(); return; }
    if (v !== shownMint) {
      runId += 1;
      hideResult();
    }
  });
  const incomingMint = mintFromUrl();
  if (!forcedSample && sampleFromUrl()) $("useSample").checked = true;
  if (incomingMint) {
    $("mint").value = incomingMint;
    cleanUrl();
    run();
  }
}

function setPill(mode) {
  const m = $("mode");
  m.textContent = MODE_TEXT[mode] || mode;
  m.className = `mode ${mode === "sample" ? "sample" : "live"}`;
  m.hidden = false;
}

function showStatus(html, err = false) { const s = $("status"); s.innerHTML = html; s.className = `status${err ? " err" : ""}`; s.hidden = false; }

async function run() {
  const mint = $("mint").value.trim();
  if (!mint) { clearCheck(); return; }
  if (!MINT_RE.test(mint)) {
    runId += 1;
    hideResult();
    showStatus(esc(MINT_HINT), true);
    cleanUrl();
    return;
  }
  const sample = sampleWanted();
  cleanUrl();
  const id = ++runId;
  $("go").disabled = true;
  hideResult();
  showStatus(sample ? "Loading recorded sample…" : "Reading Solana and CoinGecko…");
  try {
    const q = new URLSearchParams({ mint }); if (sample) q.set("sample", "1");
    const r = await fetch(`${API}/api/check?${q}`);
    const data = await r.json();
    if (id !== runId) return;
    if (!r.ok) {
      const canSample = !sample && samples.some((s) => s.mint === mint);
      showStatus(esc(data.error || "Something went wrong.") + (canSample ? ` <button class="chip" id="trySample">Show the recorded sample instead</button>` : ""), true);
      if (canSample) $("trySample").onclick = () => { $("useSample").checked = true; run(); };
      return;
    }
    $("status").hidden = true;
    render(data);
  } catch (e) {
    if (id !== runId) return;
    console.error(e);
    showStatus("Couldn't reach the checker. Check your connection and try again.", true);
  } finally {
    if (id === runId) $("go").disabled = false;
  }
}

function render(d) {
  const res = $("result");
  res.className = `result v-${d.verdict}`;
  const sb = $("sampleBanner");
  if (d.dataMode === "sample") {
    sb.innerHTML = `<b>SAMPLE DATA</b> · Not live. These are real responses recorded on ${esc(when(d.sampleRecordedAt))}. Prices and trades have changed since. Untick "Use recorded sample data" for a live check.`;
    sb.hidden = false;
    setPill("sample");
  } else { sb.hidden = true; setPill(d.dataMode); }

  $("vlabel").textContent = { red: "Red · high risk", amber: "Amber · be careful", green: "Green · no red flags" }[d.verdict];
  $("headline").textContent = d.headline;
  const n = d.counts;
  $("vsub").textContent = `${n.bad} serious ${n.bad === 1 ? "issue" : "issues"}, ${n.warn} ${n.warn === 1 ? "warning" : "warnings"} · ${d.dataMode === "sample" ? "recorded" : "checked"} ${when(d.checkedAt)}`;

  const t = d.token;
  $("tokenrow").innerHTML = `
    ${t.image ? `<img src="${esc(t.image)}" alt="" />` : ""}
    <div class="tokenrow-meta"><div class="name">${esc(t.name || "Unknown token")} ${t.symbol && t.symbol.toLowerCase() !== (t.name || "").toLowerCase() ? `<span class="muted">${esc(t.symbol)}</span>` : ""}</div><div class="addr">${esc(d.mint)} <button type="button" class="copylink" id="copyLink">Copy link</button></div></div>
    <div class="stat"><b>${usd(t.priceUsd)}</b><span>Price</span></div>
    <div class="stat"><b>${usd(t.liquidityUsd)}</b><span>Liquidity</span></div>
    <div class="stat"><b>${usd(t.volume24hUsd)}</b><span>24h volume</span></div>
    ${t.holderCount ? `<div class="stat"><b>${Number(t.holderCount).toLocaleString()}</b><span>Holders</span></div>` : ""}`;

  const icon = { bad: "!", warn: "!", ok: "✓", info: "i", unknown: "?" };
  $("checks").innerHTML = d.checks.map((c) => `
    <li class="sev-${c.sev}"><span class="ic">${icon[c.sev]}</span>
      <div><div class="t">${esc(c.title)}<span class="src">${c.source === "solana" ? "Solana" : "CoinGecko"}</span></div><div class="d">${esc(c.text)}</div></div></li>`).join("");

  const pools = (d.pools || []).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.dex || "")}</td><td>${usd(p.liquidityUsd)}</td><td>${usd(p.volume24hUsd)}</td><td>${p.createdAt ? esc(new Date(p.createdAt).toLocaleDateString()) : "–"}</td></tr>`).join("");
  const oc = d.onchain;
  const holders = t.topHolders ? `<h4>Top holders</h4><table><tr><th>#</th><th>Wallet</th><th>Share</th></tr>${t.topHolders.map((h) => `<tr><td>${h.rank}</td><td>${esc(h.label || h.address)}</td><td>${h.percentage?.toFixed(2)}%</td></tr>`).join("")}</table>`
    : t.holderDistribution ? `<h4>Holder spread</h4><table><tr><th>Top 10</th><th>11–20</th><th>21–40</th><th>Everyone else</th></tr><tr>${["top_10", "11_20", "21_40", "rest"].map((k) => `<td>${Number(t.holderDistribution[k]).toFixed(1)}%</td>`).join("")}</tr></table>` : "";
  $("details").innerHTML = `
    ${pools ? `<h4>Top pools (CoinGecko)</h4><table><tr><th>Pool</th><th>DEX</th><th>Liquidity</th><th>24h volume</th><th>Created</th></tr>${pools}</table>` : ""}
    ${holders}
    ${oc ? `<h4>Mint account (Solana)</h4><table>
      <tr><th>Token program</th><td>${oc.program === "token-2022" ? "Token-2022" : "SPL Token (classic)"}</td></tr>
      <tr><th>Mint authority</th><td>${esc(oc.mintAuthority || "None (revoked)")}</td></tr>
      <tr><th>Freeze authority</th><td>${esc(oc.freezeAuthority || "None (revoked)")}</td></tr>
      <tr><th>Supply</th><td>${Number(oc.supply).toLocaleString(undefined, { maximumFractionDigits: 2 })}</td></tr>
      <tr><th>Extensions</th><td>${oc.extensions.length ? esc(oc.extensions.join(", ")) : "None"}</td></tr></table>` : `<p class="muted">Solana RPC was unavailable, so authority checks used CoinGecko's reading.</p>`}
    ${t.gtScore !== null ? `<p class="muted small">GeckoTerminal score: ${Math.round(t.gtScore)}/100${t.gtVerified ? " · verified info" : ""}</p>` : ""}`;
  shownMint = d.mint;
  shownSample = d.dataMode === "sample";
  const copyBtn = $("copyLink");
  if (copyBtn) copyBtn.addEventListener("click", () => { copyShareLink(); });
  res.hidden = false;
}

init();
