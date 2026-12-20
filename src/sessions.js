// Drives Claude Code sessions from the app: one headless `claude -p` process per conversation,
// talking stream-json over stdio. Permission prompts and questions are relayed to the UI.
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const { EventEmitter } = require('events');

const os = require('os');
const path = require('path');

// Apps started from the Start menu may not see the shell's PATH; fall back to the standard install location.
function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    try { if (dir && fs.existsSync(path.join(dir, exe))) return path.join(dir, exe); } catch { /* skip */ }
  }
  const local = path.join(os.homedir(), '.local', 'bin', exe);
  return fs.existsSync(local) ? local : 'claude';
}
const CLAUDE = findClaude();
const MODES = ['manual', 'acceptEdits', 'auto', 'plan'];
const MODELS = ['', 'fable', 'opus', 'sonnet', 'haiku'];
const IDLE_KILL_MS = 15 * 60e3;

class LiveSession {
  constructor(mgr, { id, cwd, mode, model, resume, fork }) {
    this.mgr = mgr;
    this.id = id;
    this.cwd = cwd;
    this.mode = MODES.includes(mode) ? mode : 'manual';
    this.model = MODELS.includes(model) ? model : '';
    this.state = 'starting';
    this.partial = '';
    this.thinking = false;
    this.pending = new Map();
    this.error = '';
    this.cost = 0;
    this.queue = [];
    this.lastActive = Date.now();

    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', this.mode];
    if (this.model) args.push('--model', this.model);
    if (fork) args.push('--resume', fork, '--fork-session', '--session-id', id);
    else if (resume) args.push('--resume', id);
    else args.push('--session-id', id);

    this.proc = spawn(CLAUDE, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.buf = '';
    this.stderr = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => this.onData(d));
    this.proc.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    this.proc.on('error', (e) => this.fail(e.code === 'ENOENT' ? 'Could not find the `claude` command. Is Claude Code installed and on your PATH?' : e.message));
    this.proc.on('exit', (code) => {
      if (this.state !== 'exited' && code && !this.error) this.error = (this.stderr.trim().split(/\r?\n/).pop() || `claude exited with code ${code}`).slice(0, 400);
      this.state = 'exited';
      this.pending.clear();
      this.mgr.onExit(this);
    });
    this.proc.stdin.on('error', () => {});
    this.write({ type: 'control_request', request_id: 'init-' + crypto.randomUUID(), request: { subtype: 'initialize', hooks: null } });
  }

  write(obj) { if (this.proc.stdin.writable) this.proc.stdin.write(JSON.stringify(obj) + '\n'); }

  send(text) {
    this.lastActive = Date.now();
    this.write({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: this.id });
    this.state = 'busy';
    this.partial = '';
    this.error = '';
    this.emit();
  }

  onData(d) {
    this.buf += d;
    const lines = this.buf.split('\n');
    this.buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      this.handle(o);
    }
  }

  handle(o) {
    this.lastActive = Date.now();
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init') { if (this.state === 'starting') this.state = 'idle'; if (o.model) this.modelName = o.model; this.emit(); }
        return;
      case 'stream_event': {
        const ev = o.event || {};
        if (o.parent_tool_use_id) return; // subagent output
        if (ev.type === 'message_start') { this.partial = ''; this.thinking = false; }
        else if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'thinking') this.thinking = true;
        else if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') { this.partial += ev.delta.text; this.thinking = false; }
        this.emit(true);
        return;
      }
      case 'assistant':
        if (!o.parent_tool_use_id) { this.partial = ''; this.thinking = false; this.emit(); }
        return;
      case 'control_request':
        if (o.request && o.request.subtype === 'can_use_tool') {
          const r = o.request;
          this.pending.set(o.request_id, {
            requestId: o.request_id, tool: r.tool_name, title: r.display_name || r.tool_name, input: r.input || {},
            description: r.description || '', suggestions: r.permission_suggestions || [],
          });
          this.emit();
        }
        return;
      case 'result':
        this.state = 'idle';
        this.partial = '';
        this.thinking = false;
        this.pending.clear();
        if (typeof o.total_cost_usd === 'number') this.cost = o.total_cost_usd;
        if (o.is_error && o.subtype !== 'error_during_execution') this.error = (o.result || o.subtype || 'The turn failed').toString().slice(0, 400);
        this.emit();
        return;
    }
  }

  respond(requestId, decision) {
    const p = this.pending.get(requestId);
    if (!p) return;
    let response;
    if (decision.behavior === 'allow') {
      response = { behavior: 'allow', updatedInput: decision.updatedInput || p.input };
      if (decision.remember && p.suggestions.length) response.updatedPermissions = p.suggestions;
    } else {
      response = { behavior: 'deny', message: decision.message || 'The user declined this action.' };
    }
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.pending.delete(requestId);
    this.emit();
  }

  interrupt() {
    this.write({ type: 'control_request', request_id: 'int-' + crypto.randomUUID(), request: { subtype: 'interrupt' } });
    for (const id of [...this.pending.keys()]) this.respond(id, { behavior: 'deny', message: 'Interrupted by the user.' });
  }

  setMode(mode) {
    if (!MODES.includes(mode)) return;
    this.mode = mode;
    this.write({ type: 'control_request', request_id: 'mode-' + crypto.randomUUID(), request: { subtype: 'set_permission_mode', mode } });
    this.emit();
  }

  fail(msg) { this.error = msg; this.state = 'exited'; this.emit(); }

  close() { try { this.proc.stdin.end(); } catch { /* already closed */ } setTimeout(() => { if (this.state !== 'exited') this.proc.kill(); }, 3000); }

  view() {
    return {
      id: this.id, cwd: this.cwd, state: this.state, mode: this.mode, model: this.model, partial: this.partial, thinking: this.thinking,
      pending: [...this.pending.values()], error: this.error, cost: this.cost,
    };
  }

  emit(throttle) { this.mgr.emitLive(this, throttle); }
}

