// Tails Claude Code transcripts (~/.claude/projects/**/*.jsonl) incrementally
// and folds them into one live summary per session / subagent.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { StringDecoder } = require('string_decoder');

const ROOT = process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
const FEED_MAX = 60;
const CHAT_MAX = 400;
const TEXT_MAX = 20000;
const SKIP_PREFIXES = ['{"type":"api-request', '{"type":"file-history', '{"type":"atis', '{"type":"session-owner', '{"type":"mode"'];

function newSession(file, kind) {
  return {
    id: '', file, kind, parentId: null, agentId: null,
    title: '', firstPrompt: '', lastPrompt: '', lastText: '',
    agentSetting: '', cwd: '', branch: '', model: '', version: '', permissionMode: '',
    startedAt: 0, updatedAt: 0,
    msgIds: new Set(),
    tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
    context: 0,
    toolCounts: {}, toolCalls: 0, errors: 0, turns: 0,
    pending: new Map(),
    last: { kind: 'none', ts: 0, stop: null },
    todos: [], taskSeq: 0,
    feed: [], toolTimes: [],
    chat: [], chatSeq: 0, chatTools: new Map(),
    meta: null,
  };
}

const ts = (o) => (o && o.timestamp ? Date.parse(o.timestamp) || 0 : 0);
const base = (p) => (p ? String(p).split(/[\\/]/).pop() : '');
const clip = (s, n = 160) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function describeTool(name, input = {}) {
  switch (name) {
    case 'Bash': case 'PowerShell': return clip(input.description || input.command, 120);
    case 'Read': case 'Write': case 'Edit': case 'NotebookEdit': return base(input.file_path || input.notebook_path);
    case 'Grep': case 'Glob': return clip(input.pattern, 80);
    case 'Agent': case 'Task': return clip(input.description || input.prompt, 80);
    case 'WebFetch': return clip(input.url, 90);
    case 'WebSearch': return clip(input.query, 90);
    case 'TodoWrite': return `${(input.todos || []).length} todos`;
    case 'Skill': return input.skill || '';
    case 'TaskCreate': return clip(input.subject || input.description, 80);
    case 'TaskUpdate': return `#${input.taskId} → ${input.status || 'updated'}`;
    default: {
      const v = Object.values(input).find((x) => typeof x === 'string');
      return clip(v, 80);
    }
  }
}

// Readable conversation history for the chat view.
function pushChat(s, entry) {
  s.chat.push(entry);
  if (s.chat.length > CHAT_MAX) s.chat.splice(0, s.chat.length - CHAT_MAX);
  s.chatSeq++;
}
function resultText(c) {
  const v = c.content;
  const t = typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : '';
  return t.length > 1500 ? t.slice(0, 1500) + '\n…' : t;
}

function pushFeed(s, entry) {
  s.feed.push(entry);
  if (s.feed.length > FEED_MAX) s.feed.splice(0, s.feed.length - FEED_MAX);
}

function isRealPrompt(text) {
  const t = text.trim();
  return t && !t.startsWith('<') && !t.startsWith('[Request interrupted');
}

function apply(s, o) {
  const t = ts(o);
  if (o.sessionId && !s.id) s.id = o.sessionId;
  if (o.agentId && !s.agentId) s.agentId = o.agentId;
  if (o.agentSetting) s.agentSetting = o.agentSetting;
  if (o.cwd) s.cwd = o.cwd;
  if (o.gitBranch) s.branch = o.gitBranch;
  if (o.version) s.version = o.version;
  if (t) { if (!s.startedAt || t < s.startedAt) s.startedAt = t; if (t > s.updatedAt) s.updatedAt = t; }

  switch (o.type) {
    case 'ai-title': s.title = o.aiTitle || s.title; return;
    case 'last-prompt': if (o.lastPrompt) s.lastPrompt = o.lastPrompt; return;
    case 'permission-mode': s.permissionMode = o.permissionMode || s.permissionMode; return;
    case 'call-started': {
      if (o.toolUseId && !s.pending.has(o.toolUseId)) s.pending.set(o.toolUseId, { name: o.name, label: describeTool(o.name, o.input), ts: t });
      return;
    }
    case 'system':
      if (o.subtype === 'turn_duration') { s.last = { kind: 'turn_end', ts: t, stop: 'end_turn' }; s.pending.clear(); }
      return;
    case 'assistant': return applyAssistant(s, o, t);
    case 'user': return applyUser(s, o, t);
  }
}

