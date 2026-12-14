// landing/land.sh's trunk writes under the landing queue's lock (landing-queue-2, slice 1): a PR
// landing that closes a quarantined item makes its quarantine commit at the head, before
// it leaves (RISA-1578); a resume that still owes it takes the queue for it, as an
// ordinary entry; a hot landing that lost the head rejoins without hot (RISA-1583). On
// test-support/land-fixture.mjs's throwaway repo with the queue on a file (usePreparedLandRepo):
// B-1 is prd/throwaway-x's done item. The stub gh answers for PR #7 (prd/throwaway-x), a
// merge pushing the branch to origin's dev and logging it; origin's post-receive hook
// copies the queue file when the quarantine commit arrives.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "./config/config.mjs";
import { fileCall } from "./landing/land-queue-file.ts";
import { storeNameOf } from "./fleet/peers.mjs";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import {
  root,
  repo,
  config,
  queueFile,
  git,
  commit,
  GH_CI,
  usePreparedLandRepo,
} from "./test-support/land-fixture.mjs";

// What every case starts from, made once for the file: the stubs, and the quarantine list
// committed and pushed to origin's dev.
usePreparedLandRepo(
  () => {
    writeFileSync(join(root, "bin", "gh"), GH);
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "gh-ci-wrap.mjs"), WRAP);
    writeFileSync(join(root, "drop.mjs"), DROP);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, requested: green }));
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
    commit({ [quarantineIn(join(root, "config", "risa.json"))]: LIST }, "chore(backlog): filed from CI");
    git("push", "-q", "origin", "dev");
  },
  { queue: true },
);
// One or two landings a test, one after another: four times the base.
const TEST_MS = scaledWait(4 * BASE.testTimeout);
vi.setConfig({ testTimeout: TEST_MS, hookTimeout: scaledWait(BASE.hookTimeout) });
/** A landing's or a driver's own limit in seconds, as scaled as its test's and under it. */
const LIMIT = Math.floor((0.9 * TEST_MS) / 1000);
/** Tries every EVERY ms that last a minute, scaled: a script's wait on another landing. */
const tries = (every) => Math.ceil(scaledWait(60_000) / every);

const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo 7 ;;
  "pr merge") git push -q origin prd/throwaway-x:dev || exit 1; echo prd/throwaway-x >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo https://example.test/pr/7
    elif [[ -s "$GH_MERGE_LOG" ]]; then echo MERGED; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "api -X") exec node "$GH_CI" "$@" ;;
  "api graphql") head=$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1)
    printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$head" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;

// The stubbed CI, wrapped: with GATE_HOLD set, every CI call waits for that file.
const WRAP = `import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (let i = 0; process.env.GATE_HOLD && !existsSync(process.env.GATE_HOLD) && i < ${tries(100)}; i++) pause(100);
const r = spawnSync(process.execPath, [process.env.GH_CI_REAL, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
`;

// Drop one branch's entry from the queue file, under its lock: node drop.mjs <file> <branch>.
const DROP = `import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const [file, branch] = process.argv.slice(2);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (;;) { try { mkdirSync(file + ".lock"); break; } catch { pause(10); } }
const q = JSON.parse(readFileSync(file, "utf8"));
writeFileSync(file, JSON.stringify({ ...q, entries: q.entries.filter((e) => e.branch !== branch) }));
rmSync(file + ".lock", { recursive: true, force: true });
`;

const DROPPED = "drop the quarantine lines of B-1 (landed)";
const LIST = "# flaky tests\nweb/a.test.ts\ta fixed test\tB-1\nweb/b.test.ts\tstill flaky\tB-2\n";
const LEFT = "# flaky tests\nweb/b.test.ts\tstill flaky\tB-2";
const green = {
  version: 1,
  commit: "",
  runId: "902",
  tier: "full",
  ranTier: "full",
  kind: "green",
  flaky: [],
  brake: { jobs: [], tests: [], files: [] },
  failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
};

