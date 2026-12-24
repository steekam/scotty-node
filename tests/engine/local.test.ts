import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildRemoteScript, runLocalPreamble } from "../../src/engine/local.js";

describe("runLocalPreamble", () => {
  it("captures variables set in preamble", async () => {
    const local = await runLocalPreamble(
      'MY_VAR="hello-from-preamble"',
      { env: "test" }
    );
    expect(local.MY_VAR).toBe("hello-from-preamble");
  });

  it("carries helper functions and multi-line values to the task script", async () => {
    const context = await runLocalPreamble(
      'echo noise\nLINES="one\ntwo=2"\ngreet() {\n  echo "hi $1"\n}',
      {}
    );
    const script = buildRemoteScript('greet there; printf "%s" "$LINES"', {}, context);

    expect(execFileSync("bash", ["-c", script], { encoding: "utf8" })).toBe("hi there\none\ntwo=2");
  });
});

describe("buildRemoteScript", () => {
  it.each(["$(echo INJECTED)", "`echo INJECTED`", "$HOME", "it's \"quoted\" \\ here", "two\nlines"])(
    "passes %j through bash unchanged",
    (value) => {
      const script = buildRemoteScript('printf "%s" "$branch"', { branch: value }, {});
      expect(execFileSync("bash", ["-c", script], { encoding: "utf8" })).toBe(value);
    }
  );

  it("exports hyphenated option names with underscores", () => {
    const script = buildRemoteScript('printf "%s" "$MY_FLAG"', { "my-flag": "on" }, {});
    expect(execFileSync("bash", ["-c", script], { encoding: "utf8" })).toBe("on");
  });

  it("injects option and context exports before task script", () => {
    const script = buildRemoteScript(
      "echo done",
      { branch: "main" },
      { APP_DIR: "/var/www" }
    );
    expect(script).toContain("export branch='main'");
    expect(script).toContain("export BRANCH='main'");
    expect(script).toContain("export APP_DIR='/var/www'");
    expect(script).toContain("echo done");
  });
});
