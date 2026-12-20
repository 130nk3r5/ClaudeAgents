/* Agent Watch renderer: keyed DOM updates so animations don't restart on every tick. */
const api = window.agentWatch;
const $ = (s, el = document) => el.querySelector(s);
const grid = $('#grid');
const cards = new Map();
let snap = { sessions: [], now: Date.now() };
let filter = 'all';
let query = '';
let openId = null;
let lastStats = {};

const STATUS_LABEL = { running: 'Working', thinking: 'Thinking', idle: 'Idle', stalled: 'Stalled', done: 'Done', stopped: 'Stopped', dormant: 'Dormant' };
const ACTIVE = new Set(['running', 'thinking', 'stalled']);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(n || 0));
function fmtAgo(ms) {
  if (!ms || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d`;
}
const fmtTime = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
const shortPath = (p) => { const parts = String(p || '').split(/[\\/]/).filter(Boolean); return parts.slice(-2).join('/') || p; };
const shortModel = (m) => String(m || '').replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-\d{8}$/, '');
const CTX_MAX = 1_000_000;

const ICON = {
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  branch: '<svg viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-6 3-12 7"/></svg>',
  chip: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  term: '<svg viewBox="0 0 24 24"><path d="M4 17l6-5-6-5M12 19h8"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
};

/* ---------------- filtering ---------------- */
function matches(s) {
  if (filter === 'active' && !ACTIVE.has(s.status)) return false;
  if (filter === 'idle' && s.status !== 'idle') return false;
  if (filter === 'dormant' && s.status !== 'dormant') return false;
  if (filter === 'all' && s.status === 'dormant') return false;
  if (query) {
    const hay = [s.title, s.project, s.branch, s.model, s.lastPrompt, ...s.subagents.map((a) => a.title)].join(' ').toLowerCase();
    if (!hay.includes(query)) return false;
  }
  return true;
}

/* ---------------- cards ---------------- */
function createCard(id) {
  const el = document.createElement('article');
  el.className = 'card';
  el.dataset.id = id;
  el.innerHTML = `
    <div class="beam"></div>
    <div class="card-head">
      <div class="ring"><svg viewBox="0 0 54 54"><circle class="track" cx="27" cy="27" r="23" fill="none" stroke-width="4"/>
        <circle class="bar" cx="27" cy="27" r="23" fill="none" stroke-width="4" stroke-dasharray="144.5" stroke-dashoffset="144.5"/></svg>
        <div class="pct"></div><div class="core"></div></div>
      <div class="head-main">
        <div class="title-row"><div class="title"></div><span class="badge"></span><button class="del" title="Delete session">${ICON.trash}</button></div>
        <div class="meta"></div>
      </div>
    </div>
    <div class="now"><span class="tool"></span><span class="what"></span><span class="el"></span></div>
    <div class="pipe"></div>
    <div class="card-foot">
      <div class="nums">
        <div class="num"><b data-n="tools"></b><small>tools</small></div>
        <div class="num"><b data-n="out"></b><small>out tok</small></div>
        <div class="num"><b data-n="ctx"></b><small>context</small></div>
      </div>
      <canvas class="spark"></canvas>
    </div>
    <div class="ctxbar"><i></i></div>
    <div class="subs"></div>`;
  el.addEventListener('click', () => openDrawer(id));
  $('.del', el).addEventListener('click', (e) => { e.stopPropagation(); deleteSessions([id], true); });
  return el;
}

function updateCard(el, s) {
  const prev = el._s;
  el._s = s;
  el.dataset.status = s.status;
  $('.title', el).textContent = s.title;
  $('.title', el).title = s.title;
  $('.badge', el).textContent = STATUS_LABEL[s.status] || s.status;

  const team = isTeamSession(s);
  el.classList.toggle('team', team);
  const pipeKey = team ? JSON.stringify([s.status, s.subagents.map((a) => a.agentType + a.status), teamRoles.map((r) => r.name + r.color)]) : '';
  if (!prev || prev._pipeKey !== pipeKey) $('.pipe', el).innerHTML = team ? renderPipe(s) : '';
  s._pipeKey = pipeKey;

  const conn = (typeof liveById !== 'undefined' && liveById.get(s.id) && liveById.get(s.id).state !== 'exited') ? 'app' : s.conn;
  const metaKey = s.project + s.branch + s.model + team + conn;
  if (!prev || prev._metaKey !== metaKey) {
    $('.meta', el).innerHTML =
      (conn === 'app' ? '<span class="pill connpill app">● LIVE HERE</span>' : conn ? '<span class="pill connpill">⌨ TERMINAL</span>' : '') +
      (team ? '<span class="pill teampill">TEAM</span>' : '') +
      `<span class="path" title="${esc(s.project)}">${ICON.folder}${esc(shortPath(s.project))}</span>` +
      (s.branch && s.branch !== 'HEAD' ? `<span class="pill">${ICON.branch}${esc(s.branch)}</span>` : '') +
      (s.model ? `<span class="pill">${ICON.chip}${esc(shortModel(s.model))}</span>` : '');
  }
  s._metaKey = metaKey;

  // progress ring: todo completion if known, otherwise indeterminate spinner while busy
  const ring = $('.ring', el);
  const bar = $('.bar', ring);
  const C = 144.5;
  const busy = s.status === 'running' || s.status === 'thinking';
  if (s.progress) {
    const f = s.progress.done / s.progress.total;
    ring.classList.remove('indet');
    bar.style.strokeDashoffset = C * (1 - f);
    $('.pct', ring).textContent = `${s.progress.done}/${s.progress.total}`;
    $('.core', ring).style.display = 'none';
  } else {
    ring.classList.toggle('indet', busy);
    bar.style.strokeDashoffset = busy ? C * 0.72 : s.status === 'done' ? 0 : C;
    $('.pct', ring).textContent = '';
    $('.core', ring).style.display = '';
  }

  $('[data-n=tools]', el).textContent = fmtN(s.toolCalls);
  $('[data-n=out]', el).textContent = fmtN(s.tokens.out);
  $('[data-n=ctx]', el).textContent = fmtN(s.context);
  $('.ctxbar i', el).style.width = Math.min(100, (s.context / CTX_MAX) * 100).toFixed(1) + '%';
  $('.ctxbar', el).title = `Context window: ${s.context.toLocaleString()} tokens`;

  const subsKey = s.subagents.map((a) => a.id + a.status).join('|');
  if (!prev || prev._subsKey !== subsKey) {
    const shown = s.subagents.slice(0, 6);
    $('.subs', el).innerHTML = shown.map((a) =>
      `<span class="sub" data-status="${a.status}" title="${esc(a.agentType || '')}: ${esc(a.title)}"><i></i><span>${esc(a.agentType || 'agent')} · ${esc(a.title)}</span></span>`).join('') +
      (s.subagents.length > 6 ? `<span class="sub"><span>+${s.subagents.length - 6} more</span></span>` : '');
    $('.subs', el).style.display = s.subagents.length ? '' : 'none';
  }
  s._subsKey = subsKey;

  const sparkKey = s.toolTimes.length + ':' + (s.toolTimes[s.toolTimes.length - 1] || 0) + ':' + Math.floor(Date.now() / 60000);
  if (!prev || prev._sparkKey !== sparkKey || prev.status !== s.status) drawSpark($('.spark', el), s.toolTimes, getComputedStyle(el).getPropertyValue('--c').trim());
  s._sparkKey = sparkKey;

  updateNow(el, s);
}

function updateNow(el, s) {
  const now = Date.now();
  const tool = $('.tool', el), what = $('.what', el), elp = $('.el', el);
  what.classList.remove('muted');
  const runningSub = s.subagents.find((a) => a.status === 'running' || a.status === 'thinking');
  if (s.current) {
    tool.textContent = s.current.name;
    what.textContent = s.current.label || '…';
    elp.textContent = fmtAgo(now - s.current.ts);
  } else if (runningSub && runningSub.current) {
    tool.textContent = `↳ ${runningSub.current.name}`;
    what.textContent = runningSub.current.label || runningSub.title;
    elp.textContent = fmtAgo(now - runningSub.current.ts);
  } else if (s.status === 'thinking') {
    tool.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
    what.textContent = s.activeTodo || (s.lastKind === 'tool_result' ? 'reading tool output' : 'thinking');
    elp.textContent = fmtAgo(now - s.updatedAt);
  } else {
    tool.textContent = s.status === 'stalled' ? '⚠' : '◆';
    what.classList.add('muted');
    what.textContent = s.status === 'stalled'
      ? 'No activity — possibly waiting on a permission prompt'
      : s.lastPrompt ? `Last ask: ${s.lastPrompt}` : 'Awaiting input';
    elp.textContent = fmtAgo(now - s.updatedAt) + ' ago';
  }
}

function drawSpark(cv, times, color) {
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth || 120, h = cv.clientHeight || 32;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  const B = 30, now = Date.now(), buckets = new Array(B).fill(0);
  for (const t of times) { const i = B - 1 - Math.floor((now - t) / 60000); if (i >= 0 && i < B) buckets[i]++; }
  const max = Math.max(3, ...buckets);
  const bw = w / B;
  for (let i = 0; i < B; i++) {
    const v = buckets[i];
    const bh = v ? Math.max(2, (v / max) * (h - 2)) : 1;
    g.fillStyle = v ? color : 'rgba(255,255,255,.08)';
    g.globalAlpha = v ? 0.35 + 0.65 * (i / B) : 1;
    g.fillRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh);
  }
}

/* ---------------- fleet pulse (HUD) ---------------- */
function drawPulse(all) {
  const cv = $('#pulse');
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  const B = 60, now = Date.now(), span = 30 * 60e3, b = new Array(B).fill(0);
  for (const t of all) { const i = B - 1 - Math.floor(((now - t) / span) * B); if (i >= 0 && i < B) b[i]++; }
  const sm = b.map((_, i) => (b[i - 1] || 0) * 0.25 + b[i] * 0.5 + (b[i + 1] || 0) * 0.25);
  const max = Math.max(2, ...sm);
  const pts = sm.map((v, i) => [(i / (B - 1)) * w, h - 3 - (v / max) * (h - 8)]);
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#4fe3d1'); grad.addColorStop(0.5, '#a78bfa'); grad.addColorStop(1, '#ff8a4c');
  g.beginPath();
  pts.forEach(([x, y], i) => {
    if (!i) return g.moveTo(x, y);
    const [px, py] = pts[i - 1];
    g.bezierCurveTo((px + x) / 2, py, (px + x) / 2, y, x, y);
  });
  g.strokeStyle = grad; g.lineWidth = 2; g.shadowColor = '#ff8a4c'; g.shadowBlur = 8; g.stroke();
  g.shadowBlur = 0;
  g.lineTo(w, h); g.lineTo(0, h); g.closePath();
  const fill = g.createLinearGradient(0, 0, 0, h);
  fill.addColorStop(0, 'rgba(167,139,250,.28)'); fill.addColorStop(1, 'rgba(167,139,250,0)');
  g.fillStyle = fill; g.fill();
  const [lx, ly] = pts[pts.length - 1];
  g.beginPath(); g.arc(lx - 2, ly, 3, 0, Math.PI * 2); g.fillStyle = '#ff8a4c'; g.fill();
}

/* ---------------- HUD stats ---------------- */
function setStat(id, value) {
  const el = $('#' + id);
  const txt = typeof value === 'number' ? fmtN(value) : value;
  if (el.textContent !== txt) {
    el.textContent = txt;
    if (lastStats[id] !== undefined) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
    lastStats[id] = txt;
  }
}

function renderHud() {
  const ss = snap.sessions;
  const subs = ss.flatMap((s) => s.subagents);
  const now = Date.now();
  const allTimes = [...ss, ...subs].flatMap((s) => s.toolTimes);
  setStat('st-active', ss.filter((s) => s.status === 'running' || s.status === 'thinking').length);
  setStat('st-idle', ss.filter((s) => s.status === 'idle').length);
  setStat('st-subs', subs.filter((a) => a.status === 'running' || a.status === 'thinking').length + '/' + subs.length);
  setStat('st-tools', allTimes.filter((t) => now - t < 5 * 60e3).length);
  setStat('st-tokens', [...ss, ...subs].reduce((n, s) => n + s.tokens.out, 0));
  drawPulse(allTimes);
  document.body.classList.toggle('busy', ss.some((s) => s.status === 'running' || s.status === 'thinking'));

  const counts = { all: ss.filter((s) => s.status !== 'dormant').length, active: ss.filter((s) => ACTIVE.has(s.status)).length, idle: ss.filter((s) => s.status === 'idle').length, dormant: ss.filter((s) => s.status === 'dormant').length };
  for (const b of document.querySelectorAll('#filters .chip')) {
    const label = b.dataset.label || (b.dataset.label = b.textContent);
    b.innerHTML = `${label}<span class="n">${counts[b.dataset.f]}</span>`;
  }
}

/* ---------------- render ---------------- */
function render() {
  renderHud();
  if (view === 'team') return;
  if (pendingOpen && findById(pendingOpen)) { const id = pendingOpen; pendingOpen = null; setTimeout(() => openDrawer(id), 50); }
  const visible = snap.sessions.filter(matches);
  const ids = new Set(visible.map((s) => s.id));
  for (const [id, el] of cards) if (!ids.has(id)) { el.remove(); cards.delete(id); }
  visible.forEach((s, i) => {
    let el = cards.get(s.id);
    if (!el) { el = createCard(s.id); el.style.animationDelay = Math.min(i, 8) * 40 + 'ms'; cards.set(s.id, el); }
    updateCard(el, s);
    if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] || null);
  });
  $('#empty').classList.toggle('hidden', visible.length > 0);
  $('#root-path').textContent = snap.root ? `Watching ${snap.root}` : '';
  if (openId) { if (chatTab === 'details') renderDrawer(); else refreshChat(); }
}

/* ---------------- drawer ---------------- */
function findById(id) {
  for (const s of snap.sessions) { if (s.id === id) return s; for (const a of s.subagents) if (a.id === id) return a; }
  return null;
}

function openDrawer(id) {
  openId = id;
  $('#drawer').classList.add('on');
  $('#scrim').classList.add('on');
  $('#drawer-body').scrollTop = 0;
  chatOpened(id);
}
function closeDrawer() { openId = null; $('#drawer').classList.remove('on'); $('#scrim').classList.remove('on'); }

function renderDrawer(force) {
  const s = findById(openId);
  const body = $('#drawer-body');
  if (!s) { if (!liveById.has(openId)) closeDrawer(); return; }
  if (chatTab !== 'details') return;
  const sel = getSelection();
  if (!force && sel && !sel.isCollapsed && body.contains(sel.anchorNode)) return; // don't clobber a selection
  const key = JSON.stringify([teamRoles.length, s.status, s.updatedAt, s.toolCalls, s.feed.length, s.todos, (s.subagents || []).map((a) => a.status + a.toolCalls), s.current && s.current.ts]);
  if (!force && body._key === key) return;
  body._key = key;
  const scroll = body.scrollTop;
  body.dataset.status = s.status;

  const tools = Object.entries(s.toolCounts).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const tmax = Math.max(1, ...tools.map((t) => t[1]));
  const feed = [...s.feed].reverse();
  const isSession = s.kind === 'session';
  const team = isSession && isTeamSession(s);
  const runDir = team ? runFolderOf(s) : null;

  body.innerHTML = `
    <div class="d-top">
      <h1>${esc(s.title)}</h1>
      <span class="badge" style="margin-top:6px">${STATUS_LABEL[s.status]}</span>
    </div>
    <div class="meta d-meta">
      <span title="${esc(s.project)}">${ICON.folder}${esc(s.project)}</span>
      ${s.branch && s.branch !== 'HEAD' ? `<span class="pill">${ICON.branch}${esc(s.branch)}</span>` : ''}
      ${s.model ? `<span class="pill">${ICON.chip}${esc(shortModel(s.model))}</span>` : ''}
      ${s.agentType ? `<span class="pill">${esc(s.agentType)}</span>` : ''}
      ${s.permissionMode ? `<span class="pill">mode: ${esc(s.permissionMode)}</span>` : ''}
      ${s.version ? `<span class="pill">v${esc(s.version)}</span>` : ''}
    </div>
    <div class="actions">
      ${isSession && s.sessionId ? `<button class="btn primary" data-copy="claude --resume ${esc(s.sessionId)}">${ICON.term}Copy resume command</button>` : ''}
      ${s.project ? `<button class="btn" data-open="${esc(s.project)}">${ICON.folder}Open folder</button>` : ''}
      ${runDir ? `<button class="btn" data-open="${esc(runDir)}">${ICON.folder}Open run folder</button>` : ''}
      ${s.sessionId ? `<button class="btn" data-copy="${esc(s.sessionId)}">${ICON.copy}Copy session ID</button>` : ''}
      ${isSession && s.sessionId ? `<button class="btn danger" data-del="${esc(s.sessionId)}">${ICON.trash}Delete session</button>` : ''}
    </div>

    <div class="kv">
      <div><b>${fmtN(s.toolCalls)}</b><small>tool calls</small></div>
      <div><b>${fmtN(s.tokens.out)}</b><small>output tok</small></div>
      <div><b>${fmtN(s.context)}</b><small>context</small></div>
      <div><b>${s.startedAt ? fmtAgo(s.updatedAt - s.startedAt) : '—'}</b><small>active span</small></div>
      <div><b>${fmtN(s.tokens.cacheRead)}</b><small>cache read</small></div>
      <div><b>${fmtN(s.tokens.cacheWrite)}</b><small>cache write</small></div>
      <div><b>${s.turns}</b><small>prompts</small></div>
      <div><b style="color:${s.errors ? 'var(--red)' : 'inherit'}">${s.errors}</b><small>tool errors</small></div>
    </div>

    ${team ? `<div class="sec"><h3>Team pipeline</h3><div class="pipe">${renderPipe(s)}</div></div>` : ''}

    ${s.current ? `<div class="sec"><h3>Running now</h3><div class="now" style="margin:0"><span class="tool">${esc(s.current.name)}</span><span class="what">${esc(s.current.label)}</span><span class="el" data-since="${s.current.ts}">${fmtAgo(Date.now() - s.current.ts)}</span></div></div>` : ''}

    ${s.todos.length ? `<div class="sec"><h3>Plan · ${s.progress.done}/${s.progress.total}</h3><ul class="todos">
      ${s.todos.map((t) => `<li class="${esc(t.status)}"><span class="ck"></span><span>${esc(t.status === 'in_progress' && t.active ? t.active : t.text)}</span></li>`).join('')}
    </ul></div>` : ''}

    ${s.subagents && s.subagents.length ? `<div class="sec"><h3>Subagents · ${s.subagents.length}</h3>
      ${s.subagents.map((a) => `<div class="subrow"><span class="sub" data-status="${a.status}"><i></i><span><b>${esc(a.agentType || 'agent')}</b> · ${esc(a.title)}</span></span>
        <span class="st">${a.current ? esc(a.current.name) + ' · ' : ''}${a.toolCalls} tools · ${STATUS_LABEL[a.status]}</span></div>`).join('')}
    </div>` : ''}

    ${s.lastPrompt || s.firstPrompt ? `<div class="sec"><h3>${isSession ? 'Latest prompt' : 'Task'}</h3><div class="quote">${esc(isSession ? s.lastPrompt : s.firstPrompt)}</div></div>` : ''}
    ${s.lastText ? `<div class="sec"><h3>Latest from Claude</h3><div class="quote">${esc(s.lastText)}</div></div>` : ''}

    ${tools.length ? `<div class="sec"><h3>Tool mix</h3><div class="bars">
      ${tools.map(([n, c]) => `<div class="barrow"><span>${esc(n)}</span><div class="track"><div class="fill" style="width:${(c / tmax) * 100}%"></div></div><span class="n">${c}</span></div>`).join('')}
    </div></div>` : ''}

    <div class="sec"><h3>Live feed</h3><div class="feed">
      ${feed.length ? feed.map((e) => `<div class="ev ${e.kind}${e.done ? ' done' : ''}${e.err ? ' err' : ''}">
        <div class="h"><b>${esc(e.label)}</b>${e.dur ? `<span class="dur">${(e.dur / 1000).toFixed(1)}s</span>` : ''}${e.kind === 'tool' && !e.done ? '<span class="dur" style="color:var(--orange)">running</span>' : ''}<time>${fmtTime(e.ts)}</time></div>
        ${e.detail ? `<div class="d">${esc(e.detail)}</div>` : ''}</div>`).join('') : '<div class="dim">No events yet.</div>'}
    </div></div>`;
  body.scrollTop = scroll;
}

$('#drawer-body').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.copy) { await api.copy(b.dataset.copy); toast('Copied to clipboard'); }
  if (b.dataset.del) { deleteSessions([b.dataset.del], true); return; }
  if (b.dataset.open) { const r = await api.openFolder(b.dataset.open); if (r) toast('Folder not found'); }
});

const fmtBytes = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : (n || 0) + ' B');

// Moves sessions to the Recycle Bin. confirm=true asks first (single deletes from a card or the drawer).
async function deleteSessions(ids, confirm) {
  const r = await api.chat.remove(ids, { confirm });
  if (!r.ok) { toast(r.error); return null; }
  const { deleted, skipped, cancelled, bytes } = r.data;
  if (cancelled) return r.data;
  if (deleted.includes(openId)) closeDrawer();
  if (deleted.length) toast(`Moved ${deleted.length} session${deleted.length > 1 ? 's' : ''} to the Recycle Bin (${fmtBytes(bytes)})`);
  else if (skipped.length) toast(`Not deleted: ${skipped[0].reason}`);
  return r.data;
}

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 1600);
}

/* ---------------- wiring ---------------- */
api.onSnapshot((data) => { snap = data; render(); });
api.onWindowState(({ maximized }) => document.body.classList.toggle('max', maximized));
$('#btn-min').onclick = () => api.minimize();
$('#btn-max').onclick = () => api.maximize();
$('#btn-close').onclick = () => api.close();
$('#scrim').onclick = closeDrawer;
$('#filters').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  filter = b.dataset.f;
  document.querySelectorAll('#filters .chip').forEach((c) => c.classList.toggle('on', c === b));
  render();
});
$('#q').addEventListener('input', (e) => { query = e.target.value.trim().toLowerCase(); render(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (openId) closeDrawer(); else if (document.activeElement === $('#q')) { $('#q').value = ''; query = ''; $('#q').blur(); render(); } }
  if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { e.preventDefault(); $('#q').focus(); }
});

// 1s local tick: clock + elapsed timers without waiting for the next snapshot
setInterval(() => {
  $('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false });
  for (const el of cards.values()) if (el._s) updateNow(el, el._s);
  const since = document.querySelector('#drawer-body [data-since]');
  if (since) since.textContent = fmtAgo(Date.now() - Number(since.dataset.since));
}, 1000);
window.addEventListener('resize', () => { for (const el of cards.values()) if (el._s) { el._s._sparkKey = null; updateCard(el, el._s); } });