const project = () => storeNameOf(loadConfig({ env: process.env }).config);
const quarantineIn = (file) => JSON.parse(readFileSync(file, "utf8")).paths.quarantine;
const quarantine = () => quarantineIn(config);
const queue = () => (existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")) : null);
const entries = () => queue()?.entries ?? [];
const snapshot = () => JSON.parse(readFileSync(join(root, "at-quarantine.json"), "utf8")).entries;
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
const merges = () => lines(join(root, "merges.log"));
const originDev = () => git("ls-remote", "origin", "refs/heads/dev").split(/\s+/)[0];
/** The quarantine commits on origin's dev. */
const drops = () => {
  git("fetch", "-q", "origin");
  return git("log", "--format=%s", "origin/dev")
    .split("\n")
    .filter((s) => s.includes(DROPPED));
};
const listOnOrigin = () => git("show", `origin/dev:${quarantine()}`);
/** Join the queue as another landing would (a fresh lease), from another machine. */
const joinAs = (branch) =>
  fileCall(queueFile)("landing.edit", {
    project: project(),
    edit: "join",
    args: { branch, kind: "land", machine: "other-machine", session: null, hot: false, hotBy: null },
  });
/** Empty the queue (a killed landing's entry stays until its lease ends). */
const emptyQueue = () => {
  for (const e of entries())
    fileCall(queueFile)("landing.edit", { project: project(), edit: "leave", args: { id: e.id } });
};
const env = (extra = {}) => ({
  ...process.env,
  PATH: `${join(root, "bin")}:${process.env.PATH}`,
  GH_CI: join(root, "gh-ci-wrap.mjs"),
  GH_CI_REAL: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  GH_MERGE_LOG: join(root, "merges.log"),
  CI_FILE_LOG: join(root, "ci-file.log"),
  DROP_JS: join(root, "drop.mjs"),
  RISA_CI_POLL: "0",
  RISA_LAND_WATCH: "off",
  RISA_LAND_QUEUE_POLL: "0.2",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LOAD_GATE: "off",
  ...extra,
});
const ARGS = ["throwaway-x", "-m", "feat(throwaway-x): t (B-1)", "--no-review", "--by-user"];
/** One landing, alone: landing/land.sh ARGS. */
const land = (args, extra = {}) =>
  runGroup("bash", ["loops/landing/land.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: env(extra),
    limit: LIMIT,
  });
/** A driver script run from the repo, R its root. */
const drive = (script, extra = {}) =>
  runGroup("bash", ["-c", script], {
    cwd: repo,
    encoding: "utf8",
    env: env({ R: root, ...extra }),
    limit: LIMIT,
  });
const out = (r) => r.stdout + r.stderr;
const said = (k) => (existsSync(join(root, `${k}.out`)) ? readFileSync(join(root, `${k}.out`), "utf8") : "");
const rc = (k) => Number(readFileSync(join(root, `${k}.rc`), "utf8").trim());
const until = (cond) => `for _ in $(seq 1 ${tries(50)}); do ${cond} && break; sleep 0.05; done`;

const inDev = (ref, at = "dev") => {
  try {
    git("merge-base", "--is-ancestor", ref, at);
    return true;
  } catch {
    return false;
  }
};
/** A local branch (plan/ or hotfix/) with FILES. */
const localBranch = (name, files) => {
  git("checkout", "-qb", name);
  commit(files, `work on ${name}`);
  git("checkout", "-q", "dev");
};
const plan = () => localBranch("plan/throwaway-p", { "plans/throwaway-p-plan.md": "# Plan: p\n" });
const landPlan = (extra = {}, ...args) =>
  land(["plan/throwaway-p", "-m", "docs(throwaway-p): t", ...args], extra);

/** prd/throwaway-x, its worktree at .loops/throwaway-x, pushed (its PR's head). */
const prdBranch = () => {
  git("checkout", "-qb", "prd/throwaway-x");
  commit({ "web/b.ts": "2" }, "work on throwaway-x");
  git("checkout", "-q", "dev");
  git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
  git("push", "-q", "origin", "prd/throwaway-x");
};

beforeEach(() => {
  // Origin copies the queue file as the quarantine commit arrives on its dev.
  const hook = join(root, "origin.git", "hooks", "post-receive");
  writeFileSync(
    hook,
    `#!/usr/bin/env bash
while read -r _ new ref; do
  [[ $ref == refs/heads/dev ]] || continue
  if git log -1 --format=%s "$new" | grep -qF "${DROPPED}"; then cp "${queueFile}" "${join(root, "at-quarantine.json")}"; fi
done
`,
  );
  chmodSync(hook, 0o755);
});

describe("landing/land.sh's quarantine commit in the landing queue", () => {
  it("a PR landing makes it at the head, before it leaves, and the dev-sync step makes no second", () => {
    prdBranch();
    const r = land(ARGS);
    expect(r.status, out(r)).toBe(0);
    expect(merges()).toEqual(["prd/throwaway-x"]);
    // The entry was still in the queue when the commit reached origin.
    expect(snapshot().map((e) => e.branch)).toEqual(["prd/throwaway-x"]);
    expect(drops()).toHaveLength(1);
    expect(out(r).match(/dropped from /g)).toHaveLength(1);
    expect(out(r).indexOf("dropped from ")).toBeLessThan(out(r).indexOf("Landed prd/throwaway-x"));
    expect(listOnOrigin()).toBe(LEFT);
    expect(git("rev-parse", "dev")).toBe(originDev());
    expect(entries()).toEqual([]);
  });

  it("a resume cut off before it waits for the head as an ordinary entry, commits and leaves", () => {
    prdBranch();
    const cut = land(ARGS, { RISA_LAND_KILL_AT: "quarantine" });
    expect(cut.status).not.toBe(0);
    expect(merges()).toEqual(["prd/throwaway-x"]);
    expect(drops()).toEqual([]);
    emptyQueue();
    const head = joinAs("prd/throwaway-other");
    const r = drive(
      `(bash loops/landing/land.sh --resume prd/throwaway-x > "$R/x.out" 2>&1; echo $? > "$R/x.rc") &
${until(`grep -q "at place 1" "$R/x.out" 2>/dev/null`)}
sleep 0.5
[[ -e "$R/at-quarantine.json" ]] && echo "committed too soon"
node loops/landing/land-queue-cli.ts leave --id ${head.id}
wait`,
    );
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).not.toContain("committed too soon");
    expect(rc("x"), said("x")).toBe(0);
    expect(said("x")).toContain("the quarantine commit for B-1 is still owed: into the landing queue for it");
    expect(said("x")).toContain(
      "prd/throwaway-x joined fixture's landing queue at place 1 (head: prd/throwaway-other)",
    );
    const at = snapshot();
    expect(at.map((e) => e.branch)).toEqual(["prd/throwaway-x"]);
    expect(at[0].hot).toBe(false);
    expect(drops()).toHaveLength(1);
    expect(listOnOrigin()).toBe(LEFT);
    expect(entries()).toEqual([]);
  });

  it("a resume with the commit already made makes no queue call", () => {
    prdBranch();
    const cut = land(ARGS, { RISA_LAND_KILL_AT: "mark" });
    expect(cut.status).not.toBe(0);
    expect(drops()).toHaveLength(1);
    emptyQueue();
    joinAs("prd/throwaway-other");
    const held = readFileSync(queueFile, "utf8");
    const r = land(["--resume", "prd/throwaway-x"]);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("finish");
    expect(out(r)).not.toContain("landing queue");
    expect(readFileSync(queueFile, "utf8")).toBe(held);
    expect(drops()).toHaveLength(1);
  });
});

