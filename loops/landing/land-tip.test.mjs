// What land.sh does with a stage of the tip's program that fails or is stopped (landing/tip-acts.ts), the
// landing queue live: a landing end to end on test-support/land-fixture.mjs's throwaway repo, the queue
// on a file. What each stage answers is tip-judge.test.mjs's and tip-gate.test.mjs's, on plain values.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadConfig, storeNameOf } from "../config/config.ts";
import {
  GH_CI,
  GH_RUNS,
  config,
  git,
  queueFile,
  repo,
  root,
  useLandRepo,
} from "../test-support/land-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, spawnGroup } from "../test-support/test-temp.mjs";
import { lineInFile } from "./land-line.ts";

useLandRepo({ queue: true });
vi.setConfig({
  testTimeout: scaledWait(4 * BASE.testTimeout),
  hookTimeout: scaledWait(BASE.hookTimeout),
});

const GH = `#!/usr/bin/env bash
${GH_RUNS}case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo 7 ;;
  "pr merge") echo merged >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo https://example.test/pr/7; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "api -X") gh_runs "$@" ;;
  "api graphql") head=$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1)
    printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$head" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
/** The launcher land's sync runs: it names its pid and never ends by itself. */
const HANGING_SYNC = '#!/usr/bin/env bash\necho $$ > "$SYNC_PID"\nexec sleep 60\n';

const project = () => storeNameOf(loadConfig({ env: process.env }).config);
const edit = (kind, args) => lineInFile(queueFile)("landing.edit", { project: project(), edit: kind, args });
const lines = (file) =>
  existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : [];
const waiting = () =>
  existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")).entries.map((e) => e.branch) : [];
const lastEnd = () =>
  lines(join(root, "run-log.jsonl"))
    .map((line) => JSON.parse(line))
    .filter((e) => e.kind === "land-end")
    .at(-1);
const env = (extra) => ({
  ...process.env,
  PATH: `${join(root, "bin")}:${process.env.PATH}`,
  GH_CI: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  GH_MERGE_LOG: join(root, "merges.log"),
  RISA_CI_POLL: "0",
  RISA_LAND_WATCH: "off",
  RISA_LAND_QUEUE_POLL: "0.2",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LOAD_GATE: "off",
  ...extra,
});
const LAND = ["loops/landing/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t (B-1)"];
const ARGS = [...LAND, "--no-review", "--by-user"];
const land = (extra = {}) =>
  runGroup("bash", ARGS, {
    cwd: repo,
    encoding: "utf8",
    env: env(extra),
    limit: Math.ceil(scaledWait(80_000) / 1000),
  });

const write = (files, message) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", message);
};
const branch = (files) => {
  git("checkout", "-qb", "prd/throwaway-x");
  write(files, "work on throwaway-x");
  git("checkout", "-q", "dev");
  git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x");
  git("push", "-q", "origin", "prd/throwaway-x");
};
const toDev = (files) => {
  write(files, "dev moves");
  git("push", "-q", "origin", "dev");
};
const TOOL = { "loops/throwaway-tool.sh": "#!/usr/bin/env bash\necho tool\n" };

beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  const c = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(config, JSON.stringify({ ...c, commands: { ...c.commands, toolingTests: "true" } }));
});

/** Nothing merged, the queue left, the landing logged as ended. */
const leftClean = (cause) => {
  expect(lines(join(root, "merges.log"))).toEqual([]);
  expect(waiting()).toEqual([]);
  expect(lastEnd()).toMatchObject({ landed: false, cause });
};

/** The tip's CI run asked for and never ending, as a landing's env has it; `requested` says it was asked. */
const gateOut = () => {
  const at = (name) => join(root, name);
  writeFileSync(at("pending"), "");
  const verdict = { version: 1, commit: "", runId: "902", tier: "full", ranTier: "full", kind: "green" };
  const none = { flaky: [], brake: { jobs: [], tests: [], files: [] } };
  const failed = { tests: [], files: [], jobs: [], unnamedJobs: [] };
  writeFileSync(
    at("fixture.json"),
    JSON.stringify({ byCommit: {}, requested: { ...verdict, ...none, failed } }),
  );
  return { RISA_CI_POLL: "1", GH_RUN_PENDING: at("pending"), GH_CANCEL_LOG: at("cancels") };
};
const requested = () => existsSync(join(root, "fixture.json.902"));
/** This landing's gate processes that still run. */
const gates = () => {
  const running = runGroup("ps", ["-Ao", "command"], { encoding: "utf8" }).stdout;
  return running
    .split("\n")
    .filter((line) => /ci\.mjs gate prd\/throwaway-x/.test(line) && line.includes(root));
};

/** A git that fails, leaving $BROKE, where the test in COND holds. */
const gitThat = (cond) => {
  const real = runGroup("which", ["git"], { encoding: "utf8" }).stdout.trim();
  const stub = `#!/usr/bin/env bash
if [[ ${cond} ]]; then
  touch "$BROKE"
  exit 128
