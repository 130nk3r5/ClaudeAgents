// Headless sanity check: parse the transcripts and print one line per agent.
const { Scanner } = require('../src/scanner');
const sc = new Scanner();
const t0 = Date.now(); sc.scan();
const snap = sc.snapshot();
console.log(`root ${snap.root} · ${snap.sessions.length} sessions · ${Date.now() - t0}ms`);
for (const s of snap.sessions) {
  console.log(`[${s.status.padEnd(8)}] ${s.title} · ${s.model} · tools ${s.toolCalls} · out ${s.tokens.out} · ctx ${s.context}` +
    (s.current ? ` · NOW ${s.current.name}: ${s.current.label}` : '') + (s.progress ? ` · todos ${s.progress.done}/${s.progress.total}` : ''));
  for (const a of s.subagents) console.log(`    └ [${a.status}] ${a.agentType} · ${a.title} · tools ${a.toolCalls}`);
}
