import type { AddonConfig } from "./types"
import { escapeHtml, maskToken } from "./util"

const GIB = 1024 ** 3

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#0d1117;color:#e6edf3;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 96px}
h1{font-size:26px;margin:0 0 6px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h2{font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:#8b949e;margin:34px 0 12px}
.tag{font-size:11px;letter-spacing:.08em;text-transform:uppercase;background:#1f6feb33;color:#79c0ff;border:1px solid #1f6feb66;padding:3px 8px;border-radius:999px}
.sub{color:#8b949e;margin:0 0 4px}
.muted{color:#8b949e;font-size:13px}
.card{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px;margin-bottom:10px}
.grid{display:grid;grid-template-columns:1fr 2fr 110px;gap:10px}
@media(max-width:640px){.grid{grid-template-columns:1fr}}
label{display:block;font-size:12px;color:#8b949e}
input[type=text],input[type=password],input[type=number],select{width:100%;margin-top:4px;background:#0d1117;border:1px solid #30363d;color:#e6edf3;border-radius:7px;padding:8px 10px;font:inherit}
input:focus,select:focus{outline:none;border-color:#1f6feb}
.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}
button{font:inherit;border-radius:7px;padding:8px 14px;cursor:pointer;border:1px solid #30363d;background:#21262d;color:#e6edf3}
button:hover{border-color:#8b949e}
button.primary{background:#238636;border-color:#2ea043;font-weight:600;padding:11px 20px}
button.primary:hover{background:#2ea043}
button.danger:hover{border-color:#f85149;color:#f85149}
button[disabled]{opacity:.55;cursor:progress}
.chk{display:flex;align-items:center;gap:6px;font-size:13px;color:#e6edf3}
.chk input{width:auto;margin:0}
.status{font-size:13px;margin-left:auto}
.ok{color:#3fb950}.bad{color:#f85149}.pend{color:#d29922}
.out{margin-top:16px}
.box{background:#161b22;border:1px solid #30363d;border-left:3px solid #1f6feb;border-radius:8px;padding:14px;margin-top:12px;word-break:break-all}
.box.err{border-left-color:#f85149}
.box.good{border-left-color:#3fb950}
code{background:#0d1117;border:1px solid #30363d;border-radius:5px;padding:2px 6px;font-size:13px}
a{color:#79c0ff}
.bar{height:8px;background:#0d1117;border:1px solid #30363d;border-radius:99px;overflow:hidden;margin-top:6px}
.bar>span{display:block;height:100%;background:linear-gradient(90deg,#2ea043,#d29922)}
.hint{font-size:12px;color:#6e7681;margin-top:6px}
`

export interface ConfigurePageArgs {
	base: string
	configId?: string
	cfg?: AddonConfig
	defaultLimitBytes: number
	addonName: string
}

export function configurePage(args: ConfigurePageArgs): string {
	const { cfg, configId, base, addonName } = args
	const state = {
		base,
		configId: configId ?? null,
		defaultLimitGb: Math.round((args.defaultLimitBytes / GIB) * 100) / 100,
		rotation: cfg?.rotation ?? "least-used",
		proxyStreams: cfg?.proxyStreams ?? false,
		estimateFraction: cfg?.estimateFraction ?? 1,
		resetOffsetMinutes: cfg?.resetOffsetMinutes ?? 0,
		crawl: cfg?.crawl ?? { maxFiles: 4000, maxDepth: 6, ttlSeconds: 21600 },
		tokens: (cfg?.tokens ?? []).map((t) => ({
			id: t.id,
			label: t.label,
			limitGb: Math.round((t.dailyLimitBytes / GIB) * 100) / 100,
			enabled: t.enabled,
			hasToken: Boolean(t.token),
			masked: t.token ? maskToken(t.token) : "",
			account: t.check?.account ?? "",
		})),
		shares: (cfg?.shares ?? []).map((s) => ({
			key: s.key,
			pwd: s.pwd ?? "",
			label: s.label ?? "",
			rootId: s.rootId ?? "",
		})),
	}

	const json = JSON.stringify(state).replace(/</g, "\\u003c")

	return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(addonName)} addon setup</title>
<style>${STYLE}</style>
</head><body><main>
<h1>${escapeHtml(addonName)} <span class="tag">Stremio addon</span></h1>
<p class="sub">Add one <code>ui</code> cookie per FebBox account. Each account carries its own daily
allowance, so 5 working tokens give you roughly 5&times; the traffic. Every token is tested against
FebBox before it can be saved.</p>
${configId ? `<p class="muted">Editing install <code>${escapeHtml(configId)}</code> &middot; <a href="${escapeHtml(base)}/c/${escapeHtml(configId)}/stats">usage dashboard</a></p>` : ""}

<h2>1 &middot; FebBox tokens</h2>
<div id="tokens"></div>
<div class="row">
  <button id="addToken">+ Add token</button>
  <button id="testAll">Test all</button>
  <span class="status muted" id="poolTotal"></span>
</div>
<p class="hint">Get it from a logged-in FebBox tab: DevTools &rarr; Application &rarr; Cookies &rarr; www.febbox.com &rarr; <code>ui</code>. Use a separate browser profile per account.</p>

<h2>2 &middot; Share links</h2>
<div id="shares"></div>
<div class="row"><button id="addShare">+ Add share</button></div>
<p class="hint">Paste the full link (<code>https://www.febbox.com/share/xxxxxxxx</code>) or just the key. Optional folder id limits the crawl to one subfolder of a huge share.</p>

<h2>3 &middot; Options</h2>
<div class="card">
  <div class="grid">
    <label>Rotation
      <select id="rotation">
        <option value="least-used">least-used (recommended)</option>
        <option value="round-robin">round-robin</option>
        <option value="random">random</option>
      </select>
    </label>
    <label>Accounting
      <select id="mode">
        <option value="estimate">estimate &middot; redirect to FebBox (fast)</option>
        <option value="proxy">exact &middot; proxy through worker (precise)</option>
      </select>
    </label>
    <label>Reset offset (min)
      <input id="resetOffset" type="number" step="30" value="0">
    </label>
  </div>
  <div class="grid" style="margin-top:10px">
    <label>Charge fraction
      <input id="fraction" type="number" min="0.1" max="1" step="0.05" value="1">
    </label>
    <label>Max files indexed
      <input id="maxFiles" type="number" min="100" step="100" value="4000">
    </label>
    <label>Crawl depth
      <input id="maxDepth" type="number" min="1" max="12" value="6">
    </label>
  </div>
  <p class="hint">In estimate mode a playback is charged the whole file size once per session &times; the charge fraction. Reset offset shifts the daily rollover away from UTC midnight (330 = IST).</p>
</div>

<div class="row"><button class="primary" id="save">Test &amp; save</button></div>
<div class="out" id="out"></div>
</main>
<script>window.__STATE__=${json};</script>
<script>${SCRIPT}</script>
</body></html>`
}

const SCRIPT = `
var S = window.__STATE__;
var tokensEl = document.getElementById('tokens');
var sharesEl = document.getElementById('shares');
var outEl = document.getElementById('out');

function esc(v){ return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function gb(n){ return (Math.round(n*100)/100) + ' GB'; }

function tokenCard(t, i){
  var saved = t.hasToken ? 'saved ' + esc(t.masked) + ' \u2014 leave blank to keep' : 'paste the ui cookie value';
  return '<div class="card t-row" data-id="' + esc(t.id || '') + '" data-ok="' + (t.hasToken ? '1' : '0') + '">'
    + '<div class="grid">'
    + '<label>Label<input class="f-label" value="' + esc(t.label || ('Account ' + (i+1))) + '"></label>'
    + '<label>ui cookie<input class="f-token" type="password" autocomplete="off" placeholder="' + saved + '"></label>'
    + '<label>Daily GB<input class="f-limit" type="number" min="0.5" step="0.5" value="' + (t.limitGb || S.defaultLimitGb) + '"></label>'
    + '</div>'
    + '<div class="row">'
    + '<label class="chk"><input type="checkbox" class="f-enabled"' + (t.enabled === false ? '' : ' checked') + '> enabled</label>'
    + '<button class="t-test">Test</button>'
    + '<button class="danger t-del">Remove</button>'
    + '<span class="status ' + (t.hasToken ? 'ok' : '') + '">' + (t.hasToken ? '\u2713 ' + esc(t.account || 'saved') : '') + '</span>'
    + '</div></div>';
}

function shareCard(s, i){
  return '<div class="card s-row">'
    + '<div class="grid">'
    + '<label>Label<input class="f-slabel" value="' + esc(s.label || ('Share ' + (i+1))) + '"></label>'
    + '<label>Share link or key<input class="f-skey" value="' + esc(s.key || '') + '" placeholder="https://www.febbox.com/share/..."></label>'
    + '<label>Password<input class="f-spwd" value="' + esc(s.pwd || '') + '" placeholder="optional"></label>'
    + '</div>'
    + '<div class="row">'
    + '<label style="flex:1">Start folder id (optional)<input class="f-sroot" value="' + esc(s.rootId || '') + '" placeholder="0"></label>'
    + '</div>'
    + '<div class="row"><button class="s-test">Test</button><button class="danger s-del">Remove</button>'
    + '<span class="status"></span></div></div>';
}

function renderTokens(list){
  tokensEl.innerHTML = list.map(tokenCard).join('');
  updateTotal();
}
function renderShares(list){ sharesEl.innerHTML = list.map(shareCard).join(''); }

function updateTotal(){
  var total = 0, n = 0;
  tokensEl.querySelectorAll('.t-row').forEach(function(row){
    if (row.querySelector('.f-enabled').checked){ total += Number(row.querySelector('.f-limit').value) || 0; n++; }
  });
  document.getElementById('poolTotal').textContent = n ? (n + ' enabled \u00b7 ' + gb(total) + '/day pooled') : 'no tokens yet';
}

function setStatus(row, cls, text){
  var el = row.querySelector('.status');
  el.className = 'status ' + cls;
  el.textContent = text;
}

async function post(path, body){
  var res = await fetch(path, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) });
  var data = null;
  try { data = await res.json(); } catch(e) { data = { error: 'Bad response from worker (HTTP ' + res.status + ')' }; }
  return { status: res.status, data: data };
}

async function testTokenRow(row){
  var value = row.querySelector('.f-token').value.trim();
  var id = row.dataset.id;
  if (!value && !id){ setStatus(row, 'bad', 'enter a token first'); return false; }
  setStatus(row, 'pend', 'testing\u2026');
  var payload = value ? { token: value } : { configId: S.configId, tokenId: id };
  var r = await post('/api/test-token', payload);
  if (r.data && r.data.ok){
    row.dataset.ok = '1';
    setStatus(row, 'ok', '\u2713 ' + (r.data.account || 'token is live'));
    return true;
  }
  row.dataset.ok = '0';
  setStatus(row, 'bad', '\u2717 ' + ((r.data && (r.data.message || r.data.error)) || 'failed'));
  return false;
}

async function testShareRow(row){
  var key = row.querySelector('.f-skey').value.trim();
  if (!key){ setStatus(row, 'bad', 'enter a share link'); return false; }
  setStatus(row, 'pend', 'testing\u2026');
  var r = await post('/api/test-share', { shareKey: key, pwd: row.querySelector('.f-spwd').value.trim() });
  if (r.data && r.data.ok){
    setStatus(row, 'ok', '\u2713 ' + r.data.message);
    return true;
  }
  setStatus(row, 'bad', '\u2717 ' + ((r.data && (r.data.message || r.data.error)) || 'failed'));
  return false;
}

tokensEl.addEventListener('click', function(e){
  var row = e.target.closest('.t-row');
  if (!row) return;
  if (e.target.classList.contains('t-test')){ e.preventDefault(); e.target.disabled = true; testTokenRow(row).finally(function(){ e.target.disabled = false; }); }
  if (e.target.classList.contains('t-del')){ e.preventDefault(); row.remove(); updateTotal(); }
});
tokensEl.addEventListener('input', function(e){
  if (e.target.classList.contains('f-token')){ var row = e.target.closest('.t-row'); row.dataset.ok = '0'; setStatus(row, 'pend', 'not tested yet'); }
  updateTotal();
});
tokensEl.addEventListener('change', updateTotal);

sharesEl.addEventListener('click', function(e){
  var row = e.target.closest('.s-row');
  if (!row) return;
  if (e.target.classList.contains('s-test')){ e.preventDefault(); e.target.disabled = true; testShareRow(row).finally(function(){ e.target.disabled = false; }); }
  if (e.target.classList.contains('s-del')){ e.preventDefault(); row.remove(); }
});

document.getElementById('addToken').addEventListener('click', function(e){
  e.preventDefault();
  var i = tokensEl.querySelectorAll('.t-row').length;
  tokensEl.insertAdjacentHTML('beforeend', tokenCard({ enabled:true, limitGb:S.defaultLimitGb }, i));
  updateTotal();
});
document.getElementById('addShare').addEventListener('click', function(e){
  e.preventDefault();
  var i = sharesEl.querySelectorAll('.s-row').length;
  sharesEl.insertAdjacentHTML('beforeend', shareCard({}, i));
});
document.getElementById('testAll').addEventListener('click', async function(e){
  e.preventDefault(); e.target.disabled = true;
  var rows = Array.prototype.slice.call(tokensEl.querySelectorAll('.t-row'));
  for (var i = 0; i < rows.length; i++){ await testTokenRow(rows[i]); }
  e.target.disabled = false;
});

document.getElementById('save').addEventListener('click', async function(e){
  e.preventDefault();
  var btn = e.target;
  var tokens = [], blocked = null;
  tokensEl.querySelectorAll('.t-row').forEach(function(row){
    var value = row.querySelector('.f-token').value.trim();
    var id = row.dataset.id;
    if (!value && !id) return;
    if (value && row.dataset.ok !== '1') blocked = 'Test every token before saving \u2014 one row is still untested.';
    tokens.push({
      id: id || undefined,
      token: value || undefined,
      label: row.querySelector('.f-label').value.trim(),
      limitGb: Number(row.querySelector('.f-limit').value) || S.defaultLimitGb,
      enabled: row.querySelector('.f-enabled').checked
    });
  });
  var shares = [];
  sharesEl.querySelectorAll('.s-row').forEach(function(row){
    var key = row.querySelector('.f-skey').value.trim();
    if (!key) return;
    shares.push({
      key: key,
      pwd: row.querySelector('.f-spwd').value.trim(),
      label: row.querySelector('.f-slabel').value.trim(),
      rootId: row.querySelector('.f-sroot').value.trim()
    });
  });

  if (!tokens.length){ show('err', 'Add at least one FebBox token.'); return; }
  if (!shares.length){ show('err', 'Add at least one share link.'); return; }
  if (blocked){ show('err', blocked); return; }

  btn.disabled = true;
  outEl.innerHTML = '<div class="box">Validating every token and share against FebBox\u2026</div>';
  var r = await post('/api/config', {
    id: S.configId || undefined,
    tokens: tokens,
    shares: shares,
    rotation: document.getElementById('rotation').value,
    proxyStreams: document.getElementById('mode').value === 'proxy',
    estimateFraction: Number(document.getElementById('fraction').value) || 1,
    resetOffsetMinutes: Number(document.getElementById('resetOffset').value) || 0,
    crawl: {
      maxFiles: Number(document.getElementById('maxFiles').value) || 4000,
      maxDepth: Number(document.getElementById('maxDepth').value) || 6
    }
  });
  btn.disabled = false;

  if (!r.data || !r.data.ok){
    var lines = [];
    if (r.data && r.data.error) lines.push(esc(r.data.error));
    (r.data && r.data.tokenResults || []).forEach(function(t){
      if (!t.ok) lines.push('token <b>' + esc(t.label || '') + '</b>: ' + esc(t.message || 'failed'));
    });
    (r.data && r.data.shareResults || []).forEach(function(s){
      if (!s.ok) lines.push('share <b>' + esc(s.key || '') + '</b>: ' + esc(s.message || 'failed'));
    });
    show('err', lines.join('<br>') || 'Save failed.');
    return;
  }

  S.configId = r.data.id;
  var manifest = r.data.manifestUrl;
  outEl.innerHTML = '<div class="box good"><b>Saved.</b> ' + esc(r.data.tokenCount) + ' token(s), '
    + gb(r.data.dailyPoolGb) + '/day pooled.'
    + '<div style="margin-top:10px">Manifest URL<br><code id="mf">' + esc(manifest) + '</code></div>'
    + '<div class="row">'
    + '<button id="copy">Copy manifest URL</button>'
    + '<a href="' + esc(r.data.installUrl) + '"><button>Install in Stremio</button></a>'
    + '<a href="' + esc(r.data.webInstallUrl) + '" target="_blank"><button>Stremio Web</button></a>'
    + '<a href="' + esc(r.data.statsUrl) + '" target="_blank"><button>Usage</button></a>'
    + '</div></div>';
  document.getElementById('copy').addEventListener('click', function(){
    navigator.clipboard.writeText(manifest);
    this.textContent = 'Copied';
  });
  history.replaceState(null, '', '/c/' + r.data.id + '/configure');
});

function show(kind, html){ outEl.innerHTML = '<div class="box ' + kind + '">' + html + '</div>'; }

// hydrate
renderTokens(S.tokens.length ? S.tokens : [{ enabled:true, limitGb:S.defaultLimitGb }, { enabled:true, limitGb:S.defaultLimitGb }]);
renderShares(S.shares.length ? S.shares : [{}]);
document.getElementById('rotation').value = S.rotation;
document.getElementById('mode').value = S.proxyStreams ? 'proxy' : 'estimate';
document.getElementById('fraction').value = S.estimateFraction;
document.getElementById('resetOffset').value = S.resetOffsetMinutes;
document.getElementById('maxFiles').value = S.crawl.maxFiles;
document.getElementById('maxDepth').value = S.crawl.maxDepth;
`

export function statsPage(configId: string, base: string): string {
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FebBox pool usage</title><style>${STYLE}</style></head><body><main>
<h1>Pool usage <span class="tag">today</span></h1>
<p class="sub">Install <code>${escapeHtml(configId)}</code> &middot; <a href="${escapeHtml(base)}/c/${escapeHtml(configId)}/configure">edit settings</a></p>
<div id="body" class="muted">loading\u2026</div>
<div class="row"><button id="reindex">Rebuild library index</button><button id="reset" class="danger">Reset today's counters</button></div>
<script>
var ID = ${JSON.stringify(configId)};
function gbs(n){ return (n/1073741824).toFixed(2) + ' GB'; }
async function load(){
  var res = await fetch('/c/' + ID + '/api/stats');
  var d = await res.json();
  var rows = d.tokens.map(function(t){
    return '<div class="card"><div class="row" style="margin:0"><b>' + t.label + '</b>'
      + '<span class="muted">' + (t.account || '') + '</span>'
      + '<span class="status ' + (t.remaining > 0 ? 'ok' : 'bad') + '">' + gbs(t.used) + ' / ' + gbs(t.limit)
      + (t.enabled ? '' : ' (disabled)') + (t.coolingUntil ? ' \u00b7 cooling down' : '') + '</span></div>'
      + '<div class="bar"><span style="width:' + t.percent.toFixed(1) + '%"></span></div></div>';
  }).join('');
  document.getElementById('body').innerHTML =
    '<div class="box"><b>' + gbs(d.totalUsed) + '</b> used of <b>' + gbs(d.totalLimit) + '</b> pooled \u00b7 '
    + gbs(d.totalRemaining) + ' left \u00b7 ' + d.rotation + ' \u00b7 ' + d.mode + ' \u00b7 day ' + d.day + '</div>' + rows;
}
document.getElementById('reindex').addEventListener('click', async function(){ await fetch('/c/' + ID + '/api/reindex'); this.textContent = 'Index cleared'; });
document.getElementById('reset').addEventListener('click', async function(){ await fetch('/c/' + ID + '/api/reset-usage'); load(); });
load(); setInterval(load, 15000);
</script>
</main></body></html>`
}
