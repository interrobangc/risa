// pnpm prd tidy (tidy-cli.ts) against a throwaway repo and .loops with these
// scripts copied in, the stack hooks on the sample project's stub, and fake
// lsof, osascript, pnpm, nvm and backlog: nothing here touches real containers,
// volumes, sessions, the asks queue, a real claude or GitHub.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { act, removeLease } from "./tidy-acts.ts";
import { collectTidyFacts } from "./tidy-sources.ts";
import { collectSessionTmp, processCwds, worktreeFacts } from "./tidy-sources-work.ts";
import { collectFacts } from "./inventory-facts.ts";
import { tidy as sortFacts } from "../build/tidy.ts";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { IDLE_LSOF } from "../test-support/idle-lsof.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const PLAN = `# Plan: T

## Slice 1: Merged

Stack: no · Reads: none · Tests: unit

## Slice 2: Merged, then dirty

Stack: no · Reads: none · Tests: unit

## Slice 3: Active

Stack: no · Reads: none · Tests: unit
`;

// The stub stack hook's state (stack-hook.sh): an orphan test database and the
// stack's leftovers (one volume, and an image tidy leaves to reclaim).
const ORPHANS = "sample_test_gone\n";
const LEFTOVERS =
  "volume=sample-loop9_data 300 dangling; no worktree uses sample-loop9\nimage=img1 900 dangling image\n";
// The backlog's list --json and prd list --json: nothing finished, no rows.
const FAKE_BACKLOG = 'console.log("[]");\n';

let root, main, loops, log, asks, sessions, leases, env;
const tidy = (args = []) =>
  spawnSync(process.execPath, [join(main, "loops/commands/tidy-cli.ts"), ...args], {
    cwd: main,
    encoding: "utf8",
    env,
  });
const ok = (args) => {
  const r = tidy(args);
  if (r.status !== 0) throw new Error(`tidy ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};
const filedAsks = () => (existsSync(asks) ? readdirSync(asks).filter((f) => f.endsWith(".json")) : []);
const lease = () => join(leases, "check", "1");
const waiter = () => join(leases, "check", ".waiting", "999995");
const old = (p) => utimesSync(p, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));

