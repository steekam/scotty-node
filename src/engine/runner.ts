import type { ConfigState, HookKind, TaskConfig } from "../types/configState.js";
import { resolveJsTask } from "../parsers/js.js";
import { runHooks, type HookContext } from "../hooks/runner.js";
import { dispatchNotifications } from "../notifications/index.js";
import {
  buildInterpolationContext,
  interpolate,
} from "../utils/interpolate.js";
import { mergeOptions } from "../utils/options.js";
import { resolveTaskTargets } from "../utils/servers.js";
import { buildRemoteScript, runLocalPreamble } from "./local.js";
import { createSshClient, type SshClient } from "./ssh.js";
import { logEvent } from "../ops/logger.js";
import { mergeSshOps, sshOpsFromEnv } from "../parsers/sshDirective.js";
import type { SshOpsConfig } from "../types/sshOps.js";
import { confirmTask } from "../tui/confirm.js";
import { logTaskFailure, runRemoteTask } from "../tui/taskRunner.js";

export interface RunContext {
  target: string;
  cliOptions: Record<string, string>;
  dryRun?: boolean;
  assumeYes?: boolean;
  sshOps?: SshOpsConfig;
  createSshClient?: () => SshClient;
}

export interface RunResult {
  success: boolean;
  error?: Error;
}

export async function executeRun(
  config: ConfigState,
  ctx: RunContext
): Promise<RunResult> {
  const options = mergeOptions(config.options, ctx.cliOptions);
  const createClient = ctx.createSshClient ?? createSshClient;
  const sshOps = mergeSshOps(config.ssh, sshOpsFromEnv(), ctx.sshOps);

  let context: Record<string, string> = {};
  let started = false;
  let exitCode = 0;

  const hook = async (
    kind: HookKind,
    extra: Partial<HookContext> = {}
  ): Promise<void> => {
    if (ctx.dryRun) return;
    await runHooks(config, kind, { options, context, ...extra });
  };

  try {
    logEvent("run.start", undefined, { task: ctx.target, dryRun: ctx.dryRun });

    if (config.source === "bash") {
      context = await runLocalPreamble(config.localPreamble, options);
    } else if (config.contextFn) {
      context = await config.contextFn(options);
    }

    const taskNames = resolveTargetTasks(config, ctx.target);
    const interpolation = buildInterpolationContext(options, context);

    for (const taskName of taskNames) {
      const rawTask = config.tasks[taskName];
      if (!rawTask) {
        throw new Error(`Unknown task "${taskName}"`);
      }

      const task = resolveTaskForExecution(rawTask, options, context);

      if (task.confirm && !ctx.dryRun && !ctx.assumeYes) {
        const confirmed = await confirmTask(task.confirm);
        if (!confirmed) {
          throw new Error(`Task "${taskName}" cancelled by user`);
        }
      }

      started = true;
      await hook("before", { taskName });

      try {
        exitCode = await executeTask({
          config,
          task,
          options,
          context,
          interpolation,
          dryRun: ctx.dryRun,
          sshOps,
          createClient,
        });
        if (exitCode !== 0) {
          throw new Error(`Task "${taskName}" failed`);
        }
      } catch (error) {
        await hook("error", { taskName, error: toError(error) });
        throw error;
      }

      await hook("after", { taskName });
    }

    await hook("success");
    if (!ctx.dryRun) {
      await dispatchNotifications(config, options, context);
    }

    logEvent("run.success", undefined, { task: ctx.target });
    return { success: true };
  } catch (error) {
    const err = toError(error);
    exitCode ||= 1;
    logEvent("run.error", err.message, { task: ctx.target, level: "error" });
    return { success: false, error: err };
  } finally {
    if (started) await hook("finished", { exitCode });
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function resolveTargetTasks(config: ConfigState, target: string): string[] {
  if (config.macros[target]) {
    return config.macros[target]!;
  }
  if (config.tasks[target]) {
    return [target];
  }
  throw new Error(
    `Unknown macro or task "${target}". Available: ${[
      ...Object.keys(config.macros),
      ...Object.keys(config.tasks),
    ].join(", ")}`
  );
}

function resolveTaskForExecution(
  task: TaskConfig,
  options: Record<string, string>,
  context: Record<string, string>
): TaskConfig {
  const resolved = task.jsDynamic ? resolveJsTask(task, options, context) : task;
  const ctx = buildInterpolationContext(options, context);

  return {
    ...resolved,
    on: interpolate(resolved.on, ctx),
    confirm: resolved.confirm
      ? interpolate(resolved.confirm, ctx)
      : undefined,
    script: resolved.script,
  };
}

async function executeTask(params: {
  config: ConfigState;
  task: TaskConfig;
  options: Record<string, string>;
  context: Record<string, string>;
  interpolation: Record<string, string>;
  dryRun?: boolean;
  sshOps: SshOpsConfig;
  createClient: () => SshClient;
}): Promise<number> {
  const {
    task,
    config,
    options,
    context,
    interpolation,
    dryRun,
    sshOps,
    createClient,
  } = params;

  const targets = resolveTaskTargets(task.on, config, interpolation);
  const script = buildRemoteScript(task.script, options, context);

  const runOnTarget = async (target: (typeof targets)[0]) => {
    const { exitCode, buffer } = await runRemoteTask({
      label: task.name,
      target,
      script,
      sshOps,
      createClient,
      dryRun,
    });
    if (exitCode !== 0) logTaskFailure(task.name, buffer);
    return exitCode;
  };

  if (task.parallel && targets.length > 1) {
    const results = await Promise.all(targets.map(runOnTarget));
    return results.find((code) => code !== 0) ?? 0;
  }

  for (const target of targets) {
    const exitCode = await runOnTarget(target);
    if (exitCode !== 0) return exitCode;
  }

  return 0;
}

/** Doctor: validate config shape and optionally test connections. */
export async function doctorCheck(
  config: ConfigState,
  opts: { testSsh?: boolean; createSshClient?: () => SshClient } = {}
): Promise<{ ok: boolean; messages: string[] }> {
  const messages: string[] = [];

  if (Object.keys(config.servers).length === 0) {
    messages.push("Warning: no servers defined");
  }

  if (Object.keys(config.tasks).length === 0) {
    messages.push("Warning: no tasks defined");
  }

  try {
    const options = { ...config.options };
    if (config.source === "bash" && config.localPreamble.trim()) {
      await runLocalPreamble(config.localPreamble, options);
      messages.push("Local preamble executed successfully");
    } else if (config.contextFn) {
      await config.contextFn(options);
      messages.push("Local setup function executed successfully");
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    messages.push(`Local execution failed: ${msg}`);
    return { ok: false, messages };
  }

  if (opts.testSsh) {
    const createClient = opts.createSshClient ?? createSshClient;
    for (const key of Object.keys(config.servers)) {
      for (const target of resolveTaskTargets(key, config, {})) {
        const { connection } = target;
        const sshOps = mergeSshOps(config.ssh, sshOpsFromEnv());
        const client = createClient();
        try {
          await client.connect(target, sshOps);
          messages.push(`SSH OK: ${key} (${connection})`);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          messages.push(`SSH failed: ${key} (${connection}) — ${msg}`);
          return { ok: false, messages };
        } finally {
          await client.dispose();
        }
      }
    }
  }

  return { ok: true, messages };
}
