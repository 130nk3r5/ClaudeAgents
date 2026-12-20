// The delivery team: role definitions (Claude Code .claude/agents/*.md format),
// installing them into a project, and launching an orchestrator run.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const MARK = '<!-- agent-watch:managed -->';
const CORE = ['orchestrator', 'architect', 'developer', 'tester', 'reviewer'];
const NAME_RE = /^[a-z][a-z0-9-]{1,39}$/;
const MODELS = ['', 'fable', 'opus', 'sonnet', 'haiku'];
const COLORS = ['', 'red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'];
const MODES = ['manual', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions'];

function parse(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: String(text).trim() };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    let v = line.slice(i + 1).trim();
    if (v.startsWith('"')) { try { v = JSON.parse(v); } catch { /* keep raw */ } }
    meta[line.slice(0, i).trim()] = v;
  }
  return { meta, body: m[2].replace(MARK, '').replace(/\r\n/g, '\n').trim() };
}

function serialize(role, extraBody = '', managed = false) {
  const fm = ['---', `name: ${role.name}`, `description: ${JSON.stringify(role.description || '')}`];
  if (role.model) fm.push(`model: ${role.model}`);
  if (role.tools) fm.push(`tools: ${role.tools}`);
  if (role.color) fm.push(`color: ${role.color}`);
  fm.push('---', '');
  return fm.join('\n') + (role.prompt || '').trim() + '\n' + (extraBody ? '\n' + extraBody.trim() + '\n' : '') + (managed ? '\n' + MARK + '\n' : '');
}

function order(names) {
  return names.sort((a, b) => {
    const ia = CORE.indexOf(a), ib = CORE.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return a.localeCompare(b);
  });
}

class Team {
  constructor(dir, defaultsDir) {
    this.dir = dir;
    this.defaultsDir = defaultsDir;
    if (!fs.existsSync(dir) || !fs.readdirSync(dir).some((f) => f.endsWith('.md'))) this.reset();
  }

