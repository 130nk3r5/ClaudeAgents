/* Team view: role editor, launch panel, and the pipeline strip used on team-run cards. */
let teamRoles = [];
let editing = null;       // { original, draft }
let pendingOpen = null;   // session id of a run we just launched
let view = 'monitor';

const ROLE_COLOR = { red: '#fb5c6e', blue: '#60a5fa', green: '#4ade80', yellow: '#facc15', purple: '#a78bfa', orange: '#ff8a4c', pink: '#f472b6', cyan: '#4fe3d1' };
const ROLE_GLYPH = { orchestrator: '✷', architect: '◇', developer: '⌘', tester: '✓', reviewer: '◎' };
const roleColor = (r) => ROLE_COLOR[r && r.color] || '#8a93ad';
const titleCase = (n) => n.replace(/(^|-)(\w)/g, (_, d, c) => (d ? ' ' : '') + c.toUpperCase());

/* ---------- pipeline strip ---------- */
function stageState(subs) {
  if (!subs.length) return 'wait';
  if (subs.some((a) => a.status === 'running' || a.status === 'thinking')) return 'active';
  if (subs.some((a) => a.status === 'stalled')) return 'stalled';
  if (subs.every((a) => a.status === 'stopped')) return 'wait';
  return 'done';
}

// session = null renders the static team diagram
function renderPipe(session) {
  const roles = teamRoles.length ? teamRoles : [{ name: 'orchestrator' }, { name: 'architect' }, { name: 'developer' }, { name: 'tester' }, { name: 'reviewer' }];
  const lead = roles.find((r) => r.name === 'orchestrator') || { name: 'orchestrator', color: 'orange' };
  const stages = roles.filter((r) => r.name !== 'orchestrator');
  const node = (r, state, count) => `
    <div class="pn" data-state="${state}" style="--rc:${roleColor(r)}" title="${esc(r.description || r.name)}">
      <i>${ROLE_GLYPH[r.name] || '•'}</i><span>${esc(titleCase(r.name))}</span>${count > 1 ? `<small>×${count}</small>` : ''}
    </div>`;
  let leadState = 'idle';
  if (session) leadState = session.status === 'running' || session.status === 'thinking' ? 'active' : session.status === 'stalled' ? 'stalled' : 'done';
  let html = node(lead, session ? leadState : 'idle', 0) + '<b class="pc lead"></b>';
  let reached = true;
  stages.forEach((r, i) => {
    const all = session ? session.subagents.filter((a) => a.agentType === r.name) : [];
    const subs = all.some((a) => a.status !== 'stopped') ? all.filter((a) => a.status !== 'stopped') : all;
    const st = session ? stageState(subs) : 'idle';
    if (i) html += `<b class="pc" data-on="${session && st !== 'wait' && reached ? 1 : 0}"></b>`;
    html += node(r, st, subs.length);
    reached = reached && st !== 'wait';
  });
  return html;
}

function isTeamSession(s) {
  return s.agentSetting === 'orchestrator' || (s.subagents || []).some((a) => teamRoles.some((r) => r.name === a.agentType && r.name !== 'orchestrator'));
}
function runFolderOf(s) {
  const m = String(s.firstPrompt || '').match(/(\.agent-team\/runs\/[\w-]+)\//);
  return m && s.project ? s.project.replace(/[\\/]+$/, '') + '/' + m[1] : null;
}

/* ---------- view switching ---------- */
function setView(v) {
  view = v;
  document.querySelectorAll('#views .chip').forEach((c) => c.classList.toggle('on', c.dataset.v === v));
  const team = v === 'team';
  $('#teamview').classList.toggle('hidden', !team);
  $('#grid').classList.toggle('hidden', team);
  $('#filters').classList.toggle('hidden', team);
  $('#searchbox').classList.toggle('hidden', team);
  $('#btn-new').classList.toggle('hidden', team);
  $('#btn-clean').classList.toggle('hidden', team);
  if (team) { $('#empty').classList.add('hidden'); closeDrawer(); renderTeam(); } else render();
}
$('#views').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) setView(b.dataset.v); });

/* ---------- roster + editor ---------- */
async function loadTeam() {
  const r = await api.team.list();
  if (r.ok) teamRoles = r.data;
  if (view === 'team') renderTeam();
  else render();
}

function renderTeam() {
  $('#flow').innerHTML = renderPipe(null);
  $('#roster').innerHTML = teamRoles.map((r) => `
    <button class="role ${editing && editing.original === r.name ? 'on' : ''}" data-role="${esc(r.name)}" style="--rc:${roleColor(r)}">
      <i>${ROLE_GLYPH[r.name] || '•'}</i>
      <div><b>${esc(titleCase(r.name))}</b><span>${esc(r.description)}</span></div>
      <em>${esc(r.model || 'inherit')}</em>
    </button>`).join('');
  if (!editing && teamRoles.length) editRole(teamRoles[0].name);
  else renderEditor();
}

function editRole(name) {
  const r = teamRoles.find((x) => x.name === name);
  editing = r ? { original: r.name, draft: { ...r } } : { original: null, draft: { name: '', description: '', model: '', tools: '', color: 'cyan', prompt: '', core: false } };
  renderTeam();
}

