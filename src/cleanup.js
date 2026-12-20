// Deleting sessions: everything Claude Code keeps for one session goes to the Recycle Bin, nothing else.
const fs = require('fs');
const path = require('path');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The files and folders that belong to one session. The project's memory folder and the shared
// prompt history (~/.claude/history.jsonl) are left alone.
function sessionPaths(root, transcript) {
  const id = path.basename(transcript, '.jsonl');
  const rel = path.relative(root, transcript);
  if (!UUID.test(id) || !transcript.endsWith('.jsonl') || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(/[\\/]/).length !== 2) {
    throw new Error('Refusing to delete: that path is not a session transcript.');
  }
  const claudeDir = path.dirname(root);
  return [
    transcript,
    path.join(path.dirname(transcript), id),
    path.join(claudeDir, 'file-history', id),
    path.join(claudeDir, 'session-env', id),
  ].filter((p) => fs.existsSync(p));
}

function sizeOf(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    return fs.readdirSync(p).reduce((n, f) => n + sizeOf(path.join(p, f)), 0);
  } catch { return 0; }
}

// trash: async (path) => void, normally Electron's shell.trashItem
async function deleteSession({ root, transcript, trash }) {
  const paths = sessionPaths(root, transcript);
  const bytes = paths.reduce((n, p) => n + sizeOf(p), 0);
  for (const p of paths) await trash(p);
  // Drop the project folder only if deleting left it completely empty.
  const projectDir = path.dirname(transcript);
  try { if (fs.readdirSync(projectDir).length === 0) await trash(projectDir); } catch { /* keep it */ }
  return { paths, bytes };
}

module.exports = { deleteSession, sessionPaths, sizeOf, UUID };
