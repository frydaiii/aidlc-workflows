#!/usr/bin/env bun
// aidlc-antigravity-adapter.ts — the Antigravity CLI (`agy`) hook shim
// (AUTHORED shell file; the aidlc-*.ts hook bodies beside it are PACKAGED
// core, byte-shared with every other harness).
//
// Antigravity CLI hook payloads (verified live on agy 1.5.14) use camelCase
// protojson keys and run each command with cwd set to the directory holding
// hooks.json (.agents/plugins/aidlc/), while the payload carries the workspace
// path in `cwd` and `workspacePaths`:
//   1. SessionStart: emits `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}`
//      when aidlc-session-start returns additionalContext, and reconciles a
//      prior session via the heartbeat file (Antigravity has no SessionEnd event).
//   2. PreInvocation: fires before every model call in a turn with
//      `invocationNum` (0 on the first model call after a user message, >0 on
//      tool-result continuations) and `lastUserInput`. When `invocationNum === 0`
//      (deduplicated per conversationId + initialNumSteps), forwards
//      `lastUserInput` as `UserPromptSubmit` to aidlc-record-human-turn.
//   3. PreToolUse: maps Antigravity tool names & args to Claude-shaped inputs
//      (run_command -> Bash, write_file/write_to_file -> Write,
//      edit_file/replace_file_content/multi_replace_file_content -> Edit,
//      read_file/view_file -> Read, grep_search -> Grep, find_by_name -> Glob,
//      invoke_subagent -> Task), runs the four core guards in-process, and runs
//      aidlc-deliver-stage-rules on invoke_subagent.
//      Output contract: decision is REQUIRED (empty {} blocks in agy 1.5.14!):
//        - guard refusal (exit 2) -> {"decision":"deny","reason":"..."}
//        - deliver-stage-rules prompt rewrite -> {"decision":"allow","overwrite":{"Prompt":"..."}}
//        - safe plain AI-DLC engine command -> {"decision":"allow"}
//        - everything else -> {"decision":"ask"} (defers to agy's own permissions)
//   4. PostToolUse: routes file writes/edits to aidlc-write-audit-log +
//      aidlc-sensor-runner, shell runs to aidlc-rebuild-stage-graph,
//      invoke_subagent completions to aidlc-log-subagent (SubagentStop) +
//      ledger cleanup, and successful ask_question calls to
//      aidlc-record-human-turn. Always outputs `{}`.
//   5. Stop: maps `continuationActive` -> `stop_hook_active`, skips on terminal
//      non-normal stops (USER_CANCELED, ERROR, MAX_INVOCATIONS, etc.), and
//      translates core's `{"decision":"block","reason":"..."}` into
//      Antigravity's `{"decision":"continue","reason":"..."}`.
//
// Usage (wired in .agents/plugins/aidlc/hooks.json):
//   Copy channel:   bun ../../../.antigravity/hooks/aidlc-antigravity-adapter.ts <target>
//   Native release: aidlc engine adapter antigravity <target>
// where <target> ∈ session-start | record-human-turn | guard-tool-call |
//                  post-tool | continue-workflow

import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  recordPreWorkflowHeartbeat,
  runHookHere,
  sessionsDir,
  stateFilePath,
} from "../tools/aidlc-lib.ts";
import { bunLaunchFlags, withoutBunLaunchOptions } from "../tools/aidlc-runtime-paths.ts";

const HOOKS_DIR = dirname(fileURLToPath(import.meta.url));

interface AntigravityToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

interface AntigravityHookInput {
  hookEventName?: string;
  conversationId?: string;
  cwd?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  lastUserInput?: string;
  invocationNum?: number;
  initialNumSteps?: number;
  stepIdx?: number;
  toolCall?: AntigravityToolCall;
  error?: string;
  executionNum?: number;
  terminationReason?: string;
  fullyIdle?: boolean;
  continuationActive?: boolean;
}

const NON_CONTINUABLE_STOP_REASONS = new Set([
  "USER_CANCELED",
  "ERROR",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
  "TERMINAL_CUSTOM_HOOK",
  "INJECTED_RESPONSE",
]);

function firstString(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.length > 0) return v;
  }
  return "";
}