fi
exec ${real} "$@"
`;
  writeFileSync(join(root, "bin", "git"), stub);
  chmodSync(join(root, "bin", "git"), 0o755);
};

describe("a stage that ends with no answer", () => {
  it("after the queue's go for the merge, merges nothing and leaves the queue", () => {
    branch(TOOL);
    // Every read of the tip fails once the entry holds the queue's go.
    gitThat(
      `"$*" == *"rev-parse prd/throwaway-x" ]] && grep -q '"mergingAt": *"' "$RISA_LAND_QUEUE_FILE" 2>/dev/null && [[ -n "$BROKE"`,
    );
    const r = land({ BROKE: join(root, "broke") });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(existsSync(join(root, "broke"))).toBe(true);
    expect(r.stderr).toContain("tip-acts.ts ended (exit 1) with no answer land can read");
    leftClean("other");
  });

  it("under the gate, stops the gate and cancels its run first", async (context) => {
    branch({ "web/b.ts": "2" });
    const at = (name) => join(root, name);
    const pending = gateOut();
    gitThat(`"$*" == *"diff --name-only prd/throwaway-x...dev" && -e "$BREAKS"`);
    const child = spawnGroup("bash", ARGS, {
      cwd: repo,
      stdio: "ignore",
      env: env({
        ...pending,
        RISA_LAND_WATCH: "1",
        ...{ BREAKS: at("breaks"), BROKE: at("broke") },
      }),
      onFinished: context.onTestFinished,
    });
    const gone = new Promise((done) => child.on("exit", done));
    await expect.poll(requested, { timeout: scaledWait(30_000) }).toBe(true);
    writeFileSync(at("breaks"), "");
    toDev({ "web/z.ts": "1" });
    expect(await gone).toBe(1);
    expect(existsSync(at("broke"))).toBe(true);
    expect(lines(at("cancels"))).toHaveLength(1);
    expect(gates()).toEqual([]);
    leftClean("other");
  });
});

describe("a registry row that can't be read", () => {
  it("doesn't hide a conflict: the conflict refuses, before the queue, with no code review's round named", () => {
    branch({ "web/conflict.ts": "mine\n" });
    toDev({ "web/conflict.ts": "theirs\n" });
    const r = land({ PRD_ROW: "unread" });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toContain("web/conflict.ts");
    expect(r.stderr).toContain("to push the synced tip");
    expect(r.stdout + r.stderr).not.toContain("is the head");
    leftClean("drift");
  });
});

describe("a landing stopped by TERM", () => {
  const toScript = (child) => child.kill("SIGTERM");
  const toGroup = (child) => process.kill(-child.pid, "SIGTERM");
  const stopped = async (context, extra, ready, stop = toScript) => {
    const child = spawnGroup("bash", ARGS, {
      cwd: repo,
      stdio: "ignore",
      env: env(extra),
      onFinished: context.onTestFinished,
    });
    const gone = new Promise((done) =>
      child.on("exit", (code, signal) => done(signal === "SIGTERM" ? 143 : code)),
    );
    await expect.poll(ready, { timeout: scaledWait(30_000) }).toBe(true);
    stop(child);
    return gone;
  };

  // Its own entry has no id yet to leave by: it lapses with its lease, in two minutes.
  it("in the queue's wait, ends as not landed, the landing ahead still the head", async (context) => {
    branch(TOOL);
    await edit("join", {
      ...{
        branch: "prd/throwaway-y",
        kind: "land",
        machine: "other-machine",
        session: null,
        hot: false,
        hotBy: null,
      },
    });
    const code = await stopped(context, {}, () => waiting().includes("prd/throwaway-x"));
    expect(code).toBe(143);
    expect(lastEnd()).toMatchObject({ landed: false });
    expect(waiting()[0]).toBe("prd/throwaway-y");
  });

  it("in a sync, ends the sync too and leaves the queue", async (context) => {
    toDev({ "bin/risa": HANGING_SYNC });
    branch(TOOL);
    toDev({ "loops/throwaway-other.sh": "#!/usr/bin/env bash\necho other\n" });
    const pid = join(root, "sync-pid");
    const code = await stopped(
      context,
      { SYNC_PID: pid },
      () => existsSync(pid) && readFileSync(pid, "utf8") !== "",
    );
    expect(code).toBe(143);
    expect(alive(Number(readFileSync(pid, "utf8")))).toBe(false);
    leftClean(lastEnd().cause);
  });

  it.for([
    ["the script alone", toScript],
    ["its whole group", toGroup],
  ])("under the gate, told to %s, ends the gate and leaves the queue", async ([, stop], context) => {
    branch({ "web/b.ts": "2" });
    const pending = gateOut();
    let seen = 0;
    const waits = () => requested() && (seen = gates().length) > 0;
    const code = await stopped(context, { ...pending, RISA_LAND_WATCH: "1" }, waits, stop);
    expect(code).toBe(143);
    expect(seen).toBeGreaterThan(0);
    expect(gates()).toEqual([]);
    leftClean(lastEnd().cause);
  });
});
