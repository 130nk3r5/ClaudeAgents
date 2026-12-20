# Agent Watch

A live dashboard for the Claude Code agents running on this machine.

```
npm install
npm start
```

It tails Claude Code's session transcripts in `~/.claude/projects/**/*.jsonl` (override with `CLAUDE_PROJECTS_DIR`) every 1.2 s, reading only the new bytes. Nothing is sent anywhere.

**Per agent:** status (Working / Thinking / Idle / Stalled / Done / Dormant), the tool call running right now and how long it has run, todo-list progress ring, subagents, tokens, context size, a 30-minute tool-call sparkline. Click a card for the full plan, tool mix, latest prompt and reply, a live event feed, and a "copy resume command" button.

**Status rules** (`src/scanner.js` → `statusOf`): a tool call with no result yet means *Working*; a prompt or tool result waiting on the model means *Thinking*; no progress on either for 15 min means *Stalled* (often a permission prompt); a finished turn means *Idle*; no activity for 6 h means *Dormant* (under the Archive filter).

Keys: `/` search, `Esc` close drawer / clear search.

`npm run check` prints the same data in the terminal without Electron.