beforeAll(() => {
  root = realpathSync(tempDir("tidy-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  log = join(root, "calls.log");
  asks = join(root, "asks");
  sessions = join(root, "sessions");
  leases = join(root, "leases");
  const bin = join(root, "bin");
  const nvm = join(root, "nvm");
  mkdirSync(bin);
  mkdirSync(nvm);
  writeFileSync(join(bin, "pnpm"), '#!/usr/bin/env bash\necho "pnpm $*" >> "$FAKE_LOG"\n');
  writeFileSync(join(bin, "osascript"), '#!/usr/bin/env bash\necho "osascript $*" >> "$FAKE_LOG"\n');
  writeFileSync(join(bin, "claude"), '#!/usr/bin/env bash\necho "claude $*" >> "$FAKE_LOG"\n');
  // No process listens, or works in the checkout.
  writeFileSync(join(bin, "lsof"), IDLE_LSOF);
  for (const f of ["pnpm", "osascript", "claude", "lsof"]) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    NVM_DIR: nvm,
    FAKE_LOG: log,
    TRUNK: "dev",
    // The temp repo's main, named: never found through `git worktree list` (RISA-3665).
    RISA_MAIN: main,
    RISA_CLAUDE_BIN: join(bin, "claude"),
    RISA_ASKS_DIR: asks,
    RISA_ASK_NOTIFY: "",
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION: "",
    RISA_LEASE_ROOT: leases,
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_TMP_ROOT: join(root, "tmp"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    SAMPLE_STACK_STATE: join(root, "stack-state"),
    SAMPLE_STACK_LOG: log,
  };
  mkdirSync(env.SAMPLE_STACK_STATE);
  // A dead session's temp folder, two days untouched (RISA-2538).
  writeFileSync(env.RISA_MACHINE_CONFIG, JSON.stringify({ repos: [{ path: main }] }));
  mkdirSync(join(env.RISA_TMP_ROOT, "prd-gone"), { recursive: true });
  const twoDays = new Date(Date.now() - 2 * 86400_000);
  utimesSync(join(env.RISA_TMP_ROOT, "prd-gone"), twoDays, twoDays);
  writeFileSync(join(env.SAMPLE_STACK_STATE, "testdb-orphans"), ORPHANS);
  writeFileSync(join(env.SAMPLE_STACK_STATE, "leftovers"), LEFTOVERS);

  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  // The identity written in, not three `git config` processes.
  appendFileSync(
    join(main, ".git/config"),
    "[user]\n\temail = test@example.com\n\tname = Test\n[commit]\n\tgpgsign = false\n",
  );
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "backlog"), { recursive: true });
  for (const f of readdirSync(HERE).filter(loopsCopyFilter))
    copyFileSync(join(HERE, f), join(main, "loops", f));
  copyLoopsFolders(join(main, "loops"));
  // The backlog/ modules tidy-cli.ts imports (the asks move's store); backlog.mjs is the fake below.
  copyBacklog(main, { cli: false, roots: ["loops/commands/tidy-cli.ts"] });
  env.RISA_CONFIG = stubHookConfig(main);
  mkdirSync(join(main, "ci"), { recursive: true });
  for (const f of ["outstanding.mjs", "tier-data.mjs", "ci-lists.mjs"])
    copyFileSync(join(HERE, "../ci", f), join(main, "ci", f));
  fixtureTierData(main);
  writeFileSync(join(main, "loops/commands/backlog-front.ts"), FAKE_BACKLOG);
  writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\nnode_modules/\n");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/t-plan.md"), PLAN);
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  git(main, "branch", "prd/t");

  // The slice worktrees as commands/new.sh makes them here (no stack, the stub's hooks
  // write nothing into them), but with one git process each, not commands/new.sh's run
  // of bash, node and git: three of those took the hook past its limit under
  // load (RISA-1244).
  for (const n of ["1", "2", "3"])
    git(main, "worktree", "add", "-q", "-b", `slice/t/${n}`, join(loops, `t-${n}`), "prd/t");
  // Slices 1 and 2 are merged into prd/t; 2 then picks up uncommitted work.
  const prd = join(root, "prd-t");
  git(main, "worktree", "add", "-q", prd, "prd/t");
  for (const n of ["1", "2"]) {
    const dir = join(loops, `t-${n}`);
    writeFileSync(join(dir, `work-${n}.txt`), "done\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", `feat(t): slice ${n}`);
    git(prd, "merge", "--no-ff", "-q", "-m", `feat(t): merge slice ${n}`, `slice/t/${n}`);
  }
  // Their wave has landed, so nothing holds them for a fix.
  git(main, "merge", "--no-ff", "-q", "-m", "feat(t): land the wave", "prd/t");
  writeFileSync(join(loops, "t-2", "work-2.txt"), "more, not committed\n");
  // Slice 3 is active: a commit, not merged.
  writeFileSync(join(loops, "t-3", "work-3.txt"), "wip\n");
  git(join(loops, "t-3"), "add", ".");
  git(join(loops, "t-3"), "commit", "-q", "-m", "feat(t): slice 3 so far");
  // An unmerged branch with no worktree.
  git(main, "branch", "slice/t/9", "slice/t/3");
  // A dead check lease, taken an hour ago.
  mkdirSync(lease(), { recursive: true });
  writeFileSync(join(lease(), "name"), "pid=999999\nworktree=t-3\ncheck=pnpm check\n");
  old(lease());
  // A taker that died while queued for a check lease: lease.sh's own record, not a lease.
  mkdirSync(waiter(), { recursive: true });
  writeFileSync(join(waiter(), "name"), "pid=999995\nworktree=t-3\ncheck=pnpm check (waiting for a lease)\n");
  old(waiter());
  old(join(leases, "check", ".waiting"));
  // A browser-hang log from last month.
  mkdirSync(join(loops, ".browser-hangs"), { recursive: true });
  mkdirSync(join(loops, ".land-t"));
  writeFileSync(join(loops, ".browser-hangs", "t-ui-1.log"), "hung\n");
  const month = new Date(Date.now() - 30 * 86400_000);
  utimesSync(join(loops, ".browser-hangs", "t-ui-1.log"), month, month);
  // An ended session record whose worktree is gone.
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, "prd-gone.json"),
    JSON.stringify({
      pid: 999998,
      kind: "prd",
      topic: "gone",
      started: "2026-01-01T00:00:00Z",
      ended: "2026-01-01T01:00:00Z",
    }),
  );
  // An ended backlog session, which never had a worktree.
  writeFileSync(
    join(sessions, "backlog.json"),
    JSON.stringify({
      pid: 999997,
      kind: "backlog",
      started: "2026-01-01T00:00:00Z",
      ended: "2026-01-01T01:00:00Z",
    }),
  );
  // One the dispatcher keeps open: `lastUp` says where its next outage begins.
  const lastUp = "2026-01-01T00:00:00Z";
  writeFileSync(
    join(sessions, "backlog-kept.json"),
    JSON.stringify({ pid: 999996, kind: "backlog", started: lastUp, ended: "2026-01-01T01:00:00Z", lastUp }),
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("tidy (no --yes)", () => {
  it("lists the safe, ask and kept findings and changes nothing", () => {
    const out = ok([]);
    expect(out).toMatch(/^ {2}worktree +t-1 \(slice\/t\/1 is merged into prd\/t\)$/m);
    expect(out).toMatch(/^ {2}lease +.*check\/1 \(lease t-3: pnpm check: pid 999999 is gone\)$/m);
    expect(out).toMatch(/^ {2}record +prd-gone \(ended, and its worktree gone is gone\)$/m);
    expect(out).toMatch(
      /^ {2}branch +slice\/t\/9 \(no worktree, not merged into prd\/t: kept, never deleted\)$/m,
    );
    expect(out).toMatch(/^Kept:\n {2}worktree +t-2 \(.*uncommitted changes\)$/m);
    expect(out).toMatch(/^ {2}test-db +sample_test_gone \(no worktree owns it\)$/m);
    expect(out).toMatch(/^ {2}volume +sample-loop9_data \(dangling; no worktree uses sample-loop9\)$/m);
    expect(out).toMatch(/^ {2}hang-log +.*t-ui-1\.log \(30 days old\)$/m);
    expect(out).not.toMatch(/t-3 \(|img1/);
    expect(out).not.toMatch(/\.waiting/);
    expect(out).toMatch(/Nothing changed\. pnpm prd tidy --yes removes the safe ones\./);

    for (const n of ["t-1", "t-2", "t-3"]) expect(existsSync(join(loops, n))).toBe(true);
    expect(existsSync(lease())).toBe(true);
    expect(existsSync(join(sessions, "prd-gone.json"))).toBe(true);
    expect(filedAsks()).toEqual([]);
    expect(existsSync(join(loops, ".browser-hangs", "t-ui-1.log"))).toBe(true);
    // The hooks were asked with every worktree's name, a landing's own too; nothing was removed.
    expect(readFileSync(log, "utf8")).toMatch(/^test-db orphans t-1 t-2 t-3 \.land-t$/m);
    expect(readFileSync(log, "utf8")).not.toMatch(/drop-db|leftovers remove/);
  });

  it("--json gives the same lists", () => {
    const { safe, ask, kept } = JSON.parse(ok(["--json"]));
    expect(safe.map((f) => f.kind)).toEqual([
      "worktree",
      "record",
      "record",
      "lease",
      "test-db",
      "volume",
      "hang-log",
      "session-tmp",
    ]);
    expect(ask.map((f) => f.target)).toEqual(["slice/t/9"]);
    expect(kept.map((f) => f.target)).toEqual(["t-2"]);
  });
});

// RISA-4038: a list over a machine's many ended sessions ran a ps per record and walked
// each temp folder's whole tree; it timed out. Wrappers on PATH count every git, gh and ps
// call: one ended session or forty, the list makes the same calls.
describe("a list over many ended sessions", () => {
  const ENDED = 40;
  const names = Array.from({ length: ENDED }, (_, i) => `slice-back-to-normal-${i}`);
  const counted = (n) => {
    const bin = join(root, "count-bin");
    const calls = join(root, "count.log");
    mkdirSync(bin, { recursive: true });
    for (const cmd of ["git", "ps"]) {
      const real = runGroup("sh", ["-c", `command -v ${cmd}`], { encoding: "utf8", limit: 30 }).stdout.trim();
      writeFileSync(join(bin, cmd), `#!/bin/sh\necho ${cmd} >> "${calls}"\nexec ${real} "$@"\n`);
    }
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho gh >> "${calls}"\nexit 1\n`);
    for (const cmd of ["git", "ps", "gh"]) chmodSync(join(bin, cmd), 0o755);
    const twoDays = new Date(Date.now() - 2 * 86400_000);
    for (const name of names.slice(0, n)) {
      // Half ended by their session, half crashed (a pid gone, no `ended`).
      const i = Number(name.split("-").pop());
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({
          pid: 990000 + i,
          kind: "slice",
          started: "2026-01-01T00:00:00Z",
          ...(i % 2 ? {} : { ended: "2026-01-01T01:00:00Z" }),
        }),
      );
      const tmp = join(env.RISA_TMP_ROOT, name);
      mkdirSync(join(tmp, "tasks"), { recursive: true });
      writeFileSync(join(tmp, "tasks", "out.log"), "done\n");
      for (const p of [join(tmp, "tasks", "out.log"), join(tmp, "tasks"), tmp])
        utimesSync(p, twoDays, twoDays);
    }
    rmSync(calls, { force: true });
    const cli = join(main, "loops/commands/tidy-cli.ts");
    try {
      const opts = { cwd: main, encoding: "utf8", env: { ...env, PATH: `${bin}:${env.PATH}` } };
      const r = runGroup(process.execPath, [cli, "--json"], { ...opts, limit: 120 });
      expect(r.status, r.stderr).toBe(0);
      const tally = {};
      for (const c of readFileSync(calls, "utf8").split("\n").filter(Boolean)) tally[c] = (tally[c] ?? 0) + 1;
      return { tally, safe: JSON.parse(r.stdout).safe };
    } finally {
      for (const name of names) {
        rmSync(join(sessions, `${name}.json`), { force: true });
        rmSync(join(env.RISA_TMP_ROOT, name), { recursive: true, force: true });
      }
    }
  };

  it("makes as many git, gh and ps calls over forty as over two", () => {
    // Two: one ended, one crashed, so both lists probe a pid (one batched ps where the
    // platform's pids reach 990000, as Linux's do; macOS drops them unasked).
    const two = counted(2);
    const forty = counted(ENDED);
    expect(forty.tally).toEqual(two.tally);
    // Every dead session's temp folder is still listed.
    expect(forty.safe.filter((f) => f.kind === "session-tmp").map((f) => f.target)).toEqual(
      expect.arrayContaining(names),
    );
  });
});

describe("the temp folders' walk", () => {
  // Codex on PR #1008: an old folder bigger than the bound took it all, unlisted, and every
  // folder after it went unchecked on every run.
  it("ages a folder past its bound by its top level and goes on to the next", () => {
    const tmpRoot = join(root, "bounded-tmp");
    const twoDays = new Date(Date.now() - 2 * 86400_000);
    const make = (name, files) => {
      const dir = join(tmpRoot, name, "sub");
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < files; i++) writeFileSync(join(dir, `f${i}`), "x\n");
      for (const f of readdirSync(dir)) utimesSync(join(dir, f), twoDays, twoDays);
      for (const p of [dir, join(tmpRoot, name)]) utimesSync(p, twoDays, twoDays);
    };
    // Oversized first: twelve entries against a folder bound of four.
    make("a-big", 10);
    make("b-gone", 1);
    make("c-gone", 1);
    try {
      const tmp = collectSessionTmp({ main, env: { ...env, RISA_TMP_ROOT: tmpRoot }, folder: 4 });
      expect(tmp.dirs.map((d) => [d.name, !!d.shallow])).toEqual([
        ["a-big", true],
        ["b-gone", false],
        ["c-gone", false],
      ]);
      const { safe } = sortFacts({ sessionTmp: tmp });
      expect(safe.map((f) => f.target)).toEqual(["a-big", "b-gone", "c-gone"]);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("a failed process inspection", () => {
  // The whole facts once (lsof finding nothing), then for each lsof result or
  // run listing only the step that reads it: three whole passes, each dozens of
  // git and process calls, took a test past its limit under load (RISA-1244).
  // No process table: these assert only the worktrees' verdicts.
  const none = { status: 1, stdout: "", stderr: "" };
  let once;
  const facts = (lsof, outstanding = undefined) => {
    if (!once) {
      const base = collectFacts({ main, env });
      once = { base, whole: collectTidyFacts({ main, env, base, lsof: none, table: new Map() }) };
    }
    const { worktrees } = worktreeFacts({ main, base: once.base, env, lsof, outstanding });
    return { ...once.whole, worktrees };
  };
  const t1 = (lists) => [...lists.safe, ...lists.kept].find((f) => f.target === "t-1");

  it("reads lsof's output, and its empty nothing-found exit as none", () => {
    const out = "p11\nfcwd\nn/a/b\np12\nfcwd\nn/c\n";
    expect(processCwds({ status: 0, stdout: out, stderr: "" })).toEqual([
      { pid: 11, cwd: "/a/b" },
      { pid: 12, cwd: "/c" },
    ]);
    // Exit 1 with output: some processes couldn't be read; the rest still count.
    expect(processCwds({ status: 1, stdout: out, stderr: "lsof: WARNING: can't stat" })).toHaveLength(2);
    expect(processCwds({ status: 1, stdout: "", stderr: "" })).toEqual([]);
  });

  it("is unknown: missing, killed, an odd exit, or an error with nothing printed", () => {
    const enoent = Object.assign(new Error("spawnSync lsof ENOENT"), { code: "ENOENT" });
    expect(processCwds({ error: enoent, status: null })).toBeNull();
    expect(processCwds({ status: null, signal: "SIGKILL", stdout: "" })).toBeNull();
    expect(processCwds({ status: 2, stdout: "p11\nn/a\n", stderr: "" })).toBeNull();
    expect(processCwds({ status: 1, stdout: "", stderr: "lsof: illegal option" })).toBeNull();
  });

  it("keeps every worktree tidy would remove as idle, and says why", () => {
    const enoent = Object.assign(new Error("spawnSync lsof ENOENT"), { code: "ENOENT" });
    for (const [lsof, why] of [
      [{ error: enoent, status: null, stdout: "", stderr: "" }, /lsof couldn't run: spawnSync lsof ENOENT/],
      [{ status: 2, stdout: "", stderr: "lsof: boom\nmore" }, /lsof failed, exit 2: lsof: boom\)/],
      [{ status: null, signal: "SIGTERM", stdout: "", stderr: "" }, /lsof was killed \(SIGTERM\)/],
    ]) {
      const lists = sortFacts(facts(lsof));
      expect(lists.safe.some((f) => f.kind === "worktree")).toBe(false);
      expect(t1(lists)?.why).toMatch(/^slice\/t\/1 is merged into prd\/t, but its processes are unknown \(/);
      expect(t1(lists)?.why).toMatch(why);
    }
  });

  it("keeps a merged slice while its topic's run has no verdict or GitHub can't say", () => {
    const out = [{ ref: "ci/full/prd-t", name: "prd-t", sha: "a", run: 7, url: "https://ci.example/7" }];
    let lists = sortFacts(facts(none, () => out));
    expect(lists.safe.some((f) => f.target === "t-1")).toBe(false);
    expect(t1(lists)?.why).toBe(
      "slice/t/1 is merged into prd/t, but its topic's run has no verdict: ci/full/prd-t (https://ci.example/7)",
    );
    lists = sortFacts(facts(none, () => null));
    expect(t1(lists)?.why).toMatch(/GitHub can't be read/);
    const other = [{ ...out[0], ref: "ci/full/prd-other", name: "prd-other" }];
    lists = sortFacts(facts(none, () => other));
    expect(lists.safe).toContainEqual(expect.objectContaining({ kind: "worktree", target: "t-1" }));
  });

  it("an empty successful inspection still lets a merged worktree go", () => {
    const lists = sortFacts(facts(none));
    expect(lists.safe).toContainEqual(expect.objectContaining({ kind: "worktree", target: "t-1" }));
  });

  it("through the CLI: a failing lsof keeps t-1 and names why", () => {
    const bin = join(root, "bin");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\necho 'lsof: kernel says no' >&2\nexit 3\n");
    try {
      const out = ok([]);
      expect(out).toMatch(
        /^ {2}worktree +t-1 \(slice\/t\/1 is merged .*, but its processes are unknown \(lsof failed, exit 3: lsof: kernel says no\)\)$/m,
      );
      expect(out).not.toMatch(/^ {2}worktree +t-1 \(slice\/t\/1 is merged into prd\/t\)$/m);
    } finally {
      writeFileSync(join(bin, "lsof"), IDLE_LSOF);
    }
  });
});

// RISA-3821: a store topic's detached planner checkout with nothing written yet (`plans
// status`: "new store topic, no files yet", exit 0) has nothing to lose, so it goes; one
// with an unsaved file stays. The fake backlog answers `plans status` for the two topics.
describe("a detached plan checkout of a new store topic", () => {
  const STATUS = `const [, , a, b, topic] = process.argv;
if (a === "plans" && b === "status") {
  if (topic === "n") console.log("new store topic, no files yet: write n-plan.md, then plans save n");
  else { console.log("unsaved: plan"); process.exitCode = 1; }
} else console.log("[]");
`;
  it("is safe to remove with no files, kept with an unsaved one", () => {
    for (const t of ["n", "u"])
      git(main, "worktree", "add", "-q", "--detach", join(loops, `plan-${t}`), "dev");
    writeFileSync(join(main, "loops/commands/backlog-front.ts"), STATUS);
    try {
      // Through the CLI: the copied tidy-cli.ts reads the fake backlog beside it.
      const { safe, kept } = JSON.parse(ok(["--json"]));
      expect(safe).toContainEqual(expect.objectContaining({ kind: "worktree", target: "plan-n" }));
      expect(kept).not.toContainEqual(expect.objectContaining({ target: "plan-n" }));
      expect(kept).toContainEqual(
        expect.objectContaining({
          kind: "worktree",
          target: "plan-u",
          why: expect.stringContaining("unsaved: plan"),
        }),
      );
    } finally {
      writeFileSync(join(main, "loops/commands/backlog-front.ts"), FAKE_BACKLOG);
      for (const t of ["n", "u"]) git(main, "worktree", "remove", "--force", join(loops, `plan-${t}`));
    }
  });
});

describe("no TRUNK set", () => {
  it("reads the configured trunk: a slice branch in main is safe, not kept (RISA-2141)", () => {
    // A config whose trunk is main, and a main one commit past dev holding slice/u/1.
    const dir = join(root, "main-trunk");
    mkdirSync(dir, { recursive: true });
    const raw = JSON.parse(readFileSync(env.RISA_CONFIG, "utf8"));
    raw.branches.trunk = "main";
    raw.branches.protected = (raw.branches.protected ?? []).filter((b) => b !== "main");
    const config = join(dir, "risa.json");
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
    const sha = git(main, "commit-tree", "dev^{tree}", "-p", "dev", "-m", "feat(u): slice 1");
    git(main, "branch", "slice/u/1", sha);
    git(main, "branch", "main", sha);
    try {
      const { TRUNK: _, ...noTrunk } = env;
      const r = spawnSync(process.execPath, [join(main, "loops/commands/tidy-cli.ts"), "--json"], {
        cwd: main,
        encoding: "utf8",
        env: { ...noTrunk, RISA_CONFIG: config },
      });
      expect(r.status, r.stderr).toBe(0);
      // Its tip is in the configured trunk, so it is safe to delete (RISA-2112).
      const { safe } = JSON.parse(r.stdout);
      const u1 = safe.find((f) => f.target === "slice/u/1");
      expect(u1).toMatchObject({ kind: "branch", how: "git branch -d slice/u/1" });
    } finally {
      git(main, "branch", "-D", "slice/u/1", "main");
    }
  });
});

describe("a failed stack hook", () => {
  it("skips the stack's leftovers, keeps them as unchecked and lists the rest", () => {
    const before = existsSync(log) ? readFileSync(log, "utf8").length : 0;
    const facts = collectTidyFacts({ main, env: { ...env, SAMPLE_STACK_FAIL: "ready:t-3" } });
    expect(facts.volumes).toEqual([]);
    expect(facts.volumesSkipped).toMatch(/the stackReady hook failed for t-3/);
    const lists = sortFacts(facts);
    expect(lists.safe.some((f) => f.kind === "volume")).toBe(false);
    expect(lists.kept).toContainEqual(
      expect.objectContaining({ kind: "volume", why: expect.stringMatching(/^not checked: /) }),
    );
    // The leftovers weren't even asked for: nothing could be removed on their word.
    const calls = readFileSync(log, "utf8").slice(before);
    expect(calls).toMatch(/^stack status t-3$/m);
    expect(calls).not.toMatch(/^stack leftovers/m);
    expect(lists.safe).toContainEqual(expect.objectContaining({ kind: "test-db" }));
  });

  it("a failed leftovers listing gives none, and says so", () => {
    const facts = collectTidyFacts({ main, env: { ...env, SAMPLE_STACK_FAIL: "leftovers:." } });
    expect(facts.volumes).toEqual([]);
    expect(facts.volumesSkipped).toMatch(/the stackLeftovers hook failed \(stack-hook\.sh: leftovers failed/);
  });
});

describe("tidy --yes", () => {
  it("removes the merged slice worktree, the dead lease and the ended record; keeps the rest; files one report", () => {
    const out = ok(["--yes"]);
    expect(out).toMatch(/^removed worktree t-1$/m);
    expect(existsSync(join(loops, "t-1"))).toBe(false);
    expect(git(main, "branch", "--list", "slice/t/1")).toBe("");
    expect(existsSync(lease())).toBe(false);
    // The stale waiter was never listed, so --yes leaves it to lease.sh (and exits 0).
    expect(out).not.toMatch(/\.waiting|isn't a lease/);
    expect(existsSync(waiter())).toBe(true);
    expect(existsSync(join(sessions, "prd-gone.json"))).toBe(false);
    expect(existsSync(join(sessions, "backlog.json"))).toBe(false);
    expect(existsSync(join(sessions, "backlog-kept.json"))).toBe(true);
    expect(existsSync(join(env.RISA_TMP_ROOT, "prd-gone"))).toBe(false);

    // The dirty worktree, the active one and the unmerged branch stay.
    expect(readFileSync(join(loops, "t-2", "work-2.txt"), "utf8")).toMatch(/not committed/);
    expect(existsSync(join(loops, "t-3"))).toBe(true);
    expect(git(main, "branch", "--list", "slice/t/9")).toMatch(/slice\/t\/9/);

    // One report ask, with no PushNotification line (only questions push).
    const filed = filedAsks();
    expect(filed).toHaveLength(1);
    const ask = JSON.parse(readFileSync(join(asks, filed[0]), "utf8"));
    expect(ask.kind).toBe("report");
    expect(ask.topic).toBe("tidy");
    expect(ask.text).toMatch(/branch slice\/t\/9: no worktree, not merged/);
    expect(out).not.toMatch(/^Now send a PushNotification/m);

    // Through the (stub) hooks: the orphan database and the dangling volume only.
    const calls = readFileSync(log, "utf8");
    expect(calls.match(/^test-db drop-db .*/gm)).toEqual(["test-db drop-db sample_test_gone"]);
    expect(calls.match(/^stack leftovers remove .*/gm)).toEqual([
      "stack leftovers remove volume sample-loop9_data",
    ]);
    expect(existsSync(join(loops, ".browser-hangs", "t-ui-1.log"))).toBe(false);
    expect(calls).not.toMatch(/^claude /m);
  });

  it("files no report when nothing is left to ask about", () => {
    git(main, "branch", "-D", "slice/t/9");
    rmSync(asks, { recursive: true, force: true });
    const out = ok(["--yes"]);
    expect(out).toMatch(/Nothing to ask about: no report filed\./);
    expect(filedAsks()).toEqual([]);
    expect(existsSync(join(loops, "t-2"))).toBe(true);
  });

  // RISA-2612: main()'s own wiring, act(lists.safe, mainDir, lists.ask), end to end. A
  // slice/ branch whose tip is in the trunk is sorted safe; with the main checkout
  // standing elsewhere, git branch -d refuses it, and act's ask reaches the filed report.
  it("a slice/ branch git branch -d refuses reaches the filed report, and tidy exits 0", () => {
    rmSync(asks, { recursive: true, force: true });
    git(main, "branch", "elsewhere", "dev^1");
    git(main, "branch", "slice/t/7", "prd/t");
    git(main, "checkout", "-q", "elsewhere");
    try {
      ok(["--yes"]);
      expect(git(main, "branch", "--list", "slice/t/7")).toMatch(/slice\/t\/7/);
      const filed = filedAsks();
      expect(filed).toHaveLength(1);
      const ask = JSON.parse(readFileSync(join(asks, filed[0]), "utf8"));
      expect(ask.kind).toBe("report");
      expect(ask.text).toMatch(/branch slice\/t\/7\b/);
    } finally {
      git(main, "checkout", "-q", "dev");
      git(main, "branch", "-D", "elsewhere", "slice/t/7");
      rmSync(asks, { recursive: true, force: true });
    }
  });
});

describe("tidy removes a dead lease only once its holder is read again", () => {
  const second = () => join(leases, "browser", "2");
  const take = (pid) => {
    mkdirSync(second(), { recursive: true });
    writeFileSync(join(second(), "name"), `pid=${pid}\nworktree=t-3\ncheck=pnpm prd browser\n`);
    old(second());
  };
  const listed = () =>
    JSON.parse(ok(["--json"])).safe.some((/** @type {{ target: string }} */ f) => f.target === second());

  it("keeps a lease that was dead at the snapshot but taken again before the delete", () => {
    take(999999);
    expect(listed()).toBe(true);
    // Retaken in between, by a running process (this one, which has no cmd= to match).
    take(process.pid);
    expect(removeLease(second())).toBe("kept");
    expect(readFileSync(join(second(), "name"), "utf8")).toMatch(`pid=${process.pid}`);
  });

  it("removes one still dead at the delete, and leaves no takeover mutex", () => {
    take(999999);
    expect(listed()).toBe(true);
    expect(removeLease(second())).toBe("removed");
    expect(existsSync(second())).toBe(false);
    expect(existsSync(join(leases, "browser", ".takeover"))).toBe(false);
  });

  it("keeps a dead lease while another taker holds the takeover mutex", () => {
    take(999999);
    mkdirSync(join(leases, "browser", ".takeover"));
    try {
      expect(removeLease(second())).toBe("kept");
      expect(existsSync(second())).toBe(true);
    } finally {
      rmSync(join(leases, "browser", ".takeover"), { recursive: true, force: true });
      rmSync(second(), { recursive: true, force: true });
    }
  });
});

// Four items: B-1 (the running topic t) and B-2 (another topic) landed at sha,
// B-3 dropped, B-4 still waiting.
const backlogFixture = (sha) => {
  const items = [
    ["B-1", "Running topic landed", "landed", "t", sha],
    ["B-2", "Finished elsewhere", "landed", "other", sha],
    ["B-3", "Dropped from the running topic", "dropped", "t", ""],
    ["B-4", "Still waiting", "triaged", "other", ""],
  ];
  const row = ([id, title, status, prd]) => `| ${id} | bug | ${status} | ${prd} |  | ${title} |`;
  const item = ([id, title, status, prd, commit]) =>
    `### ${id} · bug · ${title}\n\n- status: ${status}\n- prd: ${prd}\n- owner:\n- commit:${commit ? ` ${commit}` : ""}\n`;
  return [
    "# Backlog\n\n## Summary\n",
    "<!-- Generated by `pnpm backlog` on every write: don't edit this table by hand. -->\n",
    [
      "| Id | Type | Status | PRD | Owner | Title |",
      "| -- | ---- | ------ | --- | ----- | ----- |",
      ...items.map(row),
    ].join("\n") + "\n",
    "## Items\n",
    items.map(item).join("\n"),
  ].join("\n");
};

// Last: it swaps the fake backlog for the real one.
describe("tidy archives finished items", () => {
  const backlogFile = () => join(main, "plans/backlog.md");
  const archiveFile = () => join(main, "plans/backlog-archive.md");
  const real = (...a) =>
    execFileSync(process.execPath, [join(main, "loops/commands/backlog-front.ts"), ...a], {
      cwd: main,
      encoding: "utf8",
      env,
    }).trim();

  // The backlog is written as the real CLI leaves it, in one commit, not built
  // with six CLI writes: each is a node start and about twenty git processes
  // (about 0.5 s alone, several seconds at load 40), which pushed this hook past
  // its 10 s (B-461, B-732). The tests below still run the real command.
  beforeAll(() => {
    copyBacklog(main);
    const sha = git(main, "rev-parse", "--short", "HEAD");
    writeFileSync(backlogFile(), backlogFixture(sha));
    git(main, "add", "backlog", "loops", "plans/backlog.md");
    git(main, "commit", "-q", "-m", "chore: the real backlog");
  });

  it("the fixture is what the backlog tool would write", () => {
    // Its own normalised copy, with the statuses it works out from git.
    expect(real("doctor")).toBe("backlog ok");
    expect(JSON.parse(real("list", "--all", "--json")).map((i) => [i.id, i.status, i.prd])).toEqual([
      ["B-1", "landed", "t"],
      ["B-2", "landed", "other"],
      ["B-3", "dropped", "t"],
      ["B-4", "triaged", "other"],
    ]);
  });

  it("--json only lists: the running topic's item kept, nothing written", () => {
    const head = git(main, "rev-parse", "HEAD");
    const { safe, kept } = JSON.parse(ok(["--json"]));
    expect(safe.find((f) => f.kind === "archive")?.ids).toEqual(["B-2", "B-3"]);
    expect(kept.find((f) => f.kind === "archive")).toMatchObject({
      target: "t: 1 item",
      why: "finished, but prd/t still has a worktree (B-1)",
    });
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(archiveFile())).toBe(false);
  });

  it("--yes archives them in one backlog commit and reports the count", () => {
    const before = Number(git(main, "rev-list", "--count", "HEAD"));
    const out = ok(["--yes"]);
    expect(out).toMatch(/^archived 2 items$/m);
    const archive = readFileSync(archiveFile(), "utf8");
    expect(archive).toMatch(/### B-2 /);
    expect(archive).toMatch(/### B-3 /);
    const left = readFileSync(backlogFile(), "utf8");
    expect(left).toMatch(/### B-1 /);
    expect(left).toMatch(/### B-4 /);
    expect(left).not.toMatch(/### B-2 |### B-3 /);
    // One write: a new commit, or folded into the backlog commit before it.
    expect(Number(git(main, "rev-list", "--count", "HEAD")) - before).toBeLessThanOrEqual(1);
    expect(git(main, "log", "-1", "--format=%B")).toContain("Backlog-Tool: archive");
  });
});

describe("the record of a session that opened since the listing", () => {
  it("stays, live or its run noted; one still dead goes", () => {
    const dir = tempDir("tidy-reopened-");
    const file = (/** @type {string} */ name) => join(dir, `${name}.json`);
    const dead = { pid: 999997, kind: "backlog", started: "2026-01-01T00:00:00Z" };
    const began = new Date(Date.now() - process.uptime() * 1000).toISOString();
    writeFileSync(file("noted"), JSON.stringify({ ...dead, lastUp: dead.started }));
    writeFileSync(file("live"), JSON.stringify({ ...dead, pid: process.pid, started: began }));
    writeFileSync(file("dead"), JSON.stringify(dead));
    try {
      const safe = ["noted", "live", "dead"].map((target) => ({ kind: "record", target, why: "ended" }));
      expect(act(safe, dir, [], { RISA_SESSIONS_DIR: dir })).toBe(0);
      expect(["noted", "live", "dead"].map((n) => existsSync(file(n)))).toEqual([true, true, false]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