class SessionManager extends EventEmitter {
  constructor() {
    super();
    this.live = new Map();
    this.elsewhere = new Map();
    this.throttle = new Map();
    this.refreshElsewhere();
    this.timer = setInterval(() => { this.refreshElsewhere(); this.reapIdle(); }, 5000);
  }

  // Sessions running in a terminal or in the background, from `claude agents --json`.
  refreshElsewhere() {
    execFile(CLAUDE, ['agents', '--json'], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) return;
      try {
        const own = new Set([...this.live.values()].map((l) => l.proc.pid));
        const m = new Map();
        for (const a of JSON.parse(stdout)) if (a.sessionId && !own.has(a.pid)) m.set(a.sessionId, { kind: a.kind, status: a.status || '', pid: a.pid, name: a.name || '' });
        this.elsewhere = m;
      } catch { /* ignore malformed output */ }
    });
  }

  reapIdle() {
    const now = Date.now();
    for (const l of this.live.values()) if (l.state === 'idle' && !l.pending.size && now - l.lastActive > IDLE_KILL_MS) l.close();
  }

  start({ cwd, text, mode, model }) {
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('Choose an existing folder for the session.');
    if (!String(text || '').trim()) throw new Error('Write a first message.');
    const id = crypto.randomUUID();
    const l = new LiveSession(this, { id, cwd, mode, model });
    this.live.set(id, l);
    l.send(String(text));
    return l.view();
  }

  fork({ id, cwd, text, mode, model }) {
    if (!String(text || '').trim()) throw new Error('Write a message to start the copy.');
    const newId = crypto.randomUUID();
    const l = new LiveSession(this, { id: newId, cwd, mode, model, fork: id });
    this.live.set(newId, l);
    l.send(String(text));
    return l.view();
  }

  send({ id, cwd, text, mode }) {
    text = String(text || '');
    if (!text.trim()) throw new Error('Type a message first.');
    let l = this.live.get(id);
    if (!l || l.state === 'exited') {
      const other = this.elsewhere.get(id);
      if (other) throw new Error(`This session is open in ${other.kind === 'background' ? 'a background process' : 'a terminal'} (PID ${other.pid}). Type there, or fork a copy to continue here.`);
      if (!cwd || !fs.existsSync(cwd)) throw new Error('The session\'s folder no longer exists.');
      l = new LiveSession(this, { id, cwd, mode, resume: true });
      this.live.set(id, l);
    } else if (mode && mode !== l.mode) {
      l.setMode(mode);
    }
    if (l.state === 'busy' || l.pending.size) throw new Error('Claude is still working on the last message. Wait, or press Stop.');
    l.send(text);
    return l.view();
  }

  respond(id, requestId, decision) { const l = this.live.get(id); if (l) l.respond(requestId, decision); }
  interrupt(id) { const l = this.live.get(id); if (l) l.interrupt(); }
  setMode(id, mode) { const l = this.live.get(id); if (l) l.setMode(mode); }
  disconnect(id) { const l = this.live.get(id); if (l) l.close(); }

  // Stop our own process for a session (if any) and wait for it to exit.
  release(id) {
    const l = this.live.get(id);
    this.live.delete(id);
    if (!l || l.state === 'exited') return Promise.resolve();
    return new Promise((resolve) => { l.proc.once('exit', () => resolve()); l.close(); setTimeout(resolve, 5000); });
  }

  onExit(l) { this.emitLive(l); }

  emitLive(l, throttle) {
    if (!throttle) { clearTimeout(this.throttle.get(l.id)); this.throttle.delete(l.id); this.emit('live', l.view()); return; }
    if (this.throttle.has(l.id)) return;
    this.throttle.set(l.id, setTimeout(() => { this.throttle.delete(l.id); this.emit('live', l.view()); }, 80));
  }

  views() { return [...this.live.values()].map((l) => l.view()); }
  status(id) {
    const l = this.live.get(id);
    if (l && l.state !== 'exited') return 'app';
    return this.elsewhere.has(id) ? this.elsewhere.get(id).kind || 'terminal' : null;
  }

  shutdown() { clearInterval(this.timer); for (const l of this.live.values()) { try { l.proc.kill(); } catch { /* gone */ } } }
}

module.exports = { SessionManager, CLAUDE };
