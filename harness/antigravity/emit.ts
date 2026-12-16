// harness/antigravity/emit.ts — the Antigravity CLI (`agy`) per-shell emission plugin.
//
// The unified packager copies core/ -> dist/antigravity/.antigravity/ and runs
// graph compile there, then calls this emit() for the .agents/ shell that
// Antigravity CLI natively discovers:
//   - .agents/plugins/aidlc/plugin.json — workspace plugin manifest
//   - .agents/plugins/aidlc/hooks.json — lifecycle hook wiring (SessionStart,
//     PreInvocation, PreToolUse, PostToolUse, Stop) pointing at
//     .antigravity/hooks/aidlc-antigravity-adapter.ts (copy) or
//     `aidlc engine adapter antigravity <target>` (native release).
//   - .agents/plugins/aidlc/rules/AGENTS.md — Antigravity onboarding plus
//     active-memory read pointers (loaded automatically whenever the workspace
//     plugin is active, without colliding with user .agents/rules/ files).
//   - .agents/agents/aidlc-*-agent.md — the 14 persona custom subagents with
//     Antigravity-native frontmatter (`subagent: true`, `mainAgent: false`,
//     no `tier:` / `disallowedTools:`).
//   - .agents/skills/ — the complete skill tree (orchestrator + generated
//     stage/scope runners + standalone core skills).

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { EmitContext } from "../../scripts/manifest-types.ts";
import { absorbReviewerKnowledge, injectDelegatedKnowledgePreflight } from "../../scripts/agent-knowledge.ts";
import { EXTENDED_SUBPROCESS_TIMEOUT_MS } from "../../core/tools/aidlc-runtime-budget.ts";
import { writeMarkdownAgentSurface } from "../../core/tools/aidlc-model-policy.ts";

const HOOK_TIMEOUT_SECONDS = EXTENDED_SUBPROCESS_TIMEOUT_MS / 1000;
const COMPOUND_HOOK_TIMEOUT_SECONDS = HOOK_TIMEOUT_SECONDS * 2;

// PreToolUse matcher covers every Antigravity tool that AI-DLC's guards or
// rule-delivery hook inspect (both CLI and IDE/App tool-name dialects).
const PRE_TOOL_MATCHER =
  "run_command|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|read_file|view_file|grep_search|find_by_name|invoke_subagent";
const POST_TOOL_MATCHER =
  "run_command|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|ask_question|invoke_subagent";

// Antigravity runs each hook command with cwd set to the directory containing
// hooks.json (.agents/plugins/aidlc/), so the copy-channel command reaches the
// engine dir via `../../../.antigravity/hooks/aidlc-antigravity-adapter.ts`.
// The native pass in scripts/package.ts preserves the relative upward prefix as
// `aidlc --project-dir ../../.. engine adapter antigravity <target>`.
function emitHooksJson(harnessDir: string): string {
  const cmd = (target: string): string =>
    `bun ../../../${harnessDir}/hooks/aidlc-antigravity-adapter.ts ${target}`;
  const hooks = {
    aidlc: {
      SessionStart: [
        {
          type: "command",
          command: cmd("session-start"),
          timeout: HOOK_TIMEOUT_SECONDS,
        },
      ],
      PreInvocation: [
        {
          type: "command",
          command: cmd("record-human-turn"),
          timeout: HOOK_TIMEOUT_SECONDS,
        },
      ],
      PreToolUse: [
        {
          matcher: PRE_TOOL_MATCHER,
          hooks: [
            {
              type: "command",
              command: cmd("guard-tool-call"),
              timeout: HOOK_TIMEOUT_SECONDS,
            },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: POST_TOOL_MATCHER,
          hooks: [
            {
              type: "command",
              command: cmd("post-tool"),
              timeout: COMPOUND_HOOK_TIMEOUT_SECONDS,
            },
          ],
        },
      ],
      Stop: [
        {
          type: "command",
          command: cmd("continue-workflow"),
          timeout: COMPOUND_HOOK_TIMEOUT_SECONDS,
        },
      ],
    },
  };
  return `${JSON.stringify(hooks, null, 2)}\n`;
}

function emitPluginJson(): string {
  return `${JSON.stringify({ name: "aidlc" }, null, 2)}\n`;
}

function emitAgentMd(raw: string, srcPath: string): string {
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) throw new Error(`${srcPath}: agent .md has no closed frontmatter block.`);
  const fm = m[1];
  if (!/^tier:\s*\S+\s*$/m.test(fm)) {
    throw new Error(`${srcPath}: agent frontmatter has no tier: line.`);
  }
  const disallowedMatch = fm.match(/^disallowedTools:\s*(.*?)\s*$/m);
  if (disallowedMatch && !/^task$/i.test(disallowedMatch[1].trim())) {
    throw new Error(
      `${srcPath}: antigravity emission cannot project disallowedTools: ${disallowedMatch[1]}.`,
    );
  }
  // Antigravity custom subagent frontmatter: `subagent: true`, `mainAgent: false`
  // so personas are available to `invoke_subagent` without cluttering `/agents`
  // primary agent selection. Model inherits the active session (`/model`).
  return writeMarkdownAgentSurface(raw, {}, {
    removeKeys: ["disallowedTools"],
    afterProjectionLines: ["subagent: true", "mainAgent: false"],
  });
}

