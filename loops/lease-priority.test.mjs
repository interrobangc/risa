// The unsynced landing's typecheck records lease priority (RISA-1285, RISA-3724): it marks its place
// in the check queue with priority=1. Run by the stage of a landing that asks for it (landing/tip-acts.ts
// pickup), with the real ./lease.sh, held at its first record's write (RISA_LEASE_TEST_PAUSE's write: seam)
// while a helper copies the waiting marks it left; the typecheck is a stub. The priority of `risa check`
// by its branch is commands/arms-check.test.mjs's, the queue's order lease-queue.test.mjs's and
// queueing/lease-queue.test.mjs's.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { FRESH } from "./landing/tip-judge.ts";
import { git, repo, root } from "./test-support/land-fixture.mjs";
import { env, started, steps, toDev, useUnsyncedRepo, wt } from "./test-support/land-unsynced-fixture.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { runGroup, spawnGroup } from "./test-support/test-temp.mjs";

useUnsyncedRepo();

// Nothing here waits on a clock, but at background priority (a stand-in for a throttled CPU) a whole
// landing took 90 s, not 20 (RISA-3882).
const LIMIT_MS = scaledWait(90_000);
// The mark catcher's, in seconds: past the case's own, so it never dies under a take still
// on its way to the pause. It ends on its events; this only bounds one whose test was killed.
const CATCHER_LIMIT = Math.ceil(scaledWait(330_000) / 1000);

// caught(leases, pause) → a helper that waits for the take's pause, copies every waiting mark
// under LEASES then, and lets the take go on. Call what it returns once the take's command has
// ended: it resolves to the marks, each as its fields (none when the take never paused).
const caught = (leases, pause) => {
  const out = `${pause}.marks`;
  const script = `until [[ -e "$1" ]]; do sleep 0.05; done
for f in "$2"/*/.waiting/*/name; do [[ -e $f ]] && { cat "$f"; echo ---; }; done > "$3"
touch "$1.go"`;
  const p = spawnGroup("bash", ["-c", script, "catch", pause, leases, out], {
    stdio: "ignore",
    limit: CATCHER_LIMIT,
  });
  const ended = new Promise((resolve) => {
    p.on("error", (e) => resolve(e.message));
    p.on("close", (code, signal) => resolve(code === 0 ? "" : `exit ${code ?? signal}`));
  });
  return async () => {
    if (!existsSync(pause)) {
      p.stopGroup();
      return [];
    }
    const failed = await ended;
    if (failed) throw new Error(`the mark catcher: ${failed}`);
    return readFileSync(out, "utf8")
      .split("---\n")
      .filter((m) => m.trim())
      .map((m) =>
        Object.fromEntries(
          m
            .trim()
            .split("\n")
            .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
        ),
      );
  };
};

it(
  "land's unsynced typecheck queues for its check lease with priority",
  async () => {
    started();
    toDev({ "web/dev.ts": "d" });
    const pause = join(root, "lease-pause");
    const marks = caught(env().RISA_LEASE_ROOT, pause);
    const words = {
      ...{ out: join(root, "pickup"), state: JSON.stringify(FRESH), sha: git("rev-parse", "dev") },
      ...{ branch: "prd/throwaway-x", path: "pr", main: repo, loops: join(repo, ".loops"), worktree: wt() },
      ...{ trunk: "dev", base: "dev", docs: "\\.md$" },
    };
    const args = Object.entries(words).map(([k, v]) => `--${k}=${v}`);
    const r = runGroup("node", ["loops/landing/tip-acts.ts", "pickup", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        ...env(),
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        RISA_LEASE_TEST_PAUSE: `write:${pause}`,
      },
    });
    expect(r.status, String(r.stderr)).toBe(0);
    expect(readFileSync(words.out, "utf8").split("\n")).toContain("pickup=yes");
    expect(steps()).toEqual(["typegen", "typecheck"]);
    const seen = await marks();
    expect(seen.map((m) => [m.kind, /unsynced typecheck/.test(m.check), m.priority])).toEqual([
      ["check", true, "1"],
    ]);
  },
  LIMIT_MS,
);
