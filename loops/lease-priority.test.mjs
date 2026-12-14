// Which real takes record lease priority (RISA-1285, RISA-3724): landing/land.sh's unsynced
// typecheck, and `risa check` on a hotfix branch, mark their place in the check queue with
// priority=1; a check on a plain (slice) branch doesn't. Each take runs the real lease.sh, held
// at its first record's write (RISA_LEASE_TEST_PAUSE's write: seam) while a helper copies the
// waiting marks it left; the typecheck and the check's steps are stubs.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { SAMPLE, git, runs } from "./test-support/arms-record.ts";
import { useCompileCache } from "./test-support/compile-cache.ts";
import { root as landRoot } from "./test-support/land-fixture.mjs";
import {
  env as landEnv,
  go,
  started,
  toDev,
  useUnsyncedRepo,
} from "./test-support/land-unsynced-fixture.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { spawnGroup, testTempDir } from "./test-support/test-temp.mjs";

useUnsyncedRepo();
// The takes' node starts use this file's own compile cache, never one the session hands down:
// a session's grown to millions of entries slowed each start up to twenty times (RISA-3882).
const compileCache = useCompileCache();

// Each case's own limit, scaled for the load and a throttled CPU: nothing here waits on a clock,
// but at background priority (a stand-in for a throttled CPU) the landing took 90 s, not 20 (RISA-3882).
const LIMIT_MS = scaledWait(90_000);
// The mark catcher's, in seconds: past the landing's own (landWith's), so it never dies under a take still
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

describe("lease priority, as the real takes record it", () => {
  it(
    "land's unsynced typecheck queues for its check lease with priority",
    async () => {
      started();
      toDev({ "web/dev.ts": "d" });
      const leases = landEnv().RISA_LEASE_ROOT;
      const pause = join(landRoot, "lease-pause");
      const marks = caught(leases, pause);
      const r = go({ ...compileCache(landRoot), RISA_LEASE_TEST_PAUSE: `write:${pause}` });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const seen = await marks();
      expect(seen.map((m) => [m.kind, /unsynced typecheck/.test(m.check), m.priority])).toEqual([
        ["check", true, "1"],
      ]);
    },
    LIMIT_MS,
  );

  it(
    "a check on a hotfix branch queues with priority, one on a slice branch without",
    async () => {
      const hotfix = `${SAMPLE.branches.prefixes.hotfix}t`;
      const dir = testTempDir("lease-priority-");
      const at = (name) => ({ leases: join(dir, name, "leases"), pause: join(dir, `${name}-pause`) });
      // The real lease.sh in the project, over the harness's stub; the check's steps a stub.
      const real = (f) => {
        copyLoops(f.repo, { roots: [], extra: ["lease.sh"], shell: false });
        writeFileSync(join(f.repo, "loops/check-run.sh"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
      };
      const envOf = (name) => (f) => ({
        ...compileCache(f.root),
        RISA_LEASE_ROOT: at(name).leases,
        RISA_LEASE_TEST_PAUSE: `write:${at(name).pause}`,
        RISA_LEASE_POLL: "0.2",
        RISA_LOAD_GATE: "off",
      });
      const cases = [
        {
          name: "hotfix",
          args: ["check"],
          at: "wt",
          frontOnly: true,
          env: envOf("hotfix"),
          setup: (f) => {
            real(f);
            git(f.wt, "checkout", "-q", "-b", hotfix);
          },
        },
        { name: "slice", args: ["check"], at: "slice", frontOnly: true, env: envOf("slice"), setup: real },
      ];
      const marks = cases.map((c) => caught(at(c.name).leases, at(c.name).pause));
      const { seen } = await runs(cases.map((c) => ["check", c]));
      for (const s of seen) expect(s.code, s.err).toBe(0);
      const got = await Promise.all(marks.map((m) => m()));
      expect(got.map((ms) => ms.map((m) => [m.kind, m.priority ?? ""]))).toEqual([
        [["check", "1"]],
        [["check", ""]],
      ]);
    },
    LIMIT_MS,
  );
});
