/* Chat: talk to a session, answer its permission prompts, start new sessions. */
const liveById = new Map();
let chatTab = localStorage.getItem('aw.tab') || 'chat';
let chatState = { id: null, seq: -1, entries: [], cwd: '' };
let chatFetching = false;

/* ---------- tiny, safe markdown (escape first, then format) ---------- */
function md(src) {
  const blocks = [];
  let s = esc(src).replace(/```(\w*)\r?\n([\s\S]*?)```/g, (_, lang, code) => { blocks.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`); return `\u0000${blocks.length - 1}\u0000`; });
  s = s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/^#{1,4} (.+)$/gm, '<span class="mh">$1</span>')
    .replace(/^(\s*)[-*] (.+)$/gm, '$1<span class="li">$2</span>')
    .replace(/\n/g, '<br>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[i]);
}

/* ---------- connection ---------- */
function connOf(id) {
  const l = liveById.get(id);
  if (l && l.state !== 'exited') return 'app';
  const s = snap.sessions.find((x) => x.id === id);
  return s ? s.conn : null;
}
function connChip(conn) {
  if (conn === 'app') return '<span class="cchip app"><i></i>Connected here</span>';
  if (conn === 'background') return '<span class="cchip term"><i></i>Running in background</span>';
  if (conn) return '<span class="cchip term"><i></i>Open in a terminal</span>';
  return '<span class="cchip off"><i></i>Not running</span>';
}

/* ---------- tabs ---------- */
function setTab(t) {
  chatTab = t;
  localStorage.setItem('aw.tab', t);
  document.querySelectorAll('#dtabs .dtab').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  $('#chat').classList.toggle('hidden', t !== 'chat');
  $('#drawer-body').classList.toggle('hidden', t !== 'details');
  if (t === 'chat') { refreshChat(true); setTimeout(() => $('#c-text').focus(), 50); } else renderDrawer(true);
}
$('#dtabs').addEventListener('click', (e) => { const b = e.target.closest('.dtab'); if (b) setTab(b.dataset.t); });
$('#d-x').onclick = () => closeDrawer();

// called by openDrawer in app.js
function chatOpened(id) {
  chatState = { id, seq: -1, entries: [], cwd: '' };
  $('#chat-log').innerHTML = '';
  $('#c-text').value = '';
  $('#c-mode').value = localStorage.getItem('aw.mode.' + id) || (liveById.get(id) || {}).mode || 'manual';
  setTab(chatTab);
}

async function refreshChat(force) {
  const id = openId;
  if (!id || chatTab !== 'chat' || chatFetching) return;
  const s = snap.sessions.find((x) => x.id === id);
  if (!force && s && s.chatSeq === chatState.seq) { renderChrome(); return; }
  chatFetching = true;
  const r = await api.chat.get(id);
  chatFetching = false;
  if (!r.ok || openId !== id) return;
  if (r.data.live) liveById.set(id, r.data.live);
  chatState = { id, seq: r.data.seq, entries: r.data.entries, cwd: r.data.cwd };
  renderLog();
}

/* ---------- rendering ---------- */
function atBottom(el) { return el.scrollHeight - el.scrollTop - el.clientHeight < 90; }

function renderLog() {
  const log = $('#chat-log');
  const stick = atBottom(log) || log.dataset.id !== chatState.id;
  log.dataset.id = chatState.id;
  const parts = chatState.entries.map((e) => {
    if (e.k === 'user') return `<div class="msg-u"><div class="bubble">${md(e.text)}</div></div>`;
    if (e.k === 'assistant') return `<div class="msg-a"><div class="av">✷</div><div class="bubble">${md(e.text)}</div></div>`;
    if (e.k === 'note') return `<div class="msg-n">${esc(e.text)}</div>`;
    const st = !e.done ? 'run' : e.err ? 'err' : 'ok';
    return `<details class="msg-t ${st}"><summary><i></i><b>${esc(e.name)}</b><span>${esc(e.label || '')}</span>${e.dur ? `<em>${(e.dur / 1000).toFixed(1)}s</em>` : ''}</summary>${e.result ? `<pre>${esc(e.result)}</pre>` : ''}</details>`;
  });
  if (!parts.length) parts.push(`<div class="chat-empty"><div class="radar small"><i></i><i></i><span></span></div><p>${connOf(chatState.id) === 'app' ? 'Starting the session…' : 'No messages yet.'}</p></div>`);
  // keep open <details> open across re-renders
  const open = new Set();
  log.querySelectorAll('details').forEach((d, i) => { if (d.open) open.add(i); });
  log.innerHTML = `<div class="hist">${parts.join('')}</div><div class="livebox" id="livebox"></div>`;
  if (open.size) [...log.querySelectorAll('details')].forEach((d, i) => { if (open.has(i)) d.open = true; });
  renderLive();
  if (stick) log.scrollTop = log.scrollHeight;
}

function renderLive() {
  const box = $('#livebox');
  if (!box) return;
  const log = $('#chat-log');
  const stick = atBottom(log);
  const l = liveById.get(openId);
  let html = '';
  if (l) {
    if (l.error) html += `<div class="cerr">⚠ ${esc(l.error)}</div>`;
    if (l.state === 'starting') html += '<div class="msg-a"><div class="av">✷</div><div class="bubble dim">Connecting…</div></div>';
    if (l.state === 'busy' && !l.pending.length) {
      html += l.partial
        ? `<div class="msg-a live"><div class="av">✷</div><div class="bubble">${md(l.partial)}<span class="caret">▍</span></div></div>`
        : `<div class="msg-a live"><div class="av">✷</div><div class="bubble"><span class="dots"><i></i><i></i><i></i></span> ${l.thinking ? 'thinking' : 'working'}</div></div>`;
    }
    for (const p of l.pending) html += permCard(p);
  }
  box.innerHTML = html;
  renderChrome();
  if (stick) log.scrollTop = log.scrollHeight;
}

function renderChrome() {
  const id = openId;
  if (!id) return;
  const s = snap.sessions.find((x) => x.id === id);
  const l = liveById.get(id);
  const conn = connOf(id);
  $('#d-conn').innerHTML = connChip(conn);
  $('#chat-head').innerHTML = `<h2>${esc(s ? s.title : 'New session')}</h2><div class="meta">${ICON.folder}<span>${esc((s && s.project) || (l && l.cwd) || chatState.cwd || '')}</span>${l && l.cost ? `<span class="pill">$${l.cost.toFixed(3)} this run</span>` : ''}</div>`;
  const busy = l && (l.state === 'busy' || l.state === 'starting');
  const elsewhere = conn && conn !== 'app';
  $('#c-stop').classList.toggle('hidden', !busy);
  $('#c-send').disabled = !!(busy || (l && l.pending.length));
  $('#c-send').textContent = elsewhere ? 'Fork & send ↵' : 'Send ↵';
  const n = $('#c-notice');
  n.classList.toggle('hidden', !elsewhere);
  if (elsewhere) n.innerHTML = `This session is ${conn === 'background' ? 'running in the background' : 'open in a terminal'}, so it can't take messages from here too. Its activity still shows live. <b>Sending forks a copy</b> with the full history; the original is left alone.`;
  $('#c-state').textContent = !l ? '' : l.pending.length ? 'Waiting for your decision' : l.state === 'busy' ? 'Working…' : l.state === 'starting' ? 'Connecting…' : l.state === 'exited' ? 'Disconnected' : 'Ready';
}

/* ---------- permission & question cards ---------- */
function permBody(p) {
  const i = p.input || {};
  if (p.tool === 'Bash' || p.tool === 'PowerShell') return `${i.description ? `<p>${esc(i.description)}</p>` : ''}<pre>${esc(i.command || '')}</pre>`;
  if (p.tool === 'Write') return `<p class="mono">${esc(i.file_path)}</p><pre>${esc(String(i.content || '').split('\n').slice(0, 18).join('\n'))}${String(i.content || '').split('\n').length > 18 ? '\n…' : ''}</pre>`;
  if (p.tool === 'Edit') {
    const lines = (t, c) => String(t || '').split('\n').slice(0, 10).map((x) => `<span class="${c}">${c === 'del' ? '−' : '+'} ${esc(x)}</span>`).join('\n');
    return `<p class="mono">${esc(i.file_path)}</p><pre class="diff">${lines(i.old_string, 'del')}\n${lines(i.new_string, 'add')}</pre>`;
  }
  if (p.tool === 'ExitPlanMode') return `<div class="plan">${md(i.plan || '')}</div>`;
  if (i.url) return `<pre>${esc(i.url)}</pre>`;
  return `<pre>${esc(JSON.stringify(i, null, 2).slice(0, 1200))}</pre>`;
}

function permCard(p) {
  const rid = esc(p.requestId);
  if (p.tool === 'AskUserQuestion' && Array.isArray(p.input.questions)) {
    return `<div class="perm ask" data-rid="${rid}"><div class="ph">Claude has ${p.input.questions.length > 1 ? 'some questions' : 'a question'}</div>
      ${p.input.questions.map((q, qi) => `<div class="q" data-qi="${qi}" data-multi="${q.multiSelect ? 1 : 0}"><b>${esc(q.question)}</b>
        <div class="opts">${(q.options || []).map((o) => `<button class="opt" data-label="${esc(o.label)}" title="${esc(o.description || '')}">${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ''}</button>`).join('')}</div></div>`).join('')}
      <div class="pact"><button class="btn primary" data-act="answer">Send answers</button><button class="btn" data-act="deny">Skip</button></div></div>`;
  }
  const plan = p.tool === 'ExitPlanMode';
  const remember = p.suggestions.length ? `<button class="btn" data-act="remember" title="Also saves: ${esc(p.suggestions.map((s) => (s.rules || []).map((r) => r.toolName + (r.ruleContent ? `(${r.ruleContent})` : '')).join(', ') || s.type).join('; '))}">Allow &amp; remember</button>` : '';
  return `<div class="perm" data-rid="${rid}"><div class="ph">${plan ? 'Claude has a plan ready' : `Claude wants to use <b>${esc(p.title)}</b>`}</div>${permBody(p)}
    <div class="pact"><button class="btn primary" data-act="allow">${plan ? 'Approve plan' : 'Allow'}</button>${plan ? '' : remember}<button class="btn" data-act="deny">${plan ? 'Keep planning' : 'Deny'}</button></div></div>`;
}

$('#chat-log').addEventListener('click', async (e) => {
  const opt = e.target.closest('.opt');
  if (opt) {
    const q = opt.closest('.q');
    if (q.dataset.multi !== '1') q.querySelectorAll('.opt').forEach((o) => o.classList.remove('on'));
    opt.classList.toggle('on');
    return;
  }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const card = b.closest('.perm');
  const l = liveById.get(openId);
  const p = l && l.pending.find((x) => x.requestId === card.dataset.rid);
  if (!p) return;
  let decision;
  if (b.dataset.act === 'answer') {
    const answers = {};
    card.querySelectorAll('.q').forEach((q) => {
      const picked = [...q.querySelectorAll('.opt.on')].map((o) => o.dataset.label);
      if (picked.length) answers[p.input.questions[q.dataset.qi].question] = picked.join(', ');
    });
    decision = { behavior: 'allow', updatedInput: { ...p.input, answers } };
  } else if (b.dataset.act === 'deny') {
    decision = { behavior: 'deny', message: p.tool === 'ExitPlanMode' ? 'The user wants to keep planning. Ask what to change.' : 'The user declined this action.' };
  } else {
    decision = { behavior: 'allow', remember: b.dataset.act === 'remember' };
  }
  card.classList.add('sent');
  await api.chat.respond(openId, p.requestId, decision);
});

/* ---------- composer ---------- */
const ta = $('#c-text');
function autosize() { ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px'; }
ta.addEventListener('input', autosize);
ta.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
});
$('#c-send').onclick = sendMessage;
$('#c-stop').onclick = () => api.chat.interrupt(openId);
$('#c-mode').onchange = (e) => {
  localStorage.setItem('aw.mode.' + openId, e.target.value);
  if (connOf(openId) === 'app') api.chat.setMode(openId, e.target.value);
};

async function sendMessage() {
  const text = ta.value;
  if (!text.trim() || $('#c-send').disabled) return;
  const id = openId, mode = $('#c-mode').value;
  const conn = connOf(id);
  const r = conn && conn !== 'app' ? await api.chat.fork({ id, text, mode }) : await api.chat.send({ id, text, mode });
  if (!r.ok) { toast(r.error); return; }
  ta.value = ''; autosize();
  liveById.set(r.data.id, r.data);
  if (r.data.id !== id) { toast('Forked into a new session'); openDrawer(r.data.id); return; }
  renderLive();
}

api.onLive((v) => {
  const prev = liveById.get(v.id);
  liveById.set(v.id, v);
  if (v.id !== openId) return;
  if (chatTab === 'chat') {
    // a finished message lands in the transcript a moment later; pull it in
    if (prev && (prev.state !== v.state || (prev.partial && !v.partial))) setTimeout(() => refreshChat(true), 400);
    renderLive();
  }
});

/* ---------- new session ---------- */
function openNew() {
  $('#ns-dir').value = localStorage.getItem('aw.newdir') || localStorage.getItem('aw.project') || '';
  $('#ns-mode').value = localStorage.getItem('aw.newmode') || 'manual';
  $('#ns-model').value = localStorage.getItem('aw.newmodel') || '';
  $('#ns-msg').textContent = '';
  $('#newsess').classList.remove('hidden');
  setTimeout(() => $('#ns-text').focus(), 50);
}
function closeNew() { $('#newsess').classList.add('hidden'); }
$('#btn-new').onclick = openNew;
$('#ns-x').onclick = closeNew;
$('#newsess').addEventListener('click', (e) => { if (e.target.id === 'newsess') closeNew(); });
$('#ns-browse').onclick = async () => { const r = await api.team.pickFolder(); if (r.ok && r.data) $('#ns-dir').value = r.data; };
$('#ns-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#ns-go').click(); });
$('#ns-go').onclick = async () => {
  const cwd = $('#ns-dir').value, mode = $('#ns-mode').value, model = $('#ns-model').value, text = $('#ns-text').value;
  const r = await api.chat.start({ cwd, mode, model, text });
  if (!r.ok) { $('#ns-msg').className = 'msg err'; $('#ns-msg').textContent = r.error; return; }
  localStorage.setItem('aw.newdir', cwd); localStorage.setItem('aw.newmode', mode); localStorage.setItem('aw.newmodel', model);
  localStorage.setItem('aw.mode.' + r.data.id, mode);
  $('#ns-text').value = '';
  closeNew();
  liveById.set(r.data.id, r.data);
  chatTab = 'chat';
  openDrawer(r.data.id);
};
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#newsess').classList.contains('hidden')) { e.stopImmediatePropagation(); closeNew(); } }, true);