function applyAssistant(s, o, t) {
  const m = o.message || {};
  if (m.model && !m.model.startsWith('<')) s.model = m.model;
  if (m.id && m.usage && !s.msgIds.has(m.id)) {
    s.msgIds.add(m.id);
    const u = m.usage;
    s.tokens.in += u.input_tokens || 0;
    s.tokens.out += u.output_tokens || 0;
    s.tokens.cacheRead += u.cache_read_input_tokens || 0;
    s.tokens.cacheWrite += u.cache_creation_input_tokens || 0;
    s.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  }
  for (const c of Array.isArray(m.content) ? m.content : []) {
    if (c.type === 'text' && c.text && c.text.trim()) {
      s.lastText = c.text;
      if (s.kind === 'session') pushChat(s, { k: 'assistant', text: c.text.slice(0, TEXT_MAX), ts: t });
      pushFeed(s, { ts: t, kind: 'say', label: 'Claude', detail: clip(c.text, 200) });
    } else if (c.type === 'thinking') {
      s.last = { kind: 'thinking', ts: t, stop: null };
    } else if (c.type === 'tool_use') {
      const input = c.input || {};
      const label = describeTool(c.name, input);
      s.toolCalls++;
      s.toolCounts[c.name] = (s.toolCounts[c.name] || 0) + 1;
      if (t) s.toolTimes.push(t);
      s.pending.set(c.id, { name: c.name, label, ts: t });
      pushFeed(s, { ts: t, kind: 'tool', id: c.id, label: c.name, detail: label });
      if (s.kind === 'session') { const e = { k: 'tool', id: c.id, name: c.name, label, ts: t }; s.chatTools.set(c.id, e); pushChat(s, e); }
      if (c.name === 'TodoWrite' && Array.isArray(input.todos)) {
        s.todos = input.todos.map((x) => ({ text: x.content || x.subject || '', active: x.activeForm || '', status: x.status || 'pending' }));
      } else if (c.name === 'TaskCreate') {
        s.taskSeq++;
        s.todos.push({ id: String(s.taskSeq), text: input.subject || input.description || `Task ${s.taskSeq}`, active: input.activeForm || '', status: 'pending' });
      } else if (c.name === 'TaskUpdate' && input.taskId != null) {
        const td = s.todos.find((x) => x.id === String(input.taskId));
        if (td) { if (input.status === 'deleted') s.todos.splice(s.todos.indexOf(td), 1); else if (input.status) td.status = input.status; }
      }
    }
  }
  s.last = { kind: 'assistant', ts: t, stop: m.stop_reason || null };
}

function applyUser(s, o, t) {
  const content = o.message && o.message.content;
  if (typeof content === 'string') return userPrompt(s, o, content, t);
  if (!Array.isArray(content)) return;
  let sawResult = false;
  for (const c of content) {
    if (c.type === 'tool_result') {
      sawResult = true;
      const p = s.pending.get(c.tool_use_id);
      s.pending.delete(c.tool_use_id);
      if (c.is_error) {
        s.errors++;
        pushFeed(s, { ts: t, kind: 'error', label: p ? p.name : 'Tool', detail: 'failed' + (p && p.label ? ' · ' + p.label : '') });
      }
      const fe = s.feed.find((f) => f.id === c.tool_use_id);
      if (fe) { fe.done = true; fe.dur = t && fe.ts ? t - fe.ts : 0; if (c.is_error) fe.err = true; }
      const ce = s.chatTools.get(c.tool_use_id);
      if (ce) { ce.done = true; ce.err = !!c.is_error; ce.dur = t && ce.ts ? t - ce.ts : 0; ce.result = resultText(c); s.chatTools.delete(c.tool_use_id); s.chatSeq++; }
    } else if (c.type === 'text' && !o.isMeta) {
      userPrompt(s, o, c.text, t);
    }
  }
  if (sawResult) s.last = { kind: 'tool_result', ts: t, stop: null };
}

