import { describe, expect, it } from "vitest";
import { parseBashContent } from "../../src/parsers/bash.js";

describe("bash split-line format (Scotty style)", () => {
  it("parses @task annotation on its own line before the function", () => {
    const content = `
# @servers remote=deployer@example.com
# @ssh timeout=90 retries=2

# @task on:remote
deploy() {
  git pull
}

# @task on:remote parallel
restartWorkers() {
  sudo service app reload
}
`;
    const config = parseBashContent(content, "scotty.sh");

    expect(config.ssh?.timeoutMs).toBe(90);
    expect(config.ssh?.retries).toBe(2);
    expect(config.tasks.deploy?.on).toBe("remote");
    expect(config.tasks.deploy?.script).toContain("git pull");
    expect(config.tasks.restartWorkers?.parallel).toBe(true);
  });

  it("parses @hook on its own line before the function", () => {
    const content = `
# @servers local=127.0.0.1

# @hook success
success() {
  echo "done"
}
`;
    const config = parseBashContent(content, "test.sh");
    expect(config.hooks.find((hook) => hook.kind === "success")?.script).toContain('echo "done"');
  });
});

describe("Scotty hook syntax", () => {
  it("reads every hook type, repeats included, and keeps them out of the preamble", () => {
    const kinds = ["before", "after", "success", "error", "finished", "after"];
    const content = kinds
      .map((kind, i) => `# @${kind}\nhook${i}() {\n  echo ${i}\n}`)
      .join("\n");

    const config = parseBashContent(`APP=1\n${content}`, "scotty.sh");

    expect(config.hooks).toEqual(kinds.map((kind, i) => ({ kind, script: `echo ${i}` })));
    expect(config.localPreamble).toBe("APP=1");
  });
});

describe("one-line functions", () => {
  it("does not swallow the task that follows", () => {
    const config = parseBashContent(
      "# @task on:web\none() { echo ONE; }\n# @task on:web\ntwo() {\n  echo TWO\n}",
      "scotty.sh"
    );

    expect(config.tasks.one?.script).toBe("echo ONE;");
    expect(config.tasks.two?.script).toBe("echo TWO");
  });
});

describe("multi-line macros", () => {
  it("reads one task per line up to @endmacro", () => {
    const config = parseBashContent(
      "# @macro deploy\n#   pullCode\n#   installDeps\n# @endmacro",
      "scotty.sh"
    );

    expect(config.macros.deploy).toEqual(["pullCode", "installDeps"]);
  });

  it.each([
    "# @macro deploy",
    "# @macro deploy\n# @endmacro",
    "# @macro deploy\n#   pullCode\n",
  ])("rejects %j instead of running nothing", (content) => {
    expect(() => parseBashContent(content, "scotty.sh")).toThrow('Macro "deploy" at line 1');
  });
});
