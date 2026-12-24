import * as p from "@clack/prompts";
import type { ConfigState, HookConfig, HookKind } from "../types/configState.js";
import { runLocalHook } from "../engine/local.js";
import { logEvent } from "../ops/logger.js";

export interface HookContext {
  options: Record<string, string>;
  context: Record<string, string>;
  taskName?: string;
  error?: Error;
  exitCode?: number;
}

/** A failing hook is reported and never changes the outcome of the run. */
export async function runHooks(
  config: ConfigState,
  kind: HookKind,
  ctx: HookContext
): Promise<void> {
  for (const hook of config.hooks) {
    if (hook.kind !== kind) continue;

    try {
      await runHook(hook, ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logEvent("hook.error", message, { hook: kind, level: "warn" });
      p.log.warn(`${kind} hook failed: ${message}`);
    }
  }
}

async function runHook(hook: HookConfig, ctx: HookContext): Promise<void> {
  if (hook.script !== undefined) {
    await runLocalHook(hook.script, ctx.options, ctx.context);
    return;
  }

  const { options, context, taskName, error, exitCode } = ctx;

  switch (hook.kind) {
    case "error":
      await hook.fn?.(error, options, context, taskName);
      break;
    case "finished":
      await hook.fn?.(exitCode, options, context);
      break;
    default:
      await hook.fn?.(options, context, taskName);
  }
}