function emitPluginRulesMd(onboarding: string): string {
  return `${onboarding.trimEnd()}

## AI-DLC Method (Active Memory)

The AI-DLC method rules live in \`aidlc/.aidlc-engine/active-memory/\` (the engine's copy of the active space's \`aidlc/spaces/<space>/memory/\` files). Read \`aidlc/.aidlc-engine/active-memory/org.md\`, \`aidlc/.aidlc-engine/active-memory/team.md\`, and \`aidlc/.aidlc-engine/active-memory/project.md\` when standing team or project practices apply, and read the matching \`aidlc/.aidlc-engine/active-memory/phases/<phase>.md\` file when working in Ideation, Inception, Construction, or Operation. Edit the source files under \`aidlc/spaces/<space>/memory/\`, never \`aidlc/.aidlc-engine/active-memory/\`.
`;
}

export default function emit(ctx: EmitContext): void {
  const { coreRoot, harnessRoot, distRoot, harnessDir, substituteToken } = ctx;
  const ENGINE_ROOT = join(distRoot, harnessDir);
  const AGENTS_SHELL = join(distRoot, ".agents");
  const PLUGIN_DIR = join(AGENTS_SHELL, "plugins", "aidlc");
  const SKILLS_DST = join(AGENTS_SHELL, "skills");
  const SUBAGENTS_DST = join(AGENTS_SHELL, "agents");

  process.env.AIDLC_HARNESS_DIR = harnessDir;
  process.env.AIDLC_HARNESS_NAME = "antigravity";
  const gen = require(join(ENGINE_ROOT, "tools", "aidlc-runner-gen.ts")) as {
    runnableStages: () => Array<{ slug: string }>;
    renderStageRunner: (node: { slug: string }) => string;
    renderInitRunner: () => string;
    renderComposeRunner: () => string;
    defaultScopeBatch: (
      discovered?: Record<string, { name: string; description: string }>,
    ) => string[];
    discoverScopes: () => Record<string, { name: string; description: string }>;
    renderRunner: (scope: string, description: string) => string;
  };

  function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) out.push(...walk(full));
      else out.push(full);
    }
    return out;
  }

  const onboardingPath = join(ENGINE_ROOT, "onboarding.md");
  const onboarding = readFileSync(onboardingPath, "utf-8").replaceAll(
    `${harnessDir}/skills/`,
    ".agents/skills/",
  );

  const emissions: Array<{ path: string; content: () => string }> = [];

  // Rewrite skills path in .antigravity/onboarding.md and mirror into the
  // auto-discovered workspace plugin's rules/AGENTS.md.
  emissions.push({ path: onboardingPath, content: () => onboarding });
  emissions.push({ path: join(PLUGIN_DIR, "plugin.json"), content: () => emitPluginJson() });
  emissions.push({ path: join(PLUGIN_DIR, "hooks.json"), content: () => emitHooksJson(harnessDir) });
  emissions.push({
    path: join(PLUGIN_DIR, "rules", "AGENTS.md"),
    content: () => emitPluginRulesMd(onboarding),
  });

  // Persona custom subagents in .agents/agents/aidlc-*-agent.md.
  const agentsDir = join(coreRoot, "agents");
  for (const f of readdirSync(agentsDir).filter((x) => x.endsWith(".md")).sort()) {
    emissions.push({
      path: join(SUBAGENTS_DST, f),
      content: () => {
        const agentName = f.replace(/\.md$/, "");
        return substituteToken(
          emitAgentMd(
            injectDelegatedKnowledgePreflight(
              absorbReviewerKnowledge(readFileSync(join(agentsDir, f), "utf-8"), agentName, coreRoot),
              agentName,
              harnessDir,
            ),
            join(agentsDir, f),
          ),
        ).replaceAll(
          "aidlc/spaces/<active-space>/memory/",
          "aidlc/.aidlc-engine/active-memory/",
        );
      },
    });
  }

  // (a) Authored orchestrator skill + annexes.
  for (const f of ["SKILL.md", "question-rendering.md", "composer.md", "tables.md"]) {
    emissions.push({
      path: join(SKILLS_DST, "aidlc", f),
      content: () => substituteToken(readFileSync(join(harnessRoot, "skills", "aidlc", f), "utf-8")),
    });
  }

  // (b) Generated stage runners + init + compose.
  for (const node of gen.runnableStages()) {
    emissions.push({
      path: join(SKILLS_DST, `aidlc-${node.slug}`, "SKILL.md"),
      content: () => gen.renderStageRunner(node),
    });
  }
  emissions.push({
    path: join(SKILLS_DST, "aidlc-init", "SKILL.md"),
    content: () => gen.renderInitRunner(),
  });
  emissions.push({
    path: join(SKILLS_DST, "aidlc-compose", "SKILL.md"),
    content: () => gen.renderComposeRunner(),
  });

  // (c) Default-batch scope runners.
  const scopes = gen.discoverScopes();
  for (const scope of gen.defaultScopeBatch(scopes).filter((s) => s in scopes)) {
    emissions.push({
      path: join(SKILLS_DST, `aidlc-${scope}`, "SKILL.md"),
      content: () => gen.renderRunner(scope, scopes[scope].description),
    });
  }

  // (d) Standalone core skills.
  for (const skill of ["aidlc-session-cost", "aidlc-replay", "aidlc-outcomes-pack", "aidlc-knowledge", "aidlc-issue-report"]) {
    const srcDir = join(coreRoot, "skills", skill);
    if (!existsSync(srcDir)) continue;
    for (const file of walk(srcDir)) {
      const rel = relative(srcDir, file);
      emissions.push({
        path: join(SKILLS_DST, skill, rel),
        content: () => substituteToken(readFileSync(file, "utf-8")),
      });
    }
  }

  // Clean-sweep .agents/ in distRoot so removed runners/personas never linger.
  rmSync(AGENTS_SHELL, { recursive: true, force: true });
  for (const { path, content } of emissions) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content(), "utf-8");
  }
}
