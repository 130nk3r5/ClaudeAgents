# Agent Watch

A live dashboard for the Claude Code agents running on this machine, and a launcher for an orchestrated delivery team.

```
npm install
npm start
```

## Monitor

It tails Claude Code's session transcripts in `~/.claude/projects/**/*.jsonl` (override with `CLAUDE_PROJECTS_DIR`) every 1.2 s, reading only the new bytes. Nothing is sent anywhere.

**Per agent:** status, the tool call running right now and how long it has run, todo-list progress ring, subagents, tokens, context size, and a 30-minute tool-call sparkline. Click a card for the full plan, tool mix, latest prompt and reply, a live event feed, and a "copy resume command" button.

**Status rules** (`src/scanner.js` → `statusOf`):

- *Working*: a tool call has no result yet.
- *Thinking*: a prompt or tool result is waiting on the model.
- *Stalled*: no progress on either for 15 min, often a permission prompt.
- *Idle*: the turn has finished.
- *Stopped*: a subagent that was interrupted.
- *Dormant*: no activity for 6 h. These are under the Archive filter.

## Sessions

- **+ New session** starts a Claude Code session in any folder, with a model and permission mode you choose.
- Click any card to open its **Chat** tab:
  - Talk to the session, and watch replies stream in with tool calls you can expand.
  - Answer permission prompts with **Allow**, **Allow & remember** or **Deny**, and answer Claude's multiple-choice questions.
  - Approve or reject plans, and press **Stop** to interrupt.
- App-driven sessions run as headless `claude -p --input-format stream-json` processes (`src/sessions.js`). An idle process stops after 15 minutes, and the next message resumes it. Everything is saved as a normal session, so `claude --resume` works too.
- A session that's open in a terminal can't safely take input from two places. The app detects this with `claude agents --json` and offers **Fork & send** instead, which copies the full history into a new session and leaves the original alone.

### Deleting sessions

You can delete a session in three ways: the trash button on a card (it appears on hover), **Delete session** in the Details tab, or **Clean up**, which lists inactive sessions by age with sizes and checkboxes.

- Deleted sessions go to the **Recycle Bin**, so you can restore them from there.
- Deleting removes the transcript, the subagent logs (`projects/<project>/<id>/`), `file-history/<id>` and `session-env/<id>`.
- The project's memory folder and your prompt history (`~/.claude/history.jsonl`) are kept.
- Sessions that are working or open in a terminal can't be deleted.

## Team

The **Team** view runs a delivery team built from native Claude Code subagents:

```
Orchestrator ─▶ Architect ─▶ Developer(s) ─▶ Tester ─▶ Reviewer
                                 ▲                         │
                                 └──── fix loop (≤3) ──────┘
```

- **Roles** are ordinary `.claude/agents/*.md` files. Edit any role's description, model, tools and instructions in the app, or add your own (for example a `security-reviewer`). Edits are stored in the app's user-data folder; the defaults live in [`team/`](team/).
- **Launch** a run by choosing a project folder and writing a brief. The app then:
  1. writes the roles into `<project>/.claude/agents/`, refusing to overwrite agent files the project already has;
  2. adds a list of the current roles to the orchestrator's prompt;
  3. saves the brief to `<project>/.agent-team/runs/<timestamp>/brief.md`;
  4. opens a terminal running `claude --agent orchestrator`.

  The session is interactive, so you approve permission prompts in that terminal. The team keeps `design.md` and `progress.md` next to the brief. You may want to add `.agent-team/` to the project's `.gitignore`.
- **Monitor** marks team runs with a TEAM badge and a pipeline strip that lights up as each role works.

The working files go in `.agent-team/` rather than `.claude/` because Claude Code protects `.claude/`: agents can't write there, even with edits auto-accepted.

## Other

Keys: `/` search, `Esc` close drawer / clear search.

`npm run check` prints the monitor data in the terminal without Electron. `AGENT_WATCH_SHOT=out.png [AGENT_WATCH_JS="setView('team')"] npm start` saves a screenshot and quits.

## Installer

```
npm run dist
```

This builds a Windows installer at `dist/AgentWatch-Setup-<version>.exe` with electron-builder. It installs per user (no admin needed), lets you choose the folder, and adds Start menu and desktop shortcuts. `npm run pack` builds an unpacked app in `dist/win-unpacked/` for quick testing.

The installer isn't code-signed, so Windows SmartScreen will warn the first time it runs: choose **More info → Run anyway**.

The icon source is `assets/icon.svg`. After editing it, run `npm run icon` to regenerate `assets/icon.png`.
