import { describe, expect, it, vi } from "vitest";
import { doctorCheck } from "../../src/engine/runner.js";
import { parseBashContent } from "../../src/parsers/bash.js";

describe("doctorCheck", () => {
  it("tests every host of every server", async () => {
    const config = parseBashContent("# @servers web=a@one.example.com web=b@two.example.com", "scotty.sh");
    const connect = vi.fn().mockResolvedValue(undefined);

    await doctorCheck(config, {
      testSsh: true,
      createSshClient: () => ({
        connect,
        exec: vi.fn(),
        dispose: vi.fn().mockResolvedValue(undefined),
      }),
    });

    expect(connect.mock.calls.map(([target]) => target.host)).toEqual([
      "one.example.com",
      "two.example.com",
    ]);
  });
});
