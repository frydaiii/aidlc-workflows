// t-antigravity-adapter: pipe Antigravity CLI hook payloads through the
// authored adapter (run() export) against a seeded project and assert the
// Claude-shaped conversions and Antigravity response contracts.
//
// covers: hook:aidlc-record-human-turn, hook:aidlc-log-subagent

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isPlainAidlcEngineCommand,
  mapToolCall,
} from "../../dist/antigravity/.antigravity/hooks/aidlc-antigravity-adapter.ts";
import {
  readAuditShardEvents,
} from "../../dist/antigravity/.antigravity/tools/aidlc-lib.ts";
import {
  createTestProject,
  seedAidlcMemory,
  seededRecordDir,
  seedAuditFile,
  seedStateFile,
} from "../harness/fixtures.ts";
import { NATIVE_MULTI_WORKTREE_CASE_TIMEOUT_MS } from "../harness/test-budget.ts";

setDefaultTimeout(NATIVE_MULTI_WORKTREE_CASE_TIMEOUT_MS);

const REPO_ROOT = join(import.meta.dir, "..", "..");
const AGY_DIST = join(REPO_ROOT, "dist", "antigravity", ".antigravity");
const ADAPTER = join(AGY_DIST, "hooks", "aidlc-antigravity-adapter.ts");

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function invokeAdapter(
  projectDir: string,
  target: string,
  payload: Record<string, unknown> | string,
  extraEnv: Record<string, string> = {},
): { status: number; stdout: string; stderr: string } {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  const pluginCwd = join(projectDir, ".agents", "plugins", "aidlc");
  mkdirSync(pluginCwd, { recursive: true });
  const r = spawnSync("bun", [ADAPTER, target], {
    input,
    cwd: pluginCwd,
    encoding: "utf-8",
    env: {
      ...process.env,
      AIDLC_HARNESS_DIR: ".antigravity",
      AIDLC_HARNESS_NAME: "antigravity",
      ...extraEnv,
    },
  });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function seedProject(): string {
  const project = createTestProject();
  scratch.push(project);
  seedAidlcMemory(project);
  seedStateFile(project, "state-initialization-done.md");
  seedAuditFile(project);
  return project;
}

describe("t-antigravity-adapter: unit helpers", () => {
  test("mapToolCall translates Antigravity CLI and IDE tool names/args", () => {
    expect(
      mapToolCall({ name: "run_command", args: { CommandLine: "echo hi" } }),
    ).toEqual({ toolName: "Bash", toolInput: { command: "echo hi" } });

    expect(
      mapToolCall({ name: "write_file", args: { Path: "/p/a.ts", Content: "x" } }),
    ).toEqual({ toolName: "Write", toolInput: { file_path: "/p/a.ts", content: "x" } });

    expect(
      mapToolCall({ name: "edit_file", args: { Path: "/p/a.ts", Target: "a", Replacement: "b" } }),
    ).toEqual({
      toolName: "Edit",
      toolInput: { file_path: "/p/a.ts", old_string: "a", new_string: "b" },
    });

    expect(
      mapToolCall({ name: "read_file", args: { Path: "/p/a.ts" } }),
    ).toEqual({ toolName: "Read", toolInput: { file_path: "/p/a.ts" } });

    expect(
      mapToolCall({
        name: "invoke_subagent",
        args: { TypeName: "aidlc-developer-agent", Role: "Developer", Prompt: "Build unit" },
      }),
    ).toEqual({
      toolName: "Task",
      toolInput: {
        subagent_type: "aidlc-developer-agent",
        prompt: "Build unit",
        description: "Developer",
      },
    });
  });

  test("isPlainAidlcEngineCommand accepts only plain unchained engine commands", () => {
    expect(isPlainAidlcEngineCommand("aidlc engine orchestrate next")).toBe(true);
    expect(isPlainAidlcEngineCommand("bun .antigravity/tools/aidlc.ts engine status")).toBe(true);
    expect(isPlainAidlcEngineCommand("bun --config=.antigravity/tools/aidlc-bunfig.toml --no-env-file .antigravity/tools/aidlc.ts engine status")).toBe(true);
    expect(isPlainAidlcEngineCommand("aidlc engine orchestrate next && rm -rf /")).toBe(false);
    expect(isPlainAidlcEngineCommand("aidlc engine orchestrate next $(whoami)")).toBe(false);
    expect(isPlainAidlcEngineCommand("aidlc engine hook record-human-turn")).toBe(false);
    expect(isPlainAidlcEngineCommand("aidlc engine adapter antigravity guard-tool-call")).toBe(false);
    expect(isPlainAidlcEngineCommand("bun .antigravity/tools/aidlc.ts engine status ../outside")).toBe(false);
    expect(isPlainAidlcEngineCommand("rm -rf .")).toBe(false);
  });
});

describe("t-antigravity-adapter: live hook contracts", () => {
  test("session-start resolves project from payload cwd and injects systemMessage", () => {
    const project = seedProject();
    const res = invokeAdapter(project, "session-start", {
      hookEventName: "SessionStart",
      conversationId: "conv-session-1",
      cwd: project,
      workspacePaths: [project],
      modelName: "gemini-4-neon-high",
      lastUserInput: "/aidlc --status",
    });
    expect(res.status).toBe(0);
    const out = JSON.parse(res.stdout) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    expect(Array.isArray(out.injectSteps)).toBe(true);
    expect(out.injectSteps?.[0]?.systemMessage?.systemMessage).toContain("AI-DLC");
  });

  test("PreInvocation records HUMAN_TURN once at invocationNum 0 and skips invocationNum > 0", () => {
    const project = seedProject();

    const first = invokeAdapter(project, "record-human-turn", {
      hookEventName: "PreInvocation",
      conversationId: "conv-turn-1",
      cwd: project,
      workspacePaths: [project],
      invocationNum: 0,
      initialNumSteps: 1,
      lastUserInput: "Approve",
    });
    expect(first.status).toBe(0);
    expect(JSON.parse(first.stdout)).toEqual({});

    // Tool-result continuation inside the same turn (invocationNum: 1) must not mint again.
    const second = invokeAdapter(project, "record-human-turn", {
      hookEventName: "PreInvocation",
      conversationId: "conv-turn-1",
      cwd: project,
      workspacePaths: [project],
      invocationNum: 1,
      initialNumSteps: 3,
      lastUserInput: "Approve",
    });
    expect(second.status).toBe(0);

    // Duplicate delivery for the same (conversationId, initialNumSteps) must not mint twice.
    const dup = invokeAdapter(project, "record-human-turn", {
      hookEventName: "PreInvocation",
      conversationId: "conv-turn-1",
      cwd: project,
      workspacePaths: [project],
      invocationNum: 0,
      initialNumSteps: 1,
      lastUserInput: "Approve",
    });
    expect(dup.status).toBe(0);

    const events = readAuditShardEvents(project);
    const humanTurns = events.filter((e) => e.event === "HUMAN_TURN");
    expect(humanTurns.length).toBe(1);
  });

  test("PreToolUse tracks subagent spawns, denies delegated lifecycle mutations, allows plain engine commands, asks for others", () => {
    const project = seedProject();

    // Register main conversation and dispatch a subagent.
    const spawn = invokeAdapter(project, "guard-tool-call", {
      hookEventName: "PreToolUse",
      conversationId: "conv-main-1",
      cwd: project,
      workspacePaths: [project],
      stepIdx: 1,
      toolCall: {
        id: "call_spawn_1",
        name: "invoke_subagent",
        args: {
          TypeName: "aidlc-developer-agent",
          Role: "Developer",
          Prompt: "Implement unit 1",
        },
      },
    });
    expect(spawn.status).toBe(0);
    const spawnOut = JSON.parse(spawn.stdout) as {
      decision: string;
      overwrite?: { Prompt?: string };
    };
    expect(spawnOut.decision).toBe("allow");
    expect(spawnOut.overwrite?.Prompt).toContain("Implement unit 1");
    expect(
      readAuditShardEvents(project).some((e) => e.event === "SUBAGENT_DISPATCHED"),
    ).toBe(true);

    // A tool call from the subagent's own conversation trying to run a
    // conductor-only lifecycle command must be denied via Antigravity's JSON contract.
    const blocked = invokeAdapter(project, "guard-tool-call", {
      hookEventName: "PreToolUse",
      conversationId: "conv-subagent-1",
      cwd: project,
      workspacePaths: [project],
      stepIdx: 2,
      toolCall: {
        id: "call_1",
        name: "run_command",
        args: { CommandLine: "bun .antigravity/tools/aidlc-orchestrate.ts report --stage requirements-analysis --result approved" },
      },
    });
    expect(blocked.status).toBe(0);
    const blockedOut = JSON.parse(blocked.stdout) as { decision: string; reason?: string };
    expect(blockedOut.decision).toBe("deny");
    expect(blockedOut.reason).toBeTruthy();

    // Complete the subagent spawn and verify SUBAGENT_COMPLETED is logged.
    const doneSpawn = invokeAdapter(project, "post-tool", {
      hookEventName: "PostToolUse",
      conversationId: "conv-main-1",
      cwd: project,
      workspacePaths: [project],
      stepIdx: 1,
      error: "",
      toolCall: {
        id: "call_spawn_1",
        name: "invoke_subagent",
        args: { TypeName: "aidlc-developer-agent" },
      },
    });
    expect(doneSpawn.status).toBe(0);
    expect(
      readAuditShardEvents(project).some((e) => e.event === "SUBAGENT_COMPLETED"),
    ).toBe(true);

    // Main conversation plain AI-DLC engine command is auto-allowed.
    const engineAllowed = invokeAdapter(project, "guard-tool-call", {
      hookEventName: "PreToolUse",
      conversationId: "conv-main-1",
      cwd: project,
      workspacePaths: [project],
      stepIdx: 3,
      toolCall: {
        id: "call_2",
        name: "run_command",
        args: { CommandLine: "aidlc engine orchestrate next" },
      },
    });
    expect(engineAllowed.status).toBe(0);
    expect(JSON.parse(engineAllowed.stdout)).toEqual({ decision: "allow" });

    // Ordinary shell command defers to Antigravity's own permission system.
    const ordinary = invokeAdapter(project, "guard-tool-call", {
      hookEventName: "PreToolUse",
      conversationId: "conv-main-1",
      cwd: project,
      workspacePaths: [project],
      stepIdx: 4,
      toolCall: {
        id: "call_3",
        name: "run_command",
        args: { CommandLine: "git status" },
      },
    });
    expect(ordinary.status).toBe(0);
    expect(JSON.parse(ordinary.stdout)).toEqual({ decision: "ask" });

    const malformed = invokeAdapter(project, "guard-tool-call", "{not-json");
    expect(malformed.status).toBe(0);
    expect((JSON.parse(malformed.stdout) as { decision: string }).decision).toBe("deny");
  });

  test("PostToolUse audits write_file and mints HUMAN_TURN on ask_question", () => {
    const project = seedProject();
    const artifactPath = join(seededRecordDir(project), "inception", "requirements.md");
    mkdirSync(join(seededRecordDir(project), "inception"), { recursive: true });
    writeFileSync(artifactPath, "# Requirements\n", "utf-8");

    const writeRes = invokeAdapter(project, "post-tool", {
      hookEventName: "PostToolUse",
      conversationId: "conv-post-1",
      cwd: project,
      workspacePaths: [project],
      stepIdx: 5,
      error: "",
      toolCall: {
        id: "call_w",
        name: "write_file",
        args: { Path: artifactPath, Content: "# Requirements\n" },
      },
    });
    expect(writeRes.status).toBe(0);
    expect(JSON.parse(writeRes.stdout)).toEqual({});

    const askRes = invokeAdapter(project, "post-tool", {
      hookEventName: "PostToolUse",
      conversationId: "conv-post-1",
      cwd: project,
      workspacePaths: [project],
      stepIdx: 6,
      error: "",
      lastUserInput: "Approve",
      toolCall: {
        id: "call_q",
        name: "ask_question",
        args: { questions: [{ question: "Approve?", options: ["Approve", "Request Changes"] }] },
      },
    });
    expect(askRes.status).toBe(0);
    expect(JSON.parse(askRes.stdout)).toEqual({});

    const events = readAuditShardEvents(project);
    expect(events.some((e) => e.event === "ARTIFACT_CREATED" || e.event === "ARTIFACT_UPDATED")).toBe(true);
    expect(events.some((e) => e.event === "HUMAN_TURN")).toBe(true);
  });

  test("Stop skips USER_CANCELED and returns valid JSON on normal stop", () => {
    const project = seedProject();
    const canceled = invokeAdapter(project, "continue-workflow", {
      hookEventName: "Stop",
      conversationId: "conv-stop-1",
      cwd: project,
      workspacePaths: [project],
      executionNum: 0,
      terminationReason: "USER_CANCELED",
      continuationActive: false,
      fullyIdle: true,
    });
    expect(canceled.status).toBe(0);
    expect(JSON.parse(canceled.stdout)).toEqual({});
  });
});
