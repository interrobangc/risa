// status-watch's loop (loops/arms.ts run as a file, ddd-command-router-1-3 slice 6, RISA-1985)
// ends when its reader goes: `risa status-watch | head` must not poll forever. Bash's loop died
// of SIGPIPE on its next write (exit 141); the loop exits 141 on its write's EPIPE. And a wait
// past setTimeout's limit (2^31-1 ms) still waits, as bash's sleep did (RISA-2152).
// Tests ./arms.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

describe("status-watch's loop", () => {
  it("exits 141 once its stdout's reader has gone", async () => {
    const dir = testTempDir("arms-watch-");
    copyLoops(dir, { roots: ["loops/commands/arms.ts"] });
    writeFileSync(join(dir, "loops/commands/ls.sh"), "#!/usr/bin/env bash\necho 'status stub'\n", {
      mode: 0o755,
    });
    const child = spawnGroup(
      process.execPath,
      [join(dir, "loops/commands/arms.ts"), "status-watch-loop", "1", "risa"],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"], limit: 30 },
    );
    child.stdout?.once("data", () => child.stdout?.destroy());
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve("still polling"), 15_000);
      child.on("close", (c) => {
        clearTimeout(timer);
        resolve(c);
      });
    });
    expect(code).toBe(141);
  }, 20_000);

  it("waits out an interval past setTimeout's limit instead of polling", async () => {
    const dir = testTempDir("arms-watch-");
    copyLoops(dir, { roots: ["loops/commands/arms.ts"] });
    const runs = join(dir, "runs");
    writeFileSync(join(dir, "loops/commands/ls.sh"), `#!/usr/bin/env bash\necho run >> '${runs}'\n`, {
      mode: 0o755,
    });
    const child = spawnGroup(
      process.execPath,
      [join(dir, "loops/commands/arms.ts"), "status-watch-loop", "2147484", "risa"],
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"], limit: 30 },
    );
    await new Promise((resolve) => child.stdout?.once("data", resolve));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    child.kill("SIGINT");
    await new Promise((resolve) => child.on("close", resolve));
    expect(readFileSync(runs, "utf8")).toBe("run\n");
  }, 20_000);
});
