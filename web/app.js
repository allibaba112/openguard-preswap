const API = (window.OPENGUARD_API_BASE || "").replace(/\/$/, "");
const $ = (id) => document.getElementById(id);
// Same rule as the Worker (src/solana.js): Solana base58, 32–44 characters.
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MINT_HINT = "That doesn't look like a Solana token address. It should be 32 to 44 letters and numbers.";
const VERDICTS = new Set(["red", "amber", "green"]);
const SEVS = new Set(["bad", "warn", "ok", "info", "unknown"]);
const usd = (n) => {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "–";
  n = Number(n);
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${n.toFixed(a >= 100 ? 0 : 4).replace(/\.?0+$/, "")}`;
  return `$${n.toPrecision(3)}`;
};
const when = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
};
const day = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return d.toLocaleDateString();
};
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

function el(tag, attrs = {}, kids = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = String(value);
    else node.setAttribute(key, String(value));
  }
  for (const kid of kids) if (kid) node.append(kid);
  return node;
}
const text = (value) => document.createTextNode(value == null ? "" : String(value));

function httpsUrl(value) {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return url.href;
  } catch { return ""; }
}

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

async function writeClipboard(value) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return true; }
  } catch { /* fall through to the manual selection path */ }
  try {
    const ta = document.createElement("textarea");
    ta.className = "clipboard-shim";
    ta.value = value;
    ta.readOnly = true;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}

async function copyShareLink() {
  if (!shownMint || !MINT_RE.test(shownMint)) return;
  const url = shareUrl(shownMint, shownSample);
  const btn = $("copyLink");
  const ok = await writeClipboard(url);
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
  $("sampleBanner").replaceChildren();
  $("tokenrow").replaceChildren();
  $("checks").replaceChildren();
  $("details").replaceChildren();
  $("headline").textContent = "";
  $("vlabel").textContent = "";
  $("vsub").textContent = "";
  $("status").hidden = true;
  $("status").replaceChildren();
  shownMint = "";
  shownSample = false;
}

function clearCheck() {
  runId += 1;
  hideResult();
  cleanUrl();
}

function showStatus(message, { err = false, action } = {}) {
  const s = $("status");
  s.className = `status${err ? " err" : ""}`;
  s.replaceChildren(text(message));
  if (action) {
    s.append(text(" "));
    const button = el("button", { class: "chip", type: "button", id: "trySample", text: action.label });
    button.addEventListener("click", action.onClick);
    s.append(button);
  }
  s.hidden = false;
}

function renderChips(list) {
  const box = $("chips");
  box.replaceChildren();
  for (const s of list) {
    if (!s || !MINT_RE.test(s.mint || "")) continue;
    const label = String(s.label || s.mint).split(":")[0].trim();
    const button = el("button", { class: "chip", type: "button", text: label || s.mint });
    button.dataset.mint = s.mint;
    box.append(button);
  }
}

async function init() {
  $("chips").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b || !b.dataset.mint) return;
    $("mint").value = b.dataset.mint;
    run();
  });
  $("form").addEventListener("submit", (e) => { e.preventDefault(); run(); });
  $("mint").addEventListener("input", () => {
    const v = $("mint").value.trim();
    if (!v) { clearCheck(); return; }
    if (v !== shownMint) {
      runId += 1;
      hideResult();
    }
  });
  try {
    const [st, sm] = await Promise.all([
      fetch(`${API}/api/status`).then((r) => r.json()),
      fetch(`${API}/api/samples`).then((r) => r.json()),
    ]);
    samples = Array.isArray(sm) ? sm : [];
    forcedSample = st?.mode === "sample";
    setPill(st?.mode);
    renderChips(samples);
    if (forcedSample) { $("useSample").checked = true; $("useSample").disabled = true; }
  } catch {
    $("mode").classList.add("is-absent");
  }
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
  m.textContent = MODE_TEXT[mode] || "Live data";
  m.className = `mode ${mode === "sample" ? "sample" : "live"}`;
}

async function run() {
  const mint = $("mint").value.trim();
  if (!mint) { clearCheck(); return; }
  if (!MINT_RE.test(mint)) {
    runId += 1;
    hideResult();
    showStatus(MINT_HINT, { err: true });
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
    const q = new URLSearchParams({ mint });
    if (sample) q.set("sample", "1");
    const r = await fetch(`${API}/api/check?${q}`);
    const data = await r.json();
    if (id !== runId) return;
    if (!r.ok) {
      const message = typeof data.error === "string" && data.error ? data.error : "Something went wrong.";
      const canSample = !sample && samples.some((s) => s.mint === mint);
      showStatus(message, {
        err: true,
        action: canSample ? { label: "Show the recorded sample instead", onClick: () => { $("useSample").checked = true; run(); } } : null,
      });
      return;
    }
    $("status").hidden = true;
    render(data);
  } catch {
    if (id !== runId) return;
    showStatus("Couldn't reach the checker. Check your connection and try again.", { err: true });
  } finally {
    if (id === runId) $("go").disabled = false;
  }
}

function stat(value, label) {
  return el("div", { class: "stat" }, [
    el("b", { text: value }),
    el("span", { text: label }),
  ]);
}

function heading(title) {
  return el("h4", { text: title });
}

function dataTable(headers, rows) {
  const wrap = el("div", { class: "table-scroll" });
  const table = document.createElement("table");
  const head = document.createElement("tr");
  for (const header of headers) head.append(el("th", { text: header }));
  const body = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    row.forEach((cell, i) => {
      const td = document.createElement("td");
      td.textContent = cell == null || cell === "" ? "–" : String(cell);
      tr.append(td);
    });
    body.append(tr);
  }
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

function kvTable(pairs) {
  const wrap = el("div", { class: "table-scroll" });
  const table = document.createElement("table");
  for (const [key, value] of pairs) {
    const tr = document.createElement("tr");
    tr.append(el("th", { text: key }), el("td", { text: value == null || value === "" ? "–" : String(value) }));
    table.append(tr);
  }
  wrap.append(table);
  return wrap;
}

function render(d) {
  const res = $("result");
  const verdict = VERDICTS.has(d.verdict) ? d.verdict : "amber";
  res.className = `result v-${verdict}`;
  const sb = $("sampleBanner");
  if (d.dataMode === "sample") {
    const recorded = when(d.sampleRecordedAt);
    sb.replaceChildren(
      el("b", { text: "SAMPLE DATA" }),
      text(` · Not live. These are real responses recorded${recorded ? ` on ${recorded}` : ""}. Prices and trades have changed since. Untick "Use recorded sample data" for a live check.`),
    );
    sb.hidden = false;
    setPill("sample");
  } else {
    sb.hidden = true;
    setPill(d.dataMode);
  }

  const labels = { red: "Red · high risk", amber: "Amber · be careful", green: "Green · no red flags" };
  $("vlabel").textContent = labels[verdict];
  $("headline").textContent = typeof d.headline === "string" ? d.headline : "";
  const n = d.counts || { bad: 0, warn: 0 };
  const bad = Number(n.bad) || 0;
  const warn = Number(n.warn) || 0;
  const checked = when(d.checkedAt);
  $("vsub").textContent = `${bad} serious ${bad === 1 ? "issue" : "issues"}, ${warn} ${warn === 1 ? "warning" : "warnings"}${checked ? ` · ${d.dataMode === "sample" ? "recorded" : "checked"} ${checked}` : ""}`;

  const t = d.token || {};
  const row = $("tokenrow");
  row.replaceChildren();
  const image = httpsUrl(t.image);
  if (image) {
    const img = document.createElement("img");
    img.src = image;
    img.alt = "";
    img.width = 36;
    img.height = 36;
    row.append(img);
  }
  const name = el("div", { class: "name" });
  name.append(text(t.name || "Unknown token"));
  if (t.symbol && String(t.symbol).toLowerCase() !== String(t.name || "").toLowerCase()) {
    name.append(text(" "), el("span", { class: "muted", text: t.symbol }));
  }
  const addr = el("div", { class: "addr" });
  addr.append(text(d.mint || ""));
  const copy = el("button", { class: "copylink", type: "button", id: "copyLink", text: "Copy link" });
  copy.addEventListener("click", () => { copyShareLink(); });
  addr.append(text(" "), copy);
  row.append(el("div", { class: "tokenrow-meta" }, [name, addr]));
  row.append(
    stat(usd(t.priceUsd), "Price"),
    stat(usd(t.liquidityUsd), "Liquidity"),
    stat(usd(t.volume24hUsd), "24h volume"),
  );
  if (t.holderCount) row.append(stat(Number(t.holderCount).toLocaleString(), "Holders"));

  const icon = { bad: "!", warn: "!", ok: "✓", info: "i", unknown: "?" };
  const checks = $("checks");
  checks.replaceChildren();
  for (const c of Array.isArray(d.checks) ? d.checks : []) {
    const sev = SEVS.has(c.sev) ? c.sev : "unknown";
    const li = el("li", { class: `sev-${sev}` }, [
      el("span", { class: "ic", text: icon[sev] }),
      el("div", {}, [
        el("div", { class: "t" }, [
          text(c.title || ""),
          el("span", { class: "src", text: c.source === "solana" ? "Solana" : "CoinGecko" }),
        ]),
        el("div", { class: "d", text: c.text || "" }),
      ]),
    ]);
    checks.append(li);
  }

  const details = $("details");
  details.replaceChildren();
  const pools = Array.isArray(d.pools) ? d.pools : [];
  if (pools.length) {
    details.append(
      heading("Top pools (CoinGecko)"),
      dataTable(
        ["Pool", "DEX", "Liquidity", "24h volume", "Created"],
        pools.map((p) => [p.name || "", p.dex || "", usd(p.liquidityUsd), usd(p.volume24hUsd), p.createdAt ? day(p.createdAt) : "–"]),
      ),
    );
  }
  if (Array.isArray(t.topHolders) && t.topHolders.length) {
    details.append(
      heading("Top holders"),
      dataTable(
        ["#", "Wallet", "Share"],
        t.topHolders.map((h) => {
          const share = Number(h.percentage);
          return [h.rank ?? "", h.label || h.address || "", Number.isFinite(share) ? `${share.toFixed(2)}%` : "–"];
        }),
      ),
    );
  } else if (t.holderDistribution) {
    const dist = t.holderDistribution;
    const cell = (key) => {
      const n = Number(dist[key]);
      return Number.isFinite(n) ? `${n.toFixed(1)}%` : "–";
    };
    details.append(
      heading("Holder spread"),
      dataTable(["Top 10", "11–20", "21–40", "Everyone else"], [[cell("top_10"), cell("11_20"), cell("21_40"), cell("rest")]]),
    );
  }
  const oc = d.onchain;
  if (oc) {
    const supply = Number(oc.supply);
    const extensions = Array.isArray(oc.extensions) && oc.extensions.length ? oc.extensions.join(", ") : "None";
    details.append(
      heading("Mint account (Solana)"),
      kvTable([
        ["Token program", oc.program === "token-2022" ? "Token-2022" : "SPL Token (classic)"],
        ["Mint authority", oc.mintAuthority || "None (revoked)"],
        ["Freeze authority", oc.freezeAuthority || "None (revoked)"],
        ["Supply", Number.isFinite(supply) ? supply.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "–"],
        ["Extensions", extensions],
      ]),
    );
  } else {
    details.append(el("p", { class: "muted", text: "Solana RPC was unavailable, so authority checks used CoinGecko's reading." }));
  }
  if (typeof t.gtScore === "number" && Number.isFinite(t.gtScore)) {
    details.append(el("p", { class: "muted small", text: `GeckoTerminal score: ${Math.round(t.gtScore)}/100${t.gtVerified ? " · verified info" : ""}` }));
  }

  shownMint = MINT_RE.test(d.mint || "") ? d.mint : "";
  shownSample = d.dataMode === "sample";
  res.hidden = false;
}

init();