/**
 * Map an Antigravity tool call to the Claude-shaped { tool_name, tool_input }
 * pair consumed by the shared core hooks.
 */
export function mapToolCall(toolCall: AntigravityToolCall | undefined): {
  toolName: string;
  toolInput: Record<string, unknown>;
} {
  const rawName = toolCall?.name ?? "";
  const args = toolCall?.args && typeof toolCall.args === "object" ? toolCall.args : {};

  switch (rawName) {
    case "run_command":
      return {
        toolName: "Bash",
        toolInput: {
          command: firstString(args.CommandLine, args.command),
        },
      };
    case "write_file":
    case "write_to_file":
      return {
        toolName: "Write",
        toolInput: {
          file_path: firstString(args.Path, args.TargetFile, args.file_path, args.path),
          content: firstString(args.Content, args.CodeContent, args.content),
        },
      };
    case "edit_file":
    case "replace_file_content":
    case "multi_replace_file_content":
      return {
        toolName: "Edit",
        toolInput: {
          file_path: firstString(args.Path, args.TargetFile, args.file_path, args.path),
          old_string: firstString(args.Target, args.TargetContent, args.old_string),
          new_string: firstString(args.Replacement, args.ReplacementContent, args.new_string),
        },
      };
    case "read_file":
    case "view_file":
      return {
        toolName: "Read",
        toolInput: {
          file_path: firstString(args.Path, args.AbsolutePath, args.file_path, args.path),
        },
      };
    case "grep_search":
      return {
        toolName: "Grep",
        toolInput: {
          path: firstString(args.SearchPath, args.path),
          pattern: firstString(args.Query, args.pattern),
        },
      };
    case "find_by_name":
      return {
        toolName: "Glob",
        toolInput: {
          path: firstString(args.SearchDirectory, args.path),
          pattern: firstString(args.Pattern, args.pattern),
        },
      };
    case "invoke_subagent":
      return {
        toolName: "Task",
        toolInput: {
          subagent_type: firstString(args.TypeName, args.subagent_type),
          prompt: firstString(args.Prompt, args.prompt),
          description: firstString(args.Role, args.description),
        },
      };
    default:
      return { toolName: rawName, toolInput: { ...args } };
  }
}

/**
 * Strictly recognize plain, unchained AI-DLC engine commands safe to
 * auto-approve via PreToolUse `decision: "allow"` so the forwarding loop is
 * not interrupted on every engine step. Rejects any shell metacharacters,
 * command substitution, pipes, redirects, or path traversal.
 */
