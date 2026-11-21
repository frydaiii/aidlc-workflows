# AI-DLC on Antigravity CLI (`agy`)

The Antigravity CLI runtime is one of the framework's harness distributions, for
[Google Antigravity CLI](https://antigravity.google/docs/cli/reference) (`agy`).
One deterministic core, many harnesses: the engine, state machine, audit log,
graph, swarm referee, and learnings gate are byte-identical across every
distribution — only the shell differs. The source/development tree is
**generated** into ignored local `dist/antigravity/` from `core/` +
`harness/antigravity/` by `bun scripts/package.ts antigravity`; never hand-edit
it.

Harness-specific onboarding lives in `.antigravity/onboarding.md` and is
mirrored into the auto-discovered workspace plugin rule at
`.agents/plugins/aidlc/rules/AGENTS.md`. The root `AGENTS.md` block is
harness-neutral and shared with other installed harnesses whose engine
directories differ.

## Layout

Antigravity CLI splits the engine runtime from the shared `.agents/` discovery
surface (so your project's own `.agents/hooks.json`, `.agents/rules/`,
`.agents/skills/`, and `.agents/agents/` stay untouched):

- **`.antigravity/`** — the framework engine tree (`tools/`, `aidlc-common/`,
  `knowledge/`, `sensors/`, `scopes/`, `agents/`, `hooks/` including
  `aidlc-antigravity-adapter.ts`, and `onboarding.md`).
- **`.agents/plugins/aidlc/`** — auto-discovered workspace plugin carrying
  `plugin.json`, `hooks.json` (lifecycle hook wiring), and `rules/AGENTS.md`
  (Antigravity onboarding + active-memory read pointers).
- **`.agents/skills/`** — the `/aidlc` orchestrator skill, generated stage and
  scope runners, and standalone session skills.
- **`.agents/agents/`** — the 14 persona custom subagents (`aidlc-*-agent.md`),
  invoked via `invoke_subagent`.
- **`aidlc/`** — the workspace shell (the pre-built
  `aidlc/spaces/default/memory/` method tree the engine reads).
- **`AGENTS.md`** — project-root ambient instructions Antigravity CLI auto-reads.

## Prerequisites

- **Antigravity CLI (`agy`)**: Install Antigravity CLI and authenticate so
  `agy --version` works on `PATH`.
- **bun**: Required only for source development or the versioned manual-copy
  runtime. Native installs invoke `aidlc`.
- **Models and effort**: Select your preferred model and reasoning effort via
  `/model` and `/effort` (or `--model` and `--effort`). All persona subagents
  inherit your active session model.

## Install

### Native channel (recommended)

Install the native command as described in
[Install and Lifecycle](../18-install-and-lifecycle.md), then:

```bash
cd your-project
aidlc config --harness antigravity
aidlc doctor
```

Then start `agy` in the project folder and run `/aidlc --doctor` or `/aidlc`
followed by what you want to build.

### Versioned manual-copy alternative

Download and extract a specific release's `aidlc-copy-runtime-X.Y.Z.tar.gz` as
described in [Install and Lifecycle: Copy Channel](../18-install-and-lifecycle.md#copy-channel),
copy `runtime/antigravity/` (`.antigravity/`, `.agents/`, `aidlc/`) into your
project, and merge the `AGENTS.md` and `.gitignore` sections.

## What's different on this harness

- **Structured questions use `ask_question`**: approval gates, consolidated
  summary confirmations, and guided questions render natively in Antigravity
  CLI's interactive question picker (with automatic numbering and an `Other`
  option). The questions file with `[Answer]:` tags remains the authoritative
  record.
- **Hooks run through `.agents/plugins/aidlc/hooks.json`**: the workspace plugin
  is auto-discovered by `agy` without touching a team's own `.agents/hooks.json`.
  `PreToolUse` enforces state-transition, reviewer read-scope, review-freeze,
  and plan-approval guards via hard `deny`, injects stage rules into
  `invoke_subagent` via `overwrite`, and pre-approves plain AI-DLC engine
  commands via `allow`; `PreInvocation` records human turns; `PostToolUse` runs
  audit logging, sensors, and stage-graph rebuilds; `Stop` enforces the
  forwarding loop via `{"decision": "continue"}`.
- **Custom subagents live in `.agents/agents/`**: all 14 personas ship with
  `subagent: true` and `mainAgent: false`, invoked via `invoke_subagent`.
- **Construction swarm runs via `invoke_subagent` fan-out**: parallel subagents
  work in `prepare`-created worktrees (`AIDLC_USE_SWARM=1` is a loud no-op).
- **Clean chat**: use `/clear` (or `/new`), then `/aidlc` to start fresh work in
  a clean conversation.