describe("landing/land.sh's local landing resume in the landing queue", () => {
  it("--resume of a landing cut off after its merge makes no queue call, while another entry is the head", () => {
    plan();
    const cut = landPlan({ RISA_LAND_KILL_AT: "push" });
    expect(cut.status).not.toBe(0);
    expect(inDev("plan/throwaway-p")).toBe(true);
    emptyQueue();
    joinAs("prd/throwaway-other");
    const held = readFileSync(queueFile, "utf8");
    const r = land(["--resume", "plan/throwaway-p"]);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("finish");
    expect(readFileSync(queueFile, "utf8")).toBe(held);
  });
});

describe("landing/land.sh's hot lane is the first admission's alone", () => {
  it("a hot landing that loses the head rejoins without hot, behind an ordinary entry that joined before it", () => {
    prdBranch();
    const r = drive(
      `(bash loops/landing/land.sh throwaway-x -m "feat(throwaway-x): t (B-1)" --no-review --by-user --hot > "$R/x.out" 2>&1; echo $? > "$R/x.rc") &
${until(`grep -q "at place 0 (the head)" "$R/x.out" 2>/dev/null`)}
node loops/landing/land-queue-cli.ts enter --branch prd/throwaway-o > "$R/o.id" 2> "$R/o.err" &
${until(`grep -q "at place 1" "$R/o.err" 2>/dev/null`)}
node "$DROP_JS" "$RISA_LAND_QUEUE_FILE" prd/throwaway-x
${until(`[[ -s "$R/o.id" ]]`)}
touch "$R/gate-open"
${until(`grep -q "at place 1 (head: prd/throwaway-o)" "$R/x.out" 2>/dev/null`)}
cp "$RISA_LAND_QUEUE_FILE" "$R/rejoined.json"
node loops/landing/land-queue-cli.ts leave --id "$(cat "$R/o.id")"
wait`,
      { GATE_HOLD: join(root, "gate-open") },
    );
    expect(r.status, out(r)).toBe(0);
    expect(rc("x"), said("x")).toBe(0);
    expect(said("x")).toContain("prd/throwaway-x joined fixture's landing queue at place 0 (the head)");
    expect(said("x")).toContain(
      "prd/throwaway-x lost the landing queue's lock before its merge: back to the landing queue",
    );
    const rejoined = JSON.parse(readFileSync(join(root, "rejoined.json"), "utf8")).entries;
    expect(rejoined.map((e) => e.branch)).toEqual(["prd/throwaway-o", "prd/throwaway-x"]);
    expect(rejoined[1].hot).toBe(false);
    expect(rejoined[1].hotBy).toBe(null);
    expect(merges()).toEqual(["prd/throwaway-x"]);
    expect(entries()).toEqual([]);
  });
});
