import { execa } from "execa";

/** Run bash preamble and return variables introduced or changed by it. */
export async function runLocalPreamble(
  preamble: string,
  options: Record<string, string>
): Promise<Record<string, string>> {
  if (!preamble.trim()) return {};

  const { stdout: beforeOut } = await execa("bash", ["-c", "env -0"], {
    env: { ...process.env },
  });
  const before = parseEnvOutput(beforeOut);

  const script = `
set -e
set -a
${buildExportPrefix(options, {})}
${preamble}
set +a
printf '\\0'
env -0
`;

  const result = await execa("bash", ["-c", script], {
    env: { ...process.env },
  });

  if (result.failed) {
    throw new Error(
      result.stderr || `Local preamble exited with code ${result.exitCode}`
    );
  }

  // Everything before the first NUL is whatever the preamble printed.
  const after = parseEnvOutput(result.stdout.slice(result.stdout.indexOf("\0") + 1));
  const diff: Record<string, string> = {};

  for (const [key, value] of Object.entries(after)) {
    if (before[key] !== value && !isShellInternal(key)) {
      diff[key] = value;
    }
  }

  return diff;
}

export async function runLocalHook(
  script: string,
  options: Record<string, string>,
  context: Record<string, string>
): Promise<void> {
  const exports = buildExportPrefix(options, context);
  const result = await execa("bash", ["-c", `${exports}\n${script}`], {
    stdio: "inherit",
    reject: false,
  });

  // execa's own error message repeats the script, including every exported value.
  if (result.failed) {
    throw new Error(`Exited with code ${result.exitCode ?? result.signal}`);
  }
}

export function buildExportPrefix(
  options: Record<string, string>,
  context: Record<string, string>
): string {
  const vars: Record<string, string> = { ...context };
  for (const [k, v] of Object.entries(options)) {
    vars[k] = v;
    vars[k.toUpperCase()] = v;
  }
  return Object.entries(vars)
    .map(([k, v]) => {
      // `set -a` also exports the preamble's helper functions, under these names.
      const helper = k.match(/^BASH_FUNC_(.+?)(?:%%|\(\))$/);
      return helper
        ? `${helper[1]}${v}`
        : `export ${k.replace(/-/g, "_")}=${quoteShell(v)}`;
    })
    .join("\n");
}

export function buildRemoteScript(
  script: string,
  options: Record<string, string>,
  context: Record<string, string>
): string {
  const exports = buildExportPrefix(options, context);
  return `set -e\n${exports}\n${script}`;
}

function parseEnvOutput(stdout: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of stdout.split("\0")) {
    const idx = entry.indexOf("=");
    if (idx === -1) continue;
    env[entry.slice(0, idx)] = entry.slice(idx + 1);
  }
  return env;
}

function isShellInternal(key: string): boolean {
  return ["_", "PWD", "SHLVL", "OLDPWD"].includes(key);
}

function quoteShell(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
