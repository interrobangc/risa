// `risa upgrade`'s runner (RISA-3367): a long step's output streams and is kept whole, and a
// failed spawn's reason reaches the failure report. Each runner call runs in a node child
// through runGroup, the result written to a file.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { stepResult } from "./upgrade.ts";

const upgradeTs = pathToFileURL(join(import.meta.dirname, "upgrade.ts")).href;

/** upgradeRun(CMD, ARGS) in a node child: its result and what the child printed. */
const runner = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
  const dir = testTempDir("upgrade-run-");
  const script = join(dir, "run.mjs");
  const result = join(dir, "result.json");
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
import { upgradeRun } from ${JSON.stringify(upgradeTs)};
writeFileSync(${JSON.stringify(result)}, JSON.stringify(upgradeRun(${JSON.stringify(cmd)}, ${JSON.stringify(args)}, { cwd: ${JSON.stringify(dir)} })));
`,
  );
  const r = runGroup(process.execPath, [script], { cwd: dir, encoding: "utf8", maxBuffer: 8 << 20 });
  expect(r.status, r.stderr).toBe(0);
  return { ...JSON.parse(readFileSync(result, "utf8")), shown: r.stdout };
};

describe("upgradeRun", () => {
  it("keeps and shows over 1 MB of output from a child that passes", () => {
    const line = "x".repeat(99) + "\n";
    const r = runner(process.execPath, ["-e", `process.stdout.write(${JSON.stringify(line)}.repeat(15000))`]);
    expect(r.ok).toBe(true);
    expect(r.code).toBe(0);
    expect(r.out).toBe(line.repeat(15000));
    expect(r.shown).toBe(line.repeat(15000));
  });

  it("puts a child's not-found spawn error in out", () => {
    const r = runner("risa-no-such-command", []);
    expect(r.ok).toBe(false);
    expect(r.out).toContain("ENOENT");
  });

  it("names the signal that killed a child", () => {
    const r = runner("sh", ["-c", "echo started >&2; kill -TERM $$"]);
    expect(r.ok).toBe(false);
    expect(r.out).toContain("started");
    expect(r.out).toContain("SIGTERM");
  });
});

describe("stepResult", () => {
  it("keeps a spawn error beside the stderr text", () => {
    const r = stepResult({
      text: "half a landing\n",
      code: null,
      signal: null,
      error: "spawnSync risa ENOBUFS",
    });
    expect(r.ok).toBe(false);
    expect(r.out).toContain("half a landing");
    expect(r.out).toContain("ENOBUFS");
  });
});
