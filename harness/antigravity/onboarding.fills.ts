// harness/antigravity/onboarding.fills.ts — Antigravity CLI (`agy`) onboarding fills.
// The packager fills core/templates/onboarding-harness.md into
// dist/antigravity/.antigravity/onboarding.md (mirrored into
// .agents/plugins/aidlc/rules/AGENTS.md by emit.ts). The root AGENTS.md stays
// neutral, identical to the other sharing harnesses.

import type { OnboardingFills } from "../../scripts/onboarding.ts";

const fills: OnboardingFills = {
  invoke: "/aidlc",
  slots: {
    frontmatter: "",
    title_block: `# AI-DLC on Antigravity CLI

This project uses AI-DLC (AI-Driven Development Life Cycle) for structured development, running on the **Antigravity CLI (\`agy\`) harness**. The engine files live in \`.antigravity/\` and Antigravity's native discovery surfaces (skills, custom subagents, and the \`aidlc\` workspace hook plugin) live in \`.agents/\`. Run \`/aidlc\` followed by a scope or project description to begin. Run \`/aidlc --doctor\` to validate your setup, \`/aidlc --version\` to print the framework version, \`/aidlc --stage <slug>\` to jump to a specific stage, \`/aidlc --phase <name>\` to jump to a phase, \`/aidlc --depth <level>\` to override depth, \`/aidlc --test-strategy <level>\` to override test volume, \`/aidlc --review <class>\` to cap stage reviews (adversarial, advisory, none). Run \`/aidlc compose "<task>"\` to get a plan tailored to that task (works up front, from a scan report via \`--report <path>\`, and mid-workflow to re-shape the pending stages - every proposal stops at an approve/edit/reject gate).`,

    prereq_bullets: `- **Antigravity CLI (\`agy\`)**: Install Antigravity CLI and sign in (\`agy --version\` works on PATH). Antigravity CLI automatically discovers \`.agents/skills/\`, \`.agents/agents/\`, and the \`.agents/plugins/aidlc/\` workspace plugin (hooks and rules).
- **Models and effort**: Select your model and reasoning effort in Antigravity CLI via \`/model\` and \`/effort\` (or \`--model\` and \`--effort\`). Persona subagents inherit your active session model.
- **bun**: Required for the CLI tools and hook scripts (tracking progress, writing the decision log, deciding what runs next). Install via \`curl -fsSL https://bun.sh/install | bash\`. \`bun\` must be on your PATH for the shells Antigravity spawns.
- **Permissions**: The \`aidlc\` \`PreToolUse\` hook pre-approves AI-DLC's own read-only and workflow engine commands so the forwarding loop runs smoothly without prompting on every step; all other shell commands, file writes, and edits follow your Antigravity CLI permission mode (\`default\`, \`accept-edits\`, \`auto\`, or \`plan\`).`,

    prereq_bullets_tail: "",

    agents_note: `On Antigravity CLI each expert role is a custom subagent in \`.agents/agents/aidlc-*-agent.md\` (invoked via \`invoke_subagent\`). They ship with \`subagent: true\` and \`mainAgent: false\`, and inherit your session model from \`/model\`.`,

    structure_extra: `- \`.agents/skills/\` — \`/aidlc\` orchestrator, stage/scope runners, and session skills
- \`.agents/agents/\` — 14 domain-expert and reviewer custom subagents
- \`.agents/plugins/aidlc/\` — workspace plugin bundling lifecycle hooks (\`hooks.json\`) and native onboarding rules (\`rules/AGENTS.md\`)`,

    sections_before_resumption: `## What's different on this harness

This is the same AI-DLC core that ships to every harness: the same ordered steps, the same approval gates, and the same written record of what was decided, rendered onto Antigravity CLI (\`agy\`). On Antigravity CLI:

- Approval gates and structured questions render natively through Antigravity's **\`ask_question\`** interactive picker (with built-in numbering and an \`Other\` option); the questions FILE with \`[Answer]:\` tags remains the source of truth.
- Hooks run from the auto-discovered workspace plugin **\`.agents/plugins/aidlc/hooks.json\`** through the adapter (\`.antigravity/hooks/aidlc-antigravity-adapter.ts\`): \`PreToolUse\` enforces state-transition, reviewer read-scope, review-freeze, and plan-approval guards via hard \`deny\` and injects stage rules into \`invoke_subagent\` prompts via \`overwrite\`; \`PreInvocation\` records human turns; \`PostToolUse\` runs audit logging, sensors, and stage-graph rebuilds; \`Stop\` enforces the forwarding loop via \`{"decision": "continue"}\`.
- Keeping AI-DLC's hooks and rules inside \`.agents/plugins/aidlc/\` leaves your project's own \`.agents/hooks.json\` and \`.agents/rules/\` untouched.
- Subagent identity on hook payloads is tracked by the adapter's spawn ledger so reviewer read-scope enforcement applies to delegated reviewers.
- Construction swarm runs as parallel **\`invoke_subagent\`** fan-out (\`AIDLC_USE_SWARM=1\` is a loud no-op).
- A workflow's \`aidlc/\` workspace tree is harness-neutral: a project can move between harness installs cleanly.

The Antigravity CLI guide (install, what differs, verification) is https://awslabs.github.io/aidlc-workflows/guide/harnesses/antigravity/.
`,

    sections_after_resumption: "",
  },
};

export default fills;
