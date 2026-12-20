/* Clean up: pick inactive sessions by age and move them to the Recycle Bin. */
const cleanSel = new Set();
let cleanTouched = false;

function cleanCandidates() {
  const days = Number($('#cl-age').value);
  const cutoff = Date.now() - days * 86400e3;
  return snap.sessions
    .filter((s) => s.status !== 'running' && s.status !== 'thinking' && !(s.conn && s.conn !== 'app'))
    .filter((s) => !days || s.updatedAt < cutoff)
    .sort((a, b) => a.updatedAt - b.updatedAt);
}

function renderCleanup() {
  const list = cleanCandidates();
  const ids = new Set(list.map((s) => s.id));
  for (const id of [...cleanSel]) if (!ids.has(id)) cleanSel.delete(id);
  if (!cleanTouched) list.forEach((s) => cleanSel.add(s.id));
  const hidden = snap.sessions.length - snap.sessions.filter((s) => s.status !== 'running' && s.status !== 'thinking' && !(s.conn && s.conn !== 'app')).length;
  $('#cl-list').innerHTML = list.length
    ? list.map((s) => `
      <label class="cl-row">
        <input type="checkbox" data-id="${esc(s.id)}" ${cleanSel.has(s.id) ? 'checked' : ''} />
        <div class="cl-main"><b>${esc(s.title)}</b><span>${esc(shortPath(s.project))}${s.branch && s.branch !== 'HEAD' ? ' · ' + esc(s.branch) : ''}</span></div>
        <em>${fmtAgo(Date.now() - s.updatedAt)} ago</em>
        <em class="sz">${fmtBytes(s.bytes)}</em>
      </label>`).join('')
    : `<div class="cl-empty">No sessions match.${hidden ? ` ${hidden} running session${hidden > 1 ? 's are' : ' is'} hidden.` : ''}</div>`;
  const chosen = list.filter((s) => cleanSel.has(s.id));
  const bytes = chosen.reduce((n, s) => n + (s.bytes || 0), 0);
  $('#cl-all').checked = list.length > 0 && chosen.length === list.length;
  $('#cl-all').indeterminate = chosen.length > 0 && chosen.length < list.length;
  $('#cl-go').disabled = !chosen.length;
  $('#cl-go').textContent = chosen.length ? `Move ${chosen.length} session${chosen.length > 1 ? 's' : ''} to Recycle Bin (${fmtBytes(bytes)})` : 'Move to Recycle Bin';
}

function openCleanup() {
  cleanSel.clear(); cleanTouched = false;
  $('#cl-msg').textContent = '';
  $('#cleanup').classList.remove('hidden');
  renderCleanup();
}
const closeCleanup = () => $('#cleanup').classList.add('hidden');

$('#btn-clean').onclick = openCleanup;
$('#cl-x').onclick = closeCleanup;
$('#cleanup').addEventListener('click', (e) => { if (e.target.id === 'cleanup') closeCleanup(); });
$('#cl-age').onchange = () => { cleanTouched = false; cleanSel.clear(); renderCleanup(); };
$('#cl-all').onchange = (e) => { cleanTouched = true; cleanSel.clear(); if (e.target.checked) cleanCandidates().forEach((s) => cleanSel.add(s.id)); renderCleanup(); };
$('#cl-list').addEventListener('change', (e) => {
  const id = e.target.dataset.id; if (!id) return;
  cleanTouched = true;
  e.target.checked ? cleanSel.add(id) : cleanSel.delete(id);
  renderCleanup();
});
$('#cl-go').onclick = async () => {
  const ids = cleanCandidates().filter((s) => cleanSel.has(s.id)).map((s) => s.id);
  if (!ids.length) return;
  $('#cl-go').disabled = true;
  $('#cl-msg').className = 'msg'; $('#cl-msg').textContent = 'Moving to the Recycle Bin…';
  const r = await deleteSessions(ids, false);
  if (!r) { $('#cl-msg').className = 'msg err'; $('#cl-msg').textContent = 'Delete failed.'; renderCleanup(); return; }
  $('#cl-msg').className = r.skipped.length ? 'msg err' : 'msg ok';
  $('#cl-msg').textContent = `Deleted ${r.deleted.length}, freed ${fmtBytes(r.bytes)}.` + (r.skipped.length ? ` Skipped ${r.skipped.length}: ${r.skipped.map((x) => `${x.title || x.id} (${x.reason})`).join('; ')}` : '');
  setTimeout(renderCleanup, 1500); // after the next snapshot drops them
};
// keep the list current while it's open
api.onSnapshot(() => { if (!$('#cleanup').classList.contains('hidden')) renderCleanup(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#cleanup').classList.contains('hidden')) { e.stopImmediatePropagation(); closeCleanup(); } }, true);