function renderEditor() {
  const ed = $('#editor');
  if (!editing) { ed.innerHTML = ''; return; }
  const d = editing.draft;
  const isNew = !editing.original;
  const opt = (vals, cur) => vals.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('');
  ed.style.setProperty('--rc', roleColor(d));
  ed.innerHTML = `
    <div class="ed-head">
      <i class="glyph">${ROLE_GLYPH[d.name] || '•'}</i>
      <div><h2>${isNew ? 'New role' : esc(titleCase(d.name))}</h2>
      <p class="dim">${d.name === 'orchestrator' ? 'Runs the session and delegates to every other role. It also receives a list of the current roles when a run is launched.' : 'A specialist the orchestrator can delegate to. Saved as <code>.claude/agents/' + esc(d.name || 'name') + '.md</code> in the project at launch.'}</p></div>
    </div>
    <div class="form">
      <label class="fl">Name</label>
      <input id="e-name" value="${esc(d.name)}" ${d.core ? 'disabled' : ''} placeholder="e.g. security-reviewer" spellcheck="false" />
      <label class="fl">Description <span class="hint">The orchestrator reads this to decide when to use the role</span></label>
      <textarea id="e-desc" rows="2">${esc(d.description)}</textarea>
      <div class="row3">
        <div><label class="fl">Model</label><select id="e-model">${opt([['', 'Inherit from session'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']], d.model)}</select></div>
        <div><label class="fl">Colour</label><select id="e-color">${opt([['', 'None'], ...Object.keys(ROLE_COLOR).map((c) => [c, titleCase(c)])], d.color)}</select></div>
        <div class="grow"><label class="fl">Tools <span class="hint">Blank = all tools</span></label><input id="e-tools" value="${esc(d.tools)}" placeholder="Read, Grep, Glob, Edit, Write, Bash" spellcheck="false" /></div>
      </div>
      <label class="fl">Instructions</label>
      <textarea id="e-prompt" class="code" spellcheck="false">${esc(d.prompt)}</textarea>
    </div>
    <div class="ed-actions">
      <button class="btn primary" id="e-save">Save role</button>
      <button class="btn" id="e-revert">${isNew ? 'Cancel' : 'Revert'}</button>
      <span class="msg" id="e-msg"></span>
      ${!isNew && d.name !== 'orchestrator' ? '<button class="btn danger" id="e-del">Delete role</button>' : ''}
    </div>`;
  const bind = (id, key) => $(id).addEventListener('input', (e) => { d[key] = e.target.value; if (key === 'color') ed.style.setProperty('--rc', roleColor(d)); $('#e-msg').textContent = 'Unsaved changes'; });
  bind('#e-name', 'name'); bind('#e-desc', 'description'); bind('#e-model', 'model'); bind('#e-color', 'color'); bind('#e-tools', 'tools'); bind('#e-prompt', 'prompt');
  $('#e-save').onclick = async () => {
    const r = await api.team.save(d, editing.original);
    if (!r.ok) { $('#e-msg').textContent = r.error; $('#e-msg').className = 'msg err'; return; }
    teamRoles = r.data;
    editing = { original: d.name, draft: { ...teamRoles.find((x) => x.name === d.name) } };
    renderTeam();
    toast('Role saved. It applies to the next run you launch.');
  };
  $('#e-revert').onclick = () => { editing = null; isNew ? renderTeam() : editRole(d.name); };
  const del = $('#e-del');
  if (del) del.onclick = async () => {
    if (!confirm(`Delete the ${d.name} role? Runs you launch from now on won't include it.`)) return;
    const r = await api.team.remove(d.name);
    if (!r.ok) return toast(r.error);
    teamRoles = r.data; editing = null; renderTeam();
  };
}

$('#roster').addEventListener('click', (e) => { const b = e.target.closest('.role'); if (b) editRole(b.dataset.role); });
$('#t-add').onclick = () => editRole(null);
$('#t-reset').onclick = async () => {
  if (!confirm('Reset every role to the built-in defaults? Your edits and any roles you added will be lost.')) return;
  const r = await api.team.reset();
  if (r.ok) { teamRoles = r.data; editing = null; renderTeam(); toast('Roles reset to defaults'); }
};

/* ---------- launch ---------- */
$('#l-dir').value = localStorage.getItem('aw.project') || '';
$('#l-mode').value = localStorage.getItem('aw.mode') || 'manual';
$('#l-browse').onclick = async () => {
  const r = await api.team.pickFolder();
  if (r.ok && r.data) { $('#l-dir').value = r.data; localStorage.setItem('aw.project', r.data); }
};
$('#l-go').onclick = async () => {
  const msg = $('#l-msg');
  const project = $('#l-dir').value, brief = $('#l-brief').value, mode = $('#l-mode').value;
  localStorage.setItem('aw.mode', mode);
  msg.className = 'msg'; msg.textContent = 'Installing roles and starting the orchestrator…';
  $('#l-go').disabled = true;
  const r = await api.team.launch({ project, brief, mode });
  $('#l-go').disabled = false;
  if (!r.ok) { msg.className = 'msg err'; msg.textContent = r.error; return; }
  if (r.data.manual) {
    await api.copy(r.data.command);
    msg.className = 'msg ok'; msg.textContent = 'Roles installed. The launch command is on your clipboard: run it in a terminal in the project folder.';
    return;
  }
  msg.className = 'msg ok';
  msg.textContent = `Started in ${r.data.terminal}. Approve permission prompts in that window. Working files: ${r.data.runDir}`;
  $('#l-brief').value = '';
  pendingOpen = r.data.sessionId;
  setTimeout(() => setView('monitor'), 1400);
};

loadTeam();
