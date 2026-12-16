// t-antigravity-packaging: dist/antigravity determinism, core parity, and .agents/ shell shape.
//
// covers: file:tools/aidlc-lib.ts

import {
  NATIVE_COMPILE_TIMEOUT_MS,
  NATIVE_FIXTURE_SETUP_TIMEOUT_MS,
  remainingOperationTimeoutMs,
} from "../harness/test-budget.ts";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { withCopyLaunchOptions } from "../harness/copy-launch.ts";
import { REPO_ROOT } from "../harness/fixtures.ts";

setDefaultTimeout(NATIVE_FIXTURE_SETUP_TIMEOUT_MS);

const PACKAGE_SCRIPT = join(REPO_ROOT, "scripts", "package.ts");
const CLAUDE_SRC = join(REPO_ROOT, "dist", "claude", ".claude");
const AGY_COPY_ROOT = join(REPO_ROOT, "dist", "antigravity");
const AGY_RELEASE_ROOT = join(REPO_ROOT, "dist-release", "antigravity");
const ENGINE = join(AGY_COPY_ROOT, ".antigravity");
const AGENTS_SHELL = join(AGY_COPY_ROOT, ".agents");

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

describe("t-antigravity-packaging dist/antigravity parity + shell shape", () => {
  test("1: antigravity package generation is deterministic", () => {
    const r = spawnSync("bun", [PACKAGE_SCRIPT, "antigravity", "--check"], {
      encoding: "utf-8",
      cwd: REPO_ROOT,
      timeout: remainingOperationTimeoutMs(NATIVE_COMPILE_TIMEOUT_MS),
    });
    expect(r.stdout + r.stderr).toContain(
      "deterministic across two independent build(s) for antigravity",
    );
    expect(r.status).toBe(0);
  }, NATIVE_FIXTURE_SETUP_TIMEOUT_MS);

  test("2: engine .ts files differ only at declared projection tokens", () => {
    expect(existsSync(ENGINE)).toBe(true);
    let compared = 0;
    for (const sub of ["tools", "hooks"]) {
      for (const file of walk(join(ENGINE, sub))) {
        if (!file.endsWith(".ts")) continue;
        const rel = relative(ENGINE, file);
        if (rel === join("hooks", "aidlc-antigravity-adapter.ts")) continue;
        if (rel.split(sep).includes("data")) continue;
        const claudeTwin = join(CLAUDE_SRC, rel);
        expect(existsSync(claudeTwin)).toBe(true);
        const agy = readFileSync(file, "utf-8")
          .replaceAll(
            withCopyLaunchOptions("bun .antigravity/tools/aidlc.ts"),
            withCopyLaunchOptions("bun .claude/tools/aidlc.ts"),
          )
          .replaceAll(
            "bun .antigravity/tools/aidlc.ts",
            "bun .claude/tools/aidlc.ts",
          );
        expect(agy).toBe(readFileSync(claudeTwin, "utf-8"));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  test("3: .agents shell is aidlc-namespaced only and hooks.json uses Antigravity schema", () => {
    for (const file of walk(AGENTS_SHELL)) {
      const rel = relative(AGENTS_SHELL, file);
      const parts = rel.split(sep);
      expect(["plugins", "agents", "skills"]).toContain(parts[0]);
      expect(parts[1]?.startsWith("aidlc")).toBe(true);
    }

    const pluginManifest = JSON.parse(
      readFileSync(join(AGENTS_SHELL, "plugins", "aidlc", "plugin.json"), "utf-8"),
    ) as { name: string };
    expect(pluginManifest.name).toBe("aidlc");

    const copyHooks = JSON.parse(
      readFileSync(join(AGENTS_SHELL, "plugins", "aidlc", "hooks.json"), "utf-8"),
    ) as { aidlc: Record<string, unknown> };
    expect(Object.keys(copyHooks.aidlc).sort()).toEqual([
      "PostToolUse",
      "PreInvocation",
      "PreToolUse",
      "SessionStart",
      "Stop",
    ]);

    const releaseHooksPath = join(
      AGY_RELEASE_ROOT,
      ".agents",
      "plugins",
      "aidlc",
      "hooks.json",
    );
    expect(existsSync(releaseHooksPath)).toBe(true);
    const releaseHooksText = readFileSync(releaseHooksPath, "utf-8");
    expect(releaseHooksText).toContain("aidlc --project-dir ../../.. engine adapter antigravity session-start");
    expect(releaseHooksText).toContain("aidlc --project-dir ../../.. engine adapter antigravity record-human-turn");
    expect(releaseHooksText).toContain("aidlc --project-dir ../../.. engine adapter antigravity guard-tool-call");
    expect(releaseHooksText).toContain("aidlc --project-dir ../../.. engine adapter antigravity post-tool");
    expect(releaseHooksText).toContain("aidlc --project-dir ../../.. engine adapter antigravity continue-workflow");
    expect(releaseHooksText).not.toContain("bun ");
  });

  test("4: persona custom subagents omit tier/model/disallowedTools and set subagent flags", () => {
    const agentsDir = join(AGENTS_SHELL, "agents");
    const files = readdirSync(agentsDir).filter((f) => f.endsWith(".md")).sort();
    expect(files.length).toBe(14);
    for (const file of files) {
      const content = readFileSync(join(agentsDir, file), "utf-8");
      const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      expect(fm).not.toMatch(/^tier:/m);
      expect(fm).not.toMatch(/^model:/m);
      expect(fm).not.toMatch(/^disallowedTools:/m);
      expect(fm).toMatch(/^subagent:\s*true$/m);
      expect(fm).toMatch(/^mainAgent:\s*false$/m);
    }
  });
});
