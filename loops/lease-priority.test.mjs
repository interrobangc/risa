// Which real takes record lease priority (RISA-1285, RISA-3724): landing/land.sh's unsynced
// typecheck, and `risa check` on a hotfix branch, mark their place in the check queue with
// priority=1; a check on a plain (slice) branch doesn't. Each take runs the real lease.sh, held
// at its first record's write (RISA_LEASE_TEST_PAUSE's write: seam) while a helper copies the
// waiting marks it left; the typecheck and the check's steps are stubs. And the queue's order
// among slice checks (RISA-4040): shortest expected first, up to the age bound.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { LEASE_SH } from "./checks/lease.ts";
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

describe("a short check's place among long ones (RISA-4040)", () => {
  // queue() → a throwaway lease root for "quick" leases (2 slots) and its helpers.
  const queue = () => {
    const dir = testTempDir("lease-sjf-");
    const env = { ...process.env, ...compileCache(dir) };
    for (const k of Object.keys(env)) if (/^RISA_(LEASE|QUICK)_/.test(k)) delete env[k];
    Object.assign(env, {
      RISA_LEASE_ROOT: join(dir, "leases"),
      RISA_LEASE_POLL: "0.2",
      RISA_QUICK_SLOTS: "2",
      RISA_MACHINE_CONFIG: "",
      // An age bound no waiter here reaches, and the old rule's cap: under it 600 s and 240 s
      // ranked alike, so the quick check queued behind every long one (RISA-4040).
      RISA_LEASE_PASS: "60",
    });
    const until = async (what, cond) => {
      const end = Date.now() + LIMIT_MS / 2;
      while (!cond()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    // hold(label, expect, gated) → a lease.sh hold of a "quick" lease expected to take EXPECT
    // seconds; gated, it starts (keeping its pid) only once go() is called.
    const hold = (label, expect, gated = false) => {
      const args = gated
        ? ["-c", 'read -r _; exec bash "$0" hold quick --label "$1"', LEASE_SH, label]
        : [LEASE_SH, "hold", "quick", "--label", label];
      const p = spawnGroup("bash", args, {
        env: { ...env, RISA_LEASE_EXPECT: String(expect) },
        stdio: ["pipe", "pipe", "pipe"],
      });
      Object.assign(p, {
        out: "",
        err: "",
        held: () => /^lease \d+ /m.test(p.out),
        go: () => p.stdin.write("\n"),
      });
      p.stdout.on("data", (d) => (p.out += d));
      p.stderr.on("data", (d) => (p.err += d));
      return p;
    };
    return { until, hold };
  };

  it(
    "takes the next free lease ahead of long checks queued before it, naming its place and wait",
    async () => {
      const { until, hold } = queue();
      const holders = [hold("one", 600), hold("two", 600)];
      await until("the holders", () => holders.every((h) => h.held()));
      // Two long checks queue first, then a 4-minute quick check.
      const longs = [];
      for (const label of ["long one", "long two"]) {
        const l = hold(label, 600);
        await until(label, () => l.err.includes("Expected wait"));
        longs.push(l);
      }
      const quick = hold("quick", 240);
      await until("the quick check", () => quick.err.includes("Expected wait"));
      // Its line names its place and the expected wait: the first holder's time left.
      expect(quick.err).toMatch(/; place 1 of 3 in the queue\. Expected wait: about (9m[45]\d|10m00)s\./);
      holders[0].stdin.end();
      await until("the quick check's lease", () => quick.held());
      expect(longs.map((l) => l.held())).toEqual([false, false]);
      // The next freed lease goes to the long check that queued first.
      holders[1].stdin.end();
      await until("the first long check's lease", () => longs[0].held());
      expect(longs[1].held()).toBe(false);
      for (const p of [quick, ...longs]) p.stopGroup();
    },
    LIMIT_MS,
  );

  it(
    "gives two waiters of one expected time, queued in the same second, their leases in arrival order",
    async () => {
      const { until, hold } = queue();
      const holders = [hold("one", 600), hold("two", 600)];
      await until("the holders", () => holders.every((h) => h.held()));
      // The later arrival has the lower pid: started first, held at its gate.
      const second = hold("second", 300, true);
      await new Promise((r) => setTimeout(r, 300));
      const first = hold("first", 300, true);
      // Both queue early in one second, so their keys share it.
      await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000)));
      first.go();
      await until("the first waiter", () => first.err.includes("leases are taken"));
      second.go();
      await until("the second waiter", () => second.err.includes("Expected wait"));
      expect(second.err).toMatch(/; place 2 of 2 in the queue\./);
      holders[0].stdin.end();
      await until("the first waiter's lease", () => first.held());
      expect(second.held()).toBe(false);
      for (const p of [first, second, holders[1]]) p.stopGroup();
    },
    LIMIT_MS,
  );
});