  list() {
    const names = order(fs.readdirSync(this.dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)));
    return names.map((name) => {
      const { meta, body } = parse(fs.readFileSync(path.join(this.dir, name + '.md'), 'utf8'));
      return { name, description: meta.description || '', model: meta.model || '', tools: meta.tools || '', color: meta.color || '', prompt: body, core: CORE.includes(name) };
    });
  }

  save(role, originalName) {
    const r = {
      name: String(role.name || '').trim(),
      description: String(role.description || '').replace(/\s+/g, ' ').trim(),
      model: MODELS.includes(role.model) ? role.model : '',
      tools: String(role.tools || '').split(',').map((t) => t.trim()).filter((t) => /^[\w()*:, .-]+$/.test(t)).join(', '),
      color: COLORS.includes(role.color) ? role.color : '',
      prompt: String(role.prompt || ''),
    };
    if (!NAME_RE.test(r.name)) throw new Error('Role names use lowercase letters, digits and hyphens, 2–40 characters, starting with a letter.');
    if (!r.description) throw new Error('Add a description: the orchestrator uses it to decide when to call this role.');
    if (!r.prompt.trim()) throw new Error('Add instructions for this role.');
    if (originalName && CORE.includes(originalName) && originalName !== r.name) throw new Error(`"${originalName}" is a core role and can't be renamed.`);
    const target = path.join(this.dir, r.name + '.md');
    if (r.name !== originalName && fs.existsSync(target)) throw new Error(`A role named "${r.name}" already exists.`);
    fs.writeFileSync(target, serialize(r));
    if (originalName && originalName !== r.name) fs.rmSync(path.join(this.dir, originalName + '.md'), { force: true });
    return this.list();
  }

  remove(name) {
    if (name === 'orchestrator') throw new Error('The orchestrator runs the team and can\'t be removed.');
    fs.rmSync(path.join(this.dir, name + '.md'), { force: true });
    return this.list();
  }

  reset() {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.md')) fs.rmSync(path.join(this.dir, f));
    for (const f of fs.readdirSync(this.defaultsDir)) if (f.endsWith('.md')) fs.writeFileSync(path.join(this.dir, f), fs.readFileSync(path.join(this.defaultsDir, f)));
    return this.list();
  }

  roster(roles) {
    const lines = roles.filter((r) => r.name !== 'orchestrator').map((r) => `- **${r.name}**: ${r.description}`);
    return ['## Your team', '', 'Delegate with the Agent tool, setting `subagent_type` to the role name:', '', ...lines].join('\n');
  }

  // Write the roles into <project>/.claude/agents. Refuses to overwrite agent files we didn't create.
  install(project) {
    if (!project || !fs.existsSync(project) || !fs.statSync(project).isDirectory()) throw new Error('Choose an existing project folder.');
    const roles = this.list();
    const agentsDir = path.join(project, '.claude', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    const conflicts = roles
      .map((r) => path.join(agentsDir, r.name + '.md'))
      .filter((f) => fs.existsSync(f) && !fs.readFileSync(f, 'utf8').includes(MARK));
    if (conflicts.length) {
      throw new Error(`This project already has its own agent files with the same names: ${conflicts.map((f) => path.basename(f)).join(', ')}. Rename those roles in the Team view, or move the files, then launch again.`);
    }
    const keep = new Set(roles.map((r) => r.name + '.md'));
    for (const f of fs.readdirSync(agentsDir)) {
      const p = path.join(agentsDir, f);
      if (f.endsWith('.md') && !keep.has(f) && fs.readFileSync(p, 'utf8').includes(MARK)) fs.rmSync(p); // stale role we installed earlier
    }
    for (const r of roles) fs.writeFileSync(path.join(agentsDir, r.name + '.md'), serialize(r, r.name === 'orchestrator' ? this.roster(roles) : '', true));
    return roles.map((r) => r.name);
  }

  launch({ project, brief, mode }) {
    brief = String(brief || '').trim();
    if (!brief) throw new Error('Write a brief for the team.');
    if (!MODES.includes(mode)) mode = 'manual';
    this.install(project);

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const runRel = `.agent-team/runs/${stamp}`;
    const runDir = path.join(project, ...runRel.split('/'));
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'brief.md'), `# Brief\n\n${brief}\n`);

    const sessionId = crypto.randomUUID();
    const title = 'Team: ' + (brief.split(/\r?\n/)[0].replace(/[^\w .,()-]/g, '').trim().slice(0, 48) || stamp);
    const prompt = `Your brief is in ${runRel}/brief.md. Keep the team's working files (design.md, progress.md) in ${runRel}/. Read the brief and start.`;
    const args = ['--agent', 'orchestrator', '--session-id', sessionId, '-n', title, '--permission-mode', mode, prompt];
    const command = 'claude ' + args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');

    if (process.platform !== 'win32') return { sessionId, runDir, command, manual: true };

    // Every value here is ours or sanitized, but quote for PowerShell anyway; -EncodedCommand avoids shell parsing of the script.
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const script = `$host.UI.RawUI.WindowTitle = ${q(title)}; & ${q(require('./sessions').CLAUDE)} ${args.map(q).join(' ')}`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    let wt = false;
    try { execFileSync('where.exe', ['wt.exe'], { stdio: 'ignore' }); wt = true; } catch { /* no Windows Terminal */ }
    const child = wt
      ? spawn('wt.exe', ['-w', 'new', '-d', project, '--title', title, 'powershell.exe', '-NoExit', '-EncodedCommand', encoded], { detached: true, stdio: 'ignore' })
      : spawn('powershell.exe', ['-NoExit', '-EncodedCommand', encoded], { cwd: project, detached: true, stdio: 'ignore' });
    child.unref();
    return { sessionId, runDir, command, terminal: wt ? 'Windows Terminal' : 'PowerShell' };
  }
}

module.exports = { Team, parse, serialize, CORE, MODELS, COLORS, MODES, MARK };