function userPrompt(s, o, text, t) {
  if (String(text).trim().startsWith('[Request interrupted')) {
    s.pending.clear();
    s.last = { kind: 'interrupted', ts: t, stop: null };
    pushFeed(s, { ts: t, kind: 'error', label: 'Stopped', detail: 'interrupted' });
    if (s.kind === 'session') pushChat(s, { k: 'note', text: 'Interrupted', ts: t });
    return;
  }
  if (o.isMeta || !isRealPrompt(text)) return;
  if (!s.firstPrompt) s.firstPrompt = text;
  s.lastPrompt = text;
  s.turns++;
  s.last = { kind: 'prompt', ts: t, stop: null };
  pushFeed(s, { ts: t, kind: 'prompt', label: o.isSidechain ? 'Task' : 'You', detail: clip(text, 200) });
  if (s.kind === 'session') pushChat(s, { k: 'user', text: String(text).slice(0, TEXT_MAX), ts: t });
}

function statusOf(s, now) {
  const lastSeen = Math.max(s.updatedAt, s.mtime || 0);
  const age = now - lastSeen;
  if (s.kind === 'subagent' && s.meta && s.meta.finished) return 'done';
  if (s.pending.size) return age < 15 * 60e3 ? 'running' : 'stalled';
  const k = s.last.kind;
  if (k === 'interrupted') return s.kind === 'subagent' ? 'stopped' : age > 6 * 3600e3 ? 'dormant' : 'idle';
  const busy = k === 'prompt' || k === 'tool_result' || k === 'thinking' || (k === 'assistant' && s.last.stop !== 'end_turn');
  if (busy && age < 3 * 60e3) return 'thinking';
  if (s.kind === 'subagent' && (k === 'turn_end' || s.last.stop === 'end_turn')) return 'done';
  if (busy && age < 15 * 60e3) return 'stalled';
  if (age > 6 * 3600e3) return 'dormant';
  return 'idle';
}

// Team runs launched by Agent Watch point the orchestrator at .agent-team/runs/<stamp>/brief.md.
function briefOf(s) {
  if (s.brief !== undefined) return s.brief;
  const m = String(s.firstPrompt || '').match(/(\.agent-team\/runs\/[\w-]+\/brief\.md)/);
  if (!m || !s.cwd) return '';
  try {
    const text = fs.readFileSync(path.join(s.cwd, ...m[1].split('/')), 'utf8');
    s.brief = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^#\s*brief$/i.test(l)) || '';
  } catch { s.brief = ''; }
  return s.brief;
}

class Scanner {
  constructor(root = ROOT) { this.root = root; this.files = new Map(); }

