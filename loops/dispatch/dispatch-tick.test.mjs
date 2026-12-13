import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { pidAlive } from "./dispatch-tick.ts";
import { calls, ok, root, setRows, useDispatchRepo } from "./dispatch-fixture.mjs";

useDispatchRepo();

/** Run SCRIPT under sh in a group of its own, its "$1" a file; resolves to the pid it writes there. */
async function pidFrom(script) {
  const file = join(testTempDir("dispatch-tick-"), "pid");
  spawnGroup("sh", ["-c", script, "sh", file], { stdio: "ignore", limit: 60 });
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    const pid = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : 0;
    if (pid) return pid;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("no pid");
}

const stat = (pid) =>
  runGroup("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", limit: 10 }).stdout.trim();

describe("pidAlive", () => {
  it("reads a live pid alive and a zombie gone", async () => {
    const live = await pidFrom('echo $$ > "$1"; exec sleep 60');
    expect(pidAlive(live)).toBe(true);
    // The exec'd sleep never reaps its finished child: a zombie kill(pid, 0) still finds.
    const zombie = await pidFrom('sleep 0 & echo $! > "$1"; exec sleep 60');
    for (const end = Date.now() + 10_000; !stat(zombie).startsWith("Z") && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 20));
    expect(pidAlive(zombie)).toBe(false);
  });

  it("reads a pid reaped between kill 0 and ps as gone (RISA-3715)", async () => {
    // sh waits on the sleep, so it reaps it once killed; the fake ps kills it, waits
    // for the reap, then finds no process (exit 1, empty), as a real ps racing a reap.
    const pid = await pidFrom('sleep 60 & echo $! > "$1"; wait');
    const bin = testTempDir("dispatch-tick-ps-");
    writeFileSync(
      join(bin, "ps"),
      '#!/bin/sh\nfor a; do p=$a; done\nkill -9 "$p"\nn=0\nwhile kill -0 "$p" 2>/dev/null && [ $n -lt 200 ]; do sleep 0.05; n=$((n+1)); done\nexit 1\n',
    );
    chmodSync(join(bin, "ps"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    onTestFinished(() => {
      process.env.PATH = path;
    });
    expect(pidAlive(pid)).toBe(false);
  });
});

describe("a tick's node children (RISA-3725)", () => {
  it("with a hotfix's claim pending, reads the backlog in one child and starts at most half as many", () => {
    // A `node` first on the tick's PATH: each child the tick starts as `node <file>` is a line.
    const node = join(root, "bin", "node");
    writeFileSync(
      node,
      `#!/bin/sh\nprintf '%s\\n' "$1" >> "$STUB_STATE/node.calls"\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(node, 0o755);
    onTestFinished(() => rmSync(node, { force: true }));
    // The urgent item in progress, its claiming hotfix gone: a stranded claim the tick reopens,
    // which it knows only from the item's notes.
    const items = join(root, "items-claim.json");
    writeFileSync(
      items,
      JSON.stringify([
        {
          id: "RISA-5",
          type: "bug",
          status: "in-progress",
          prd: "fixes-urgent",
          notes: "- Hotfix hotfix-urgent-5 opened by the coordinator",
        },
      ]),
    );
    setRows([{ topic: "fixes-urgent", state: "idle", flags: ["standing"] }]);
    const out = ok(["--once"], { STUB_ITEMS: items });
    expect(out).toContain("hotfix-urgent-5 for RISA-5");
    const children = calls("node").filter((f) => !f.endsWith("/dispatch.mjs"));
    // Before: prd list, the urgent list, a show for the claim's notes, unblock, the job tick
    // and the hotfix's open (6); now the one backlog read and the open.
    expect(children.length).toBeLessThanOrEqual(3);
    expect(children.filter((f) => f.endsWith("/backlog.mjs"))).toHaveLength(1);
  });
});
