// harness/antigravity/manifest.ts — the Antigravity CLI (`agy`) distribution row.
//
// Projects the harness-neutral core/ tree into dist/antigravity/.antigravity/
// and emits Antigravity's native discovery surfaces into .agents/ via emit.ts:
//   - .agents/plugins/aidlc/plugin.json + hooks.json + rules/AGENTS.md —
//     auto-discovered workspace plugin holding AI-DLC's lifecycle hooks and
//     onboarding/active-memory pointers without touching a team's own
//     .agents/hooks.json or .agents/rules/.
//   - .agents/agents/aidlc-*-agent.md — the 14 persona custom subagents
//     invoked by `invoke_subagent`.
//   - .agents/skills/ — the complete skill tree (orchestrator + generated
//     stage/scope runners + standalone session skills), discovered natively as
//     `/aidlc` and `/aidlc-<runner>`.
//
// Why the engine lives at .antigravity/ instead of .agents/:
//   .agents/ is a shared project customization surface (used by teams for
//   their own skills, rules, hooks, and MCP configs, and by Codex for
//   .agents/skills/). Keeping AI-DLC's engine tree in .antigravity/ isolates
//   framework runtime files from user customizations and lets emit.ts write
//   only aidlc-namespaced files into .agents/.

import type { HarnessManifest } from "../../scripts/manifest-types.ts";
import emit from "./emit.ts";
import onboardingFills from "./onboarding.fills.ts";

const manifest: HarnessManifest = {
  name: "antigravity",
  productName: "Antigravity CLI",
  configNextStep: "run `agy`, then `/aidlc --doctor`",
  hookActivation: {
    recovery:
      "Start `agy` in <folder> and check `/hooks` to confirm the `aidlc` workspace plugin is enabled. " +
      "If it is disabled, run `agy plugin enable aidlc` and restart `agy`, then type <entry>.",
    notRunYet:
      "This is expected before your first Antigravity CLI chat in this folder. If you already started one, " +
      "check `/hooks` in `agy` to confirm the `aidlc` plugin is enabled (or run `agy plugin enable aidlc`), " +
      "restart `agy` in <folder>, and run doctor again.",
    agentStep:
      "Antigravity CLI is not running AI-DLC's `aidlc` workspace plugin in this session. Do not retry and do not ask the " +
      "person to answer again. Show the person this line and end your turn: " +
      '"Run `agy plugin enable aidlc`, quit Antigravity CLI and start `agy` again in <folder>, then type <entry> to carry on."',
  },
  // Antigravity CLI marks every shell command its agent runs with
  // ANTIGRAVITY_AGENT and ANTIGRAVITY_CONVERSATION_ID (measured live on agy 1.5.14).
  hostShell: { env: ["ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID"] },
  // `/clear` (alias `/new`) resets the active conversation context in agy.
  newChatStep: { text: "type /clear, then <entry>" },
  harnessDir: ".antigravity",
  orchestratorSkillPath: ".agents/skills/aidlc/SKILL.md",
  tierFlavor: "antigravity",
  rootIntegrations: [
    {
      path: ".gitattributes",
      policy: "managed-block",
      marker: "gitattributes",
      shared: "union",
    },
    {
      path: ".gitignore",
      policy: "managed-block",
      marker: "gitignore",
      shared: "union",
    },
    {
      path: "AGENTS.md",
      policy: "managed-block",
      marker: "agents",
      shared: "identical",
    },
  ],

  // Core projection into .antigravity/. Skills are emitted into .agents/skills/
  // by emit.ts (skipRunnerGen: true) where Antigravity CLI discovers them.
  coreDirs: [
    { src: "tools", dst: "tools" },
    { src: "aidlc-common", dst: "aidlc-common" },
    { src: "knowledge", dst: "knowledge" },
    { src: "sensors", dst: "sensors" },
    { src: "scopes", dst: "scopes" },
    { src: "agents", dst: "agents" },
    { src: "hooks", dst: "hooks" },
  ],

  harnessFiles: [
    { src: "hooks/aidlc-antigravity-adapter.ts", dst: "hooks/aidlc-antigravity-adapter.ts" },
    { src: "dot-gitignore", dst: ".gitignore", projectRoot: true },
  ],

  // Neutral root AGENTS.md is shared; Antigravity-specific onboarding lands in
  // .antigravity/onboarding.md and is mirrored into .agents/plugins/aidlc/rules/AGENTS.md.
  onboarding: { dst: "AGENTS.md", projectRoot: true, harnessDst: "onboarding.md", fills: onboardingFills },

  rulesRename: null,

  // Skills live in .agents/skills/ via emit.ts; graph compile still runs.
  skipRunnerGen: true,

  emit,

  // Antigravity natively discovers .antigravity-plugin/plugin.json manifests.
  plugin: {
    manifestDir: ".antigravity-plugin",
    kind: "store",
    installRoots: [".agents"],
  },
};

export default manifest;
