import { describe, expect, it, vi } from "vitest";
import { executeRun, type RunContext } from "../../src/engine/runner.js";
import { parseBashContent } from "../../src/parsers/bash.js";
import { normalizeJsConfig } from "../../src/parsers/js.js";
import type { ScottyConfig } from "../../src/types.js";

vi.mock("../../src/tui/confirm.js", () => ({
  confirmTask: vi.fn().mockResolvedValue(false),
  setAssumeYes: vi.fn(),
}));

function recordingConfig(calls: string[], overrides: Partial<ScottyConfig> = {}) {
  return normalizeJsConfig(
    {
      servers: { web: "deployer@example.com" },
      tasks: {
        build: { on: "web", run: "build" },
        ship: { on: "web", run: "ship" },
      },
      macros: { deploy: ["build", "ship"] },
      hooks: {
        before: (_options, _context, task) => void calls.push(`before ${task}`),
        after: (_options, _context, task) => void calls.push(`after ${task}`),
        error: (_error, _options, _context, task) => void calls.push(`error ${task}`),
        success: () => void calls.push("success"),
        finished: (exitCode) => void calls.push(`finished ${exitCode}`),
      },
      ...overrides,
    },
    "scotty.config.mjs"
  );
}

function run(
  config: ReturnType<typeof recordingConfig>,
  exitCodes: number[] = [],
  ctx: Partial<RunContext> = {}
) {
  const exec = vi.fn(async () => ({ stdout: "", stderr: "", code: exitCodes.shift() ?? 0 }));
  return executeRun(config, {
    target: "deploy",
    cliOptions: {},
    createSshClient: () => ({
      connect: vi.fn().mockResolvedValue(undefined),
      exec,
      dispose: vi.fn().mockResolvedValue(undefined),
    }),
    ...ctx,
  });
}

describe("hooks", () => {
  it("runs before and after around every task", async () => {
    const calls: string[] = [];
    await run(recordingConfig(calls));

    expect(calls).toEqual([
      "before build",
      "after build",
      "before ship",
      "after ship",
      "success",
      "finished 0",
    ]);
  });

  it("runs error for the failed task and finished with its exit code", async () => {
    const calls: string[] = [];
    const result = await run(recordingConfig(calls), [0, 7]);

    expect(result.success).toBe(false);
    expect(calls).toEqual([
      "before build",
      "after build",
      "before ship",
      "error ship",
      "finished 7",
    ]);
  });

  it("runs no hooks in a dry run", async () => {
    const calls: string[] = [];
    await run(recordingConfig(calls), [], { dryRun: true });

    expect(calls).toEqual([]);
  });

  it("runs no hooks when the first task is cancelled", async () => {
    const calls: string[] = [];
    const config = recordingConfig(calls, {
      tasks: { build: { on: "web", run: "build", confirm: "Sure?" } },
      macros: { deploy: ["build"] },
    });

    expect((await run(config)).success).toBe(false);
    expect(calls).toEqual([]);
  });

  it("keeps the run successful when a hook fails", async () => {
    const config = parseBashContent(
      `# @servers web=deployer@example.com
# @task on:web
build() {
  true
}
# @before
failBefore() {
  exit 3
}
# @success
failSuccess() {
  exit 4
}
`,
      "scotty.sh"
    );

    const result = await run(config as ReturnType<typeof recordingConfig>, [], { target: "build" });

    expect(result).toEqual({ success: true });
  });
});