  listFiles() {
    const out = [];
    let projects = [];
    try { projects = fs.readdirSync(this.root, { withFileTypes: true }); } catch { return out; }
    for (const p of projects) {
      if (!p.isDirectory()) continue;
      const pdir = path.join(this.root, p.name);
      let entries = [];
      try { entries = fs.readdirSync(pdir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: path.join(pdir, e.name), kind: 'session', project: p.name });
        else if (e.isDirectory()) {
          const sub = path.join(pdir, e.name, 'subagents');
          let subs = [];
          try { subs = fs.readdirSync(sub); } catch { continue; }
          for (const f of subs) if (f.endsWith('.jsonl')) out.push({ file: path.join(sub, f), kind: 'subagent', project: p.name, parentId: e.name });
        }
      }
    }
    return out;
  }

  scan() {
    let changed = false;
    const seen = new Set();
    for (const info of this.listFiles()) {
      seen.add(info.file);
      let st;
      try { st = fs.statSync(info.file); } catch { continue; }
      let fsx = this.files.get(info.file);
      if (!fsx || st.size < fsx.offset) {
        fsx = { offset: 0, partial: '', decoder: new StringDecoder('utf8'), s: newSession(info.file, info.kind), metaMtime: 0 };
        fsx.s.project = info.project;
        fsx.s.parentId = info.parentId || null;
        this.files.set(info.file, fsx);
        changed = true;
      }
      fsx.s.mtime = st.mtimeMs;
      fsx.s.size = st.size;
      if (st.size > fsx.offset) { this.readNew(fsx, st.size); changed = true; }
      if (info.kind === 'subagent') changed = this.readMeta(fsx) || changed;
    }
    for (const f of [...this.files.keys()]) if (!seen.has(f)) { this.files.delete(f); changed = true; }
    return changed;
  }

  readNew(fsx, size) {
    const fd = fs.openSync(fsx.s.file, 'r');
    try {
      const CHUNK = 1 << 20;
      const buf = Buffer.alloc(CHUNK);
      while (fsx.offset < size) {
        const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, size - fsx.offset), fsx.offset);
        if (n <= 0) break;
        fsx.offset += n;
        const text = fsx.partial + fsx.decoder.write(buf.subarray(0, n));
        const lines = text.split('\n');
        fsx.partial = lines.pop();
        for (const line of lines) this.ingest(fsx.s, line);
      }
    } finally { fs.closeSync(fd); }
  }

  ingest(s, line) {
    if (!line || SKIP_PREFIXES.some((p) => line.startsWith(p))) return;
    let o;
    try { o = JSON.parse(line); } catch { return; }
    apply(s, o);
  }

  readMeta(fsx) {
    const mf = fsx.s.file.replace(/\.jsonl$/, '.meta.json');
    try {
      const st = fs.statSync(mf);
      if (st.mtimeMs === fsx.metaMtime) return false;
      fsx.metaMtime = st.mtimeMs;
      fsx.s.meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
      return true;
    } catch { return false; }
  }

  session(id) {
    for (const f of this.files.values()) if (f.s.kind === 'session' && f.s.id === id) return f.s;
    return null;
  }

  chat(id) {
    const s = this.session(id);
    return s ? { seq: s.chatSeq, cwd: s.cwd, entries: s.chat } : { seq: 0, cwd: '', entries: [] };
  }

  snapshot(now = Date.now()) {
    const all = [...this.files.values()].map((f) => f.s);
    const subsByParent = new Map();
    for (const s of all) if (s.kind === 'subagent') {
      if (!subsByParent.has(s.parentId)) subsByParent.set(s.parentId, []);
      subsByParent.get(s.parentId).push(s);
    }
    const view = (s) => {
      const status = statusOf(s, now);
      const brief = s.kind === 'session' ? briefOf(s) : '';
      const current = [...s.pending.values()].sort((a, b) => b.ts - a.ts)[0] || null;
      const done = s.todos.filter((x) => x.status === 'completed').length;
      const activeTodo = s.todos.find((x) => x.status === 'in_progress');
      return {
        id: s.kind === 'subagent' ? `${s.parentId}:${s.agentId || base(s.file)}` : s.id || base(s.file).replace('.jsonl', ''),
        sessionId: s.id, kind: s.kind, status,
        title: s.kind === 'subagent'
          ? (s.meta && s.meta.description) || clip(s.firstPrompt, 60) || 'Subagent'
          : brief ? clip(brief, 70) : s.title || clip(s.firstPrompt, 70) || 'Untitled session',
        agentType: s.meta ? s.meta.agentType : null, agentSetting: s.agentSetting || null,
        project: s.cwd || s.project, branch: s.branch, model: (s.meta && s.meta.model) || s.model,
        version: s.version, permissionMode: s.permissionMode,
        firstPrompt: clip(s.firstPrompt, 600), lastPrompt: clip(s.lastPrompt, 600), lastText: clip(s.lastText, 900),
        startedAt: s.startedAt, updatedAt: Math.max(s.updatedAt, s.mtime || 0),
        tokens: s.tokens, context: s.context,
        toolCalls: s.toolCalls, toolCounts: s.toolCounts, errors: s.errors, turns: s.turns,
        current, activeTodo: activeTodo ? activeTodo.active || activeTodo.text : null,
        todos: s.todos.map(({ text, status: st, active }) => ({ text, status: st, active })),
        progress: s.todos.length ? { done, total: s.todos.length } : null,
        toolTimes: s.toolTimes.filter((x) => now - x < 30 * 60e3),
        feed: s.feed.slice(-40),
        lastKind: s.last.kind, chatSeq: s.chatSeq, bytes: s.size || 0,
      };
    };
    const sessions = all.filter((s) => s.kind === 'session').map((s) => {
      const v = view(s);
      v.subagents = (subsByParent.get(v.sessionId) || []).map(view).sort((a, b) => b.updatedAt - a.updatedAt);
      if (v.status !== 'running' && v.subagents.some((a) => a.status === 'running' || a.status === 'thinking')) v.status = 'running';
      return v;
    });
    sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    return { now, root: this.root, sessions };
  }
}

module.exports = { Scanner, statusOf, describeTool, ROOT };