export function isPlainAidlcEngineCommand(command: string): boolean {
  const trimmed = withoutBunLaunchOptions(command).trim();
  if (!trimmed || /[\r\n;&|`$<>()\\]/.test(trimmed)) return false;
  if (/(?:^|\s)\.\.(?:\/|$)/.test(trimmed)) return false;
  if (/^aidlc\s+engine\s+[a-z][a-z0-9-]*(?:\s|$)/.test(trimmed)) {
    // Host-only hook/adapter routes and destructive/config-mutating commands
    // keep Antigravity's normal prompt.
    if (/^aidlc\s+engine\s+(?:hook|adapter|statusline)\b/.test(trimmed)) return false;
    return true;
  }
  if (/^bun\s+\.antigravity\/tools\/aidlc\.ts\s+engine\s+[a-z][a-z0-9-]*(?:\s|$)/.test(trimmed)) {
    if (/^bun\s+\.antigravity\/tools\/aidlc\.ts\s+engine\s+(?:hook|adapter|statusline)\b/.test(trimmed)) {
      return false;
    }
    return true;
  }
  return false;
}

function resolveProjectRoot(agy: AntigravityHookInput): string {
  const explicit = process.env.AIDLC_PROJECT_DIR?.trim();
  if (explicit) return isAbsolute(explicit) ? explicit : resolve(process.cwd(), explicit);
  if (typeof agy.cwd === "string" && agy.cwd.trim()) {
    return isAbsolute(agy.cwd) ? agy.cwd : resolve(process.cwd(), agy.cwd);
  }
  const ws = Array.isArray(agy.workspacePaths) ? agy.workspacePaths[0] : undefined;
  if (typeof ws === "string" && ws.trim()) {
    return isAbsolute(ws) ? ws : resolve(process.cwd(), ws);
  }
  // When running from <project>/.antigravity/hooks, two levels up is the project root.
  if (basename(HOOKS_DIR) === "hooks" && basename(dirname(HOOKS_DIR)) === ".antigravity") {
    return dirname(dirname(HOOKS_DIR));
  }
  return process.cwd();
}

export async function run(
  target: string,
  input: string,
  _extraArgs: string[] = [],
): Promise<number> {
  let agy: AntigravityHookInput = {};
  if (input.trim().length > 0) {
    try {
      agy = JSON.parse(input) as AntigravityHookInput;
    } catch {
      if (target === "guard-tool-call") {
        process.stdout.write(
          `${JSON.stringify({
            decision: "deny",
            reason:
              "AIDLC could not read this tool call's hook input, so its safety checks could not run and the call was stopped. Retry it once; if it stops again, restart Antigravity CLI.",
          })}\n`,
        );
      } else {
        process.stdout.write("{}\n");
      }
      return 0;
    }
  }

  const projectDir = resolveProjectRoot(agy);
  const sessionId = agy.conversationId ?? "";
  const projectPins: Record<string, string> = {
    AIDLC_PROJECT_DIR: projectDir,
    CLAUDE_PROJECT_DIR: projectDir,
    AIDLC_HARNESS_DIR: ".antigravity",
    AIDLC_HARNESS_NAME: "antigravity",
  };
  const projectEnv = { ...process.env, ...projectPins };

  function runCore(hookFile: string, stdinText: string): { stdout: string; stderr: string; code: number } {
    const executable = process.env.AIDLC_COMPILED_EXECUTABLE;
    const hook = hookFile.replace(/^aidlc-|\.ts$/g, "");
    const authorityToken = hook === "record-human-turn" ? randomUUID() : "";
    const command = executable
      ? authorityToken
        ? [executable, "--internal-aidlc-record-human-turn", join(HOOKS_DIR, hookFile)]
        : [executable, "engine", "hook", hook]
      : authorityToken
        ? [
            process.execPath,
            ...bunLaunchFlags(),
            join(HOOKS_DIR, "..", "tools", "aidlc.ts"),
            "--internal-aidlc-record-human-turn",
            join(HOOKS_DIR, hookFile),
          ]
        : [process.execPath, ...bunLaunchFlags(), join(HOOKS_DIR, hookFile)];
    const r = Bun.spawnSync(command, {
      stdin: Buffer.from(stdinText, "utf-8"),
      stdout: "pipe",
      stderr: "pipe",
      cwd: projectDir,
      env: authorityToken
        ? { ...projectEnv, AIDLC_INTERNAL_HUMAN_TURN_TOKEN: authorityToken }
        : projectEnv,
    });
    return {
      stdout: r.stdout?.toString() ?? "",
      stderr: r.stderr?.toString() ?? "",
      code: r.exitCode ?? 0,
    };
  }

  async function runCoreHere(
    hookFile: string,
    stdinText: string,
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    return (await runHookHere(join(HOOKS_DIR, hookFile), stdinText, projectPins)) ??
      runCore(hookFile, stdinText);
  }

  // --- Subagent-identity ledger & human-turn deduplication ------------------
  const LEDGER_TTL_MS = 30 * 60 * 1000;
  const LEDGER_DIR = join(sessionsDir(projectDir), "antigravity-subagents");
  const ledgerPrefix = "spawn-";

  interface SubagentRecord {
    agent: string;
    parent: string;
    task: string;
  }

  function digest(value: string): string {
    return createHash("sha256").update(value).digest("hex").slice(0, 16);
  }

  function touchMarker(path: string): void {
    const now = new Date();
    try {
      utimesSync(path, now, now);
    } catch {
      mkdirSync(LEDGER_DIR, { recursive: true });
      writeFileSync(path, "", "utf-8");
    }
  }

  function mainMarkerPath(conversation: string): string {
    return join(LEDGER_DIR, `main-${digest(conversation)}.marker`);
  }

  function turnMarkerPath(conversation: string, initialNumSteps: number): string {
    return join(LEDGER_DIR, `turn-${digest(conversation)}-${initialNumSteps}.marker`);
  }

  function spawnRecordPath(parent: string, task: string): string {
    return join(LEDGER_DIR, `${ledgerPrefix}${digest(parent)}-${digest(task)}.json`);
  }

  function registerMain(conversation: string): void {
    if (!conversation) return;
    try {
      touchMarker(mainMarkerPath(conversation));
    } catch {
      // best-effort
    }
  }

  function isKnownMain(conversation: string): boolean {
    if (!conversation) return false;
    try {
      return statSync(mainMarkerPath(conversation)).isFile();
    } catch {
      return false;
    }
  }

  function readSpawnRecord(path: string): SubagentRecord | null {
    try {
      if (Date.now() - statSync(path).mtimeMs > LEDGER_TTL_MS) {
        rmSync(path, { force: true });
        return null;
      }
      const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<SubagentRecord>;
      if (!parsed.agent || !parsed.parent || !parsed.task) return null;
      return parsed as SubagentRecord;
    } catch {
      return null;
    }
  }

  function recordSpawn(agentType: string, taskId: string): void {
    if (!sessionId || !taskId || !agentType) return;
    registerMain(sessionId);
    const dest = spawnRecordPath(sessionId, taskId);
    const tmp = `${dest}.${process.pid}.tmp`;
    try {
      mkdirSync(LEDGER_DIR, { recursive: true });
      writeFileSync(tmp, JSON.stringify({ agent: agentType, parent: sessionId, task: taskId }), "utf-8");
      renameSync(tmp, dest);
    } catch {
      rmSync(tmp, { force: true });
    }
  }

  function clearSpawn(taskId: string): string {
    if (!sessionId) return "";
    if (taskId) {
      const path = spawnRecordPath(sessionId, taskId);
      const record = readSpawnRecord(path);
      rmSync(path, { force: true });
      return record?.agent ?? "";
    }
    return "";
  }

  function activeSubagent(): string {
    if (!sessionId || isKnownMain(sessionId)) return "";
    let entries: string[];
    try {
      entries = readdirSync(LEDGER_DIR).filter((n) => n.startsWith(ledgerPrefix) && n.endsWith(".json"));
    } catch {
      return "";
    }
    const live: SubagentRecord[] = [];
    for (const name of entries) {
      const rec = readSpawnRecord(join(LEDGER_DIR, name));
      if (rec && rec.parent !== sessionId) live.push(rec);
    }
    if (live.length === 0) return "";
    const uniqueAgents = [...new Set(live.map((r) => r.agent))];
    return uniqueAgents.length === 1 ? uniqueAgents[0] : "";
  }

  // --- SessionStart heartbeat reconciliation (Antigravity has no SessionEnd) ---
  function reconcilePriorSession(): void {
    if (!sessionId) return;
    const heartbeat = join(sessionsDir(projectDir), ".antigravity-active-session.json");
    try {
      if (existsSync(heartbeat)) {
        const prior = JSON.parse(readFileSync(heartbeat, "utf-8")) as { sessionId?: string };
        if (prior.sessionId && prior.sessionId !== sessionId && existsSync(stateFilePath(projectDir))) {
          runCore(
            "aidlc-session-end.ts",
            JSON.stringify({
              hook_event_name: "SessionEnd",
              session_id: prior.sessionId,
              cwd: projectDir,
              reason: "inferred_next_session",
            }),
          );
        }
      }
      mkdirSync(dirname(heartbeat), { recursive: true });
      writeFileSync(heartbeat, JSON.stringify({ sessionId, startedAt: new Date().toISOString() }), "utf-8");
    } catch {
      // best-effort reconciliation must never block SessionStart
    }
  }

  // --- Target dispatch ------------------------------------------------------

  if (target === "session-start") {
    registerMain(sessionId);
    reconcilePriorSession();
    try {
      recordPreWorkflowHeartbeat(projectDir, "antigravity-session-start");
    } catch {
      // best-effort
    }
    const payload = JSON.stringify({
      hook_event_name: "SessionStart",
      session_id: sessionId,
      cwd: projectDir,
      source: "startup",
      ...(agy.transcriptPath ? { transcript_path: agy.transcriptPath } : {}),
    });
    const res = runCore("aidlc-session-start.ts", payload);
    let additionalContext = "";
    try {
      const parsed = JSON.parse(res.stdout) as { additionalContext?: string };
      if (typeof parsed.additionalContext === "string" && parsed.additionalContext.trim()) {
        additionalContext = parsed.additionalContext;
      }
    } catch {
      // no structured context
    }
    if (additionalContext) {
      process.stdout.write(
        `${JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: additionalContext,
              },
            },
          ],
        })}\n`,
      );
    } else {
      process.stdout.write("{}\n");
    }
    return 0;
  }

  if (target === "record-human-turn") {
    // PreInvocation fires before every model call in a turn; invocationNum === 0
    // is the start of a new user turn. Skip tool-result continuations (>0) and
    // skip subagent turns so delegated briefs never mint human presence.
    const invocationNum = typeof agy.invocationNum === "number" ? agy.invocationNum : 0;
    const initialNumSteps = typeof agy.initialNumSteps === "number" ? agy.initialNumSteps : 0;
    const prompt = typeof agy.lastUserInput === "string" ? agy.lastUserInput : "";
    if (invocationNum === 0 && prompt.length > 0 && activeSubagent() === "") {
      registerMain(sessionId);
      let alreadyRecorded = false;
      if (sessionId) {
        const marker = turnMarkerPath(sessionId, initialNumSteps);
        if (existsSync(marker)) {
          alreadyRecorded = true;
        } else {
          try {
            touchMarker(marker);
          } catch {
            // best-effort dedup
          }
        }
      }
      if (!alreadyRecorded) {
        const payload = JSON.stringify({
          hook_event_name: "UserPromptSubmit",
          session_id: sessionId,
          cwd: projectDir,
          prompt,
          ...(agy.transcriptPath ? { transcript_path: agy.transcriptPath } : {}),
        });
        runCore("aidlc-record-human-turn.ts", payload);
      }
    }
    process.stdout.write("{}\n");
    return 0;
  }

  if (target === "guard-tool-call") {
    try {
      recordPreWorkflowHeartbeat(projectDir, "antigravity-guard-tool-call");
    } catch {
      // best-effort
    }
    const { toolName, toolInput } = mapToolCall(agy.toolCall);
    const agent = activeSubagent();
    const basePayload = {
      hook_event_name: "PreToolUse",
      session_id: sessionId,
      cwd: projectDir,
      tool_name: toolName,
      tool_input: toolInput,
      ...(agy.toolCall?.id ? { tool_use_id: agy.toolCall.id } : {}),
      ...(agy.transcriptPath ? { transcript_path: agy.transcriptPath } : {}),
      ...(agent ? { agent_type: agent } : {}),
    };
    const serialized = JSON.stringify(basePayload);

    const guards = [
      "aidlc-state-transition-guard.ts",
      "aidlc-reviewer-scope.ts",
      "aidlc-review-freeze.ts",
      "aidlc-plan-approval-guard.ts",
    ];
    for (const guard of guards) {
      const res = await runCoreHere(guard, serialized);
      if (res.code === 2) {
        const reason = res.stderr.trim() || res.stdout.trim() || "Blocked by AI-DLC guard.";
        process.stdout.write(`${JSON.stringify({ decision: "deny", reason })}\n`);
        return 0;
      }
    }

    if (toolName === "Task") {
      const subagentType = firstString(toolInput.subagent_type);
      const deliver = await runCoreHere("aidlc-deliver-stage-rules.ts", serialized);
      if (deliver.code === 2) {
        const reason = deliver.stderr.trim() || deliver.stdout.trim() || "Blocked by AI-DLC stage-rule delivery.";
        process.stdout.write(`${JSON.stringify({ decision: "deny", reason })}\n`);
        return 0;
      }
      if (subagentType) {
        recordSpawn(subagentType, agy.toolCall?.id ?? `step-${agy.stepIdx ?? 0}`);
        runCore(
          "aidlc-log-subagent.ts",
          JSON.stringify({
            hook_event_name: "SubagentStart",
            agent_type: subagentType,
            session_id: sessionId,
            cwd: projectDir,
          }),
        );
      }
      try {
        const parsed = JSON.parse(deliver.stdout) as {
          hookSpecificOutput?: { updatedInput?: { prompt?: string } };
        };
        const updatedPrompt = parsed.hookSpecificOutput?.updatedInput?.prompt;
        if (typeof updatedPrompt === "string" && updatedPrompt.length > 0) {
          process.stdout.write(
            `${JSON.stringify({
              decision: "allow",
              overwrite: { Prompt: updatedPrompt },
            })}\n`,
          );
          return 0;
        }
      } catch {
        // no rewrite output
      }
      process.stdout.write(`${JSON.stringify({ decision: "ask" })}\n`);
      return 0;
    }

    if (toolName === "Bash" && isPlainAidlcEngineCommand(firstString(toolInput.command))) {
      process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
      return 0;
    }

    process.stdout.write(`${JSON.stringify({ decision: "ask" })}\n`);
    return 0;
  }

  if (target === "post-tool") {
    const rawName = agy.toolCall?.name ?? "";
    const { toolName, toolInput } = mapToolCall(agy.toolCall);
    const failed = typeof agy.error === "string" && agy.error.trim().length > 0;
    const basePayload = JSON.stringify({
      hook_event_name: "PostToolUse",
      session_id: sessionId,
      cwd: projectDir,
      tool_name: toolName,
      tool_input: toolInput,
      ...(agy.toolCall?.id ? { tool_use_id: agy.toolCall.id } : {}),
      ...(agy.transcriptPath ? { transcript_path: agy.transcriptPath } : {}),
    });

    if (!failed && (toolName === "Write" || toolName === "Edit")) {
      runCore("aidlc-write-audit-log.ts", basePayload);
      runCore("aidlc-sensor-runner.ts", basePayload);
    } else if (!failed && toolName === "Bash") {
      runCore("aidlc-rebuild-stage-graph.ts", basePayload);
    } else if (toolName === "Task") {
      const subagentType =
        clearSpawn(agy.toolCall?.id ?? `step-${agy.stepIdx ?? 0}`) ||
        firstString(toolInput.subagent_type);
      if (subagentType) {
        runCore(
          "aidlc-log-subagent.ts",
          JSON.stringify({
            hook_event_name: "SubagentStop",
            agent_type: subagentType,
            session_id: sessionId,
            cwd: projectDir,
          }),
        );
      }
    } else if (!failed && rawName === "ask_question") {
      // A completed ask_question interaction confirms human presence at the gate.
      runCore(
        "aidlc-record-human-turn.ts",
        JSON.stringify({
          hook_event_name: "UserPromptSubmit",
          session_id: sessionId,
          cwd: projectDir,
          prompt: agy.lastUserInput || "[ask_question answered]",
          ...(agy.transcriptPath ? { transcript_path: agy.transcriptPath } : {}),
        }),
      );
    }
    process.stdout.write("{}\n");
    return 0;
  }

  if (target === "continue-workflow") {
    const reason = agy.terminationReason ?? "";
    if (NON_CONTINUABLE_STOP_REASONS.has(reason)) {
      process.stdout.write("{}\n");
      return 0;
    }
    const payload = JSON.stringify({
      hook_event_name: "Stop",
      session_id: sessionId,
      cwd: projectDir,
      stop_hook_active: agy.continuationActive === true,
      ...(agy.transcriptPath ? { transcript_path: agy.transcriptPath } : {}),
    });
    const res = runCore("aidlc-continue-workflow.ts", payload);
    try {
      const parsed = JSON.parse(res.stdout) as { decision?: string; reason?: string };
      if (parsed.decision === "block") {
        process.stdout.write(
          `${JSON.stringify({
            decision: "continue",
            ...(typeof parsed.reason === "string" && parsed.reason ? { reason: parsed.reason } : {}),
          })}\n`,
        );
        return 0;
      }
    } catch {
      // pass through as normal stop
    }
    process.stdout.write("{}\n");
    return 0;
  }

  process.stdout.write("{}\n");
  return 0;
}

if (import.meta.main) {
  const target = process.argv[2] ?? "";
  const extraArgs = process.argv.slice(3);
  const input = process.stdin.isTTY ? "" : await Bun.stdin.text();
  process.exit(await run(target, input, extraArgs));
}
