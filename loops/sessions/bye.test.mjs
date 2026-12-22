// `pnpm prd bye` (sessions/bye.ts): the pure verdict, then the command against a
// throwaway repo (with a bare origin) with the scripts copied in, a stub
// claude (RISA_CLAUDE_BIN, named claude-stub so no walk up finds a real
// claude) and temporary sessions, asks, notices and lease folders. Nothing here
// touches the real main checkout, origin or asks queue, and the only processes
// it signals are ones it started.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAsk, dismissAsk, getAsk } from "../asks/asks.ts";
import { byeLines, byeVerdict, jobsOf, planUnsavedOf } from "./bye.ts";
import { createNotice } from "../asks/notices.ts";
import { writeRecord } from "./sessions.ts";
import "../test-support/config-fixture.mjs";
import { standIn } from "../test-support/stand-in.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { SESSION_SH, copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";

// RISA-994: a busy machine slows every spawned node and shell, so the waits
// below scale with load (unchanged at a load of 15 or under).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** Facts for a clean prd session, with overrides. */
const facts = (over = {}) => ({
  role: "prd",
  name: "prd-w",
  topic: "w",
  sessionPid: 100,
  recorded: true,
  worktree: null,
  left: { worktrees: [], branches: [] },
  leases: [],
  jobs: [],
  asks: [],
  notices: [],
  ...over,
});
const tree = (over = {}) => ({
  path: "/r/.loops/w",
  branch: "prd/w",
  dirty: [],
  unpushed: 0,
  stack: false,
  server: false,
  ...over,
});

describe("the verdict", () => {
  it("is clean with nothing open, and releases the session's own and dead leases", () => {
    const own = {
      kind: "check",
      n: "1",
      path: "/l/check/1",
      worktree: "w",
      check: "x",
      pid: 100,
      alive: true,
    };
    const dead = { ...own, n: "2", path: "/l/check/2", pid: 7, alive: false };
    const v = byeVerdict(facts({ worktree: tree(), leases: [own, dead] }));
    expect(v.clean).toBe(true);
    expect(v.open).toEqual([]);
    expect(v.release.map((l) => l.path)).toEqual(["/l/check/1", "/l/check/2"]);
    expect(byeLines(facts(), v)).toEqual([
      "bye: prd-w (prd) is clean: nothing open; released 2 leases.",
      "Hand-off: the session ends now; say nothing after this.",
    ]);
    expect(byeLines(facts(), v, { dryRun: true })).toEqual([
      "bye: prd-w (prd) is clean: nothing open (dry run: nothing released or ended).",
    ]);
  });

  it("lists every open thing, each with how to clear it", () => {
    const f = facts({
      worktree: tree({ dirty: ["a.ts", "b.ts"], unpushed: 2, stack: true, server: true }),
      left: { worktrees: ["/r/.loops/w-1"], branches: ["slice/w/2"] },
      leases: [
        { kind: "browser", n: "1", path: "/l/b/1", worktree: "w", check: "roundtrip", pid: 9, alive: true },
      ],
      jobs: [{ pid: 12, args: "bash -c sleep 30" }],
      asks: [{ id: "a4", text: "Which one?" }],
    });
    const v = byeVerdict(f);
    expect(v.clean).toBe(false);
    expect(v.release).toEqual([]);
    expect(v.open.map((o) => o.what)).toEqual([
      "uncommitted work",
      "unpushed commits",
      "a stack still up",
      "a dev server running",
      "a worktree still out",
      "a branch not merged into the trunk",
      "a browser lease held",
      "a background job running",
      "an open question it filed",
    ]);
    const lines = byeLines(f, v);
    expect(lines[0]).toBe("bye: prd-w (prd) has 9 open things; nothing was closed:");
    expect(lines).toContain(
      "  1. uncommitted work: 2 files in /r/.loops/w (a.ts, b.ts) (commit it, or drop it on the user's word)",
    );
    expect(lines).toContain(
      "  2. unpushed commits: 2 commits on prd/w on no remote and not in the trunk (push or land them (pnpm prd pr / land), or hand them off)",
    );
    expect(lines).toContain(
      "  9. an open question it filed: a4: Which one? (wait for the answer, or dismiss it (pnpm prd asks --done a4))",
    );
    expect(lines.at(-1)).toContain(
      "Ask the user about each, one at a time: finish it, hand it off or drop it",
    );
  });

  // RISA-1507: a worktree or branch the user handed off is left out, and named as handed off.
  it("leaves out a worktree and a branch handed off, listing one that isn't", () => {
    const left = {
      worktrees: ["/r/.loops/w-1", "/r/.loops/w-2"],
      branches: ["slice/w/3", "slice/w/4"],
    };
    const f = facts({ left, handed: ["/r/.loops/w-1", "slice/w/3"] });
    const v = byeVerdict(f);
    expect(v.open.map((o) => o.detail)).toEqual(["/r/.loops/w-2", "slice/w/4"]);
    expect(v.handed).toEqual(["/r/.loops/w-1", "slice/w/3"]);
    expect(byeLines(f, v).at(-1)).toContain("pnpm prd bye --handed <path-or-branch>");

    // All handed off (a worktree by its folder's name): clean, the line naming them.
    const all = facts({ left, handed: ["w-1", "/r/.loops/w-2", "slice/w/3", "slice/w/4"] });
    const clean = byeVerdict(all);
    expect(clean.clean).toBe(true);
    expect(byeLines(all, clean)[0]).toBe(
      "bye: prd-w (prd) is clean: nothing open; handed off: /r/.loops/w-1, /r/.loops/w-2, slice/w/3, slice/w/4.",
    );
  });

  // RISA-1634: the session's own worktree handed off leaves out its unpushed commits, not its uncommitted work.
  it("leaves out the unpushed commits of its own worktree handed off by branch or path", () => {
    const hotfix = (over = {}) =>
      facts({
        role: "hotfix",
        name: "hotfix-x",
        topic: "x",
        worktree: tree({ path: "/r/.loops/hotfix-x", branch: "hotfix/x", unpushed: 1 }),
        ...over,
      });
    const byBranch = hotfix({ handed: ["hotfix/x"] });
    const v = byeVerdict(byBranch);
    expect(v.clean).toBe(true);
    expect(v.handed).toEqual(["hotfix/x"]);
    expect(byeLines(byBranch, v)[0]).toBe(
      "bye: hotfix-x (hotfix) is clean: nothing open; handed off: hotfix/x.",
    );

    for (const name of ["/r/.loops/hotfix-x", "hotfix-x"]) {
      const byPath = hotfix({ handed: [name] });
      const p = byeVerdict(byPath);
      expect(p.clean).toBe(true);
      expect(p.handed).toEqual(["/r/.loops/hotfix-x"]);
      expect(byeLines(byPath, p)[0]).toBe(
        "bye: hotfix-x (hotfix) is clean: nothing open; handed off: /r/.loops/hotfix-x.",
      );
    }

    // Not handed: the commits stay open.
    const kept = byeVerdict(hotfix());
    expect(kept.clean).toBe(false);
    expect(kept.open.map((o) => o.what)).toEqual(["unpushed commits"]);

    // Handed with uncommitted files: those stay open.
    const dirty = byeVerdict(
      hotfix({
        handed: ["hotfix/x"],
        worktree: tree({ path: "/r/.loops/hotfix-x", branch: "hotfix/x", unpushed: 1, dirty: ["a.ts"] }),
      }),
    );
    expect(dirty.clean).toBe(false);
    expect(dirty.open.map((o) => o.what)).toEqual(["uncommitted work"]);
    expect(dirty.handed).toEqual(["hotfix/x"]);
  });

  it("holds an orchestrator's unsaved plan open, naming the save, even with its worktree handed off", () => {
    const f = facts({ worktree: tree(), planUnsaved: true });
    const v = byeVerdict(f);
    expect(v.clean).toBe(false);
    expect(v.open).toEqual([
      {
        what: "the plan unsaved",
        detail: "w's pulled plan in /r/.loops/w differs from the store's",
        clear: "pnpm backlog plans save w",
      },
    ]);
    expect(byeLines(f, v)).toContain(
      "  1. the plan unsaved: w's pulled plan in /r/.loops/w differs from the store's (pnpm backlog plans save w)",
    );

    const handed = byeVerdict(
      facts({ worktree: tree({ unpushed: 1 }), planUnsaved: true, handed: ["prd/w"] }),
    );
    expect(handed.open.map((o) => o.what)).toEqual(["the plan unsaved"]);
    expect(handed.handed).toEqual(["prd/w"]);

    // Saved, and nothing else open: clean.
    expect(byeVerdict(facts({ worktree: tree(), planUnsaved: false })).clean).toBe(true);
  });

  it("holds an orchestrator open while a slice of its topic is still out", () => {
    const v = byeVerdict(facts({ worktree: tree(), left: { worktrees: ["/r/.loops/w-2"], branches: [] } }));
    expect(v.clean).toBe(false);
    expect(v.open.map((o) => `${o.what}: ${o.detail}`)).toEqual(["a worktree still out: /r/.loops/w-2"]);
  });

  it("asks for the plan's status only for a prd session with its worktree", () => {
    const calls = [];
    const status = (topic, dir) => {
      calls.push([topic, dir]);
      return { status: 1, stdout: "unsaved: plan\n" };
    };
    for (const role of ["slice", "plan", "hotfix", "backlog", "inbox", "recovery", "session"])
      expect(planUnsavedOf(role, "w", "/r/.loops/w", status)).toBe(false);
    expect(planUnsavedOf("prd", "w", null, status)).toBe(false);
    expect(planUnsavedOf("prd", "", "/r/.loops/w", status)).toBe(false);
    expect(calls).toEqual([]);

    expect(planUnsavedOf("prd", "w", "/r/.loops/w", status)).toBe(true);
    expect(calls).toEqual([["w", "/r/.loops/w"]]);
    for (const r of [
      { status: 0, stdout: "saved\n" },
      { status: 0, stdout: "in the repo\n" },
      { status: 1, stdout: "" },
      { status: 2, stdout: "unsaved: plan\n" },
    ])
      expect(planUnsavedOf("prd", "w", "/r/.loops/w", () => r)).toBe(false);
  });

  it("counts no shell running the context hook, the settings file's own command too, as a background job", () => {
    // The hook command as the settings file sets it, read, never copied (RISA-3053).
    const settings = JSON.parse(readFileSync(new URL("../context-settings.json", import.meta.url), "utf8"));
    const settingsHook = settings.hooks.PreToolUse[0].hooks[0].command;
    expect(settingsHook).toContain("RISA_CONTEXT_HOOK");
    const hook = `/bin/sh -c [ -n "$RISA_CONTEXT_HOOK" ] && sh "$(dirname "$RISA_CONTEXT_HOOK")/context-link.sh" "$RISA_CONTEXT_HOOK" hook 2>/dev/null || true`;
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [201, { ppid: 100, args: hook }],
      [
        202,
        {
          ppid: 100,
          args: "sh /opt/risa/loops/sessions/context-link.sh /opt/risa/loops/sessions/context.mjs hook",
        },
      ],
      [203, { ppid: 100, args: "bash -c node /opt/risa/loops/sessions/context.mjs hook" }],
      [204, { ppid: 100, args: "bash -c sleep 30" }],
      [205, { ppid: 100, args: "/bin/zsh -c node my-context.mjs" }],
      [206, { ppid: 100, args: "node server.mjs" }],
      [207, { ppid: 204, args: "bash -c sleep 30" }],
      [208, { ppid: 100, args: "bash -c risa bye" }],
      [209, { ppid: 100, args: `/bin/sh -c ${settingsHook}` }],
    ]);
    expect(jobsOf(table, 100, new Set([208])).map((j) => j.pid)).toEqual([204, 205]);
  });

  it("counts a release's context hook as the hook's, whether it runs context.mjs (an older release) or context.ts", () => {
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [401, { ppid: 100, args: "bash -c node /opt/risa/v0.9.0/loops/sessions/context.mjs hook" }],
      [402, { ppid: 100, args: "bash -c node /opt/risa/v0.9.1/loops/sessions/context.ts hook" }],
      [403, { ppid: 100, args: "bash -c node my-context.ts" }],
    ]);
    expect(jobsOf(table, 100).map((j) => j.pid)).toEqual([403]);
  });

  it("counts no shell behind the context hook's guard, whatever it runs, but a job naming neither still counts", () => {
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [
        301,
        {
          ppid: 100,
          args: `/bin/sh -c [ -n "$RISA_CONTEXT_HOOK" ] && node "$RISA_CONTEXT_HOOK" hook 2>/dev/null || true`,
        },
      ],
      [
        302,
        {
          ppid: 100,
          args: `/bin/sh -c [ -n "$RISA_CONTEXT_HOOK" ] && node "$(dirname "$RISA_CONTEXT_HOOK")/usage.mjs" statusline`,
        },
      ],
      [303, { ppid: 100, args: "bash -c sleep 30" }],
      [304, { ppid: 100, args: `bash -c echo "$RISA_CONTEXT_HOOK" > /tmp/hook.txt; sleep 30` }],
      [305, { ppid: 100, args: "bash -c node context-linear.mjs" }],
    ]);
    expect(jobsOf(table, 100).map((j) => j.pid)).toEqual([303, 304, 305]);
  });

  it("counts no harness git wrapper (helpers, fsmonitor daemon) as a job, but the wrapper around anything else still counts (RISA-3283, RISA-3245)", () => {
    const wrap = `/bin/sh -c exec 3<&0; "$@" & watcher=$!; (read -r _ <&3; kill 0) & stopper=$!; wait $watcher; kill $stopper sh`;
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [
        401,
        {
          ppid: 100,
          args: `${wrap} /usr/local/bin/git -c protocol.ext.allow=never -c core.alternateRefsCommand=f() { git --git-dir="$1" for-each-ref --format='%(objectname)'; }; f for-each-ref`,
        },
      ],
      [402, { ppid: 100, args: `${wrap} git fsmonitor--daemon run` }],
      [403, { ppid: 100, args: `${wrap} /usr/bin/sleep 30` }],
      [404, { ppid: 100, args: "bash -c git push origin main" }],
      [405, { ppid: 100, args: `${wrap} /opt/bin/gitk --all` }],
    ]);
    expect(jobsOf(table, 100).map((j) => j.pid)).toEqual([403, 404, 405]);
  });

  // The harness's own wrapping of a Bash command: the snapshot, then `eval '<command>'`.
  const harness = (cmd) =>
    `/usr/local/bin/bash -c source /h/snapshot.sh 2>/dev/null || true && eval '${cmd}' < /dev/null && pwd -P >| /h/cwd`;
  const watcherTable = () =>
    new Map([
      [100, { ppid: 1, args: "claude" }],
      [501, { ppid: 100, args: "bash -c risa tend --watch" }],
      [502, { ppid: 100, args: "bash -c /opt/risa/bin/risa asks --watch" }],
      [503, { ppid: 100, args: "bash -c risa tend --watch & disown" }],
      [504, { ppid: 100, args: "bash -c /opt/risa/bin/risa asks --watch & disown" }],
      [505, { ppid: 100, args: harness("cd /r/.loops/w && risa --watch tend & disown") }],
      [506, { ppid: 100, args: "bash -c sleep 30" }],
      [507, { ppid: 100, args: "bash -c node server.mjs --watch" }],
      [508, { ppid: 100, args: "bash -c risa status" }],
      [509, { ppid: 100, args: "bash -c sleep 30; risa tend --watch" }],
      [510, { ppid: 100, args: harness("risa tend --watch && rm -rf x") }],
      [511, { ppid: 100, args: "bash -c echo risa asks --watch" }],
      [512, { ppid: 100, args: "bash -c notrisa tend --watch" }],
      [513, { ppid: 100, args: harness("cd /r/.loops/w && risa wait any --timeout 600") }],
      [514, { ppid: 100, args: harness("risa wait any && rm -rf x") }],
      [515, { ppid: 100, args: "bash -c risa wait check" }],
    ]);

  it("counts no session watcher (`risa tend --watch`, `risa asks --watch`, `risa wait any`) as a job, but any other shell, chain or --watch still counts (RISA-1768)", () => {
    expect(jobsOf(watcherTable(), 100).map((j) => j.pid)).toEqual([
      506, 507, 508, 509, 510, 511, 512, 514, 515,
    ]);
  });

  it("finds nothing open for a session holding only its tend watcher, and the job open beside a sleep (RISA-1768)", () => {
    const only = new Map([...watcherTable()].filter(([pid]) => pid === 100 || pid === 503));
    expect(byeVerdict(facts({ jobs: jobsOf(only, 100) })).open).toEqual([]);
    only.set(506, { ppid: 100, args: "bash -c sleep 30" });
    const v = byeVerdict(facts({ jobs: jobsOf(only, 100) }));
    expect(v.open.map((o) => o.what)).toEqual(["a background job running"]);
  });

  it("lists notices to read without blocking, and a slice ends nothing", () => {
    const f = facts({ role: "slice", name: "w-1", notices: [{ id: "n3", session: "prd-x", text: "sync" }] });
    const v = byeVerdict(f);
    expect(v.clean).toBe(true);
    expect(byeLines(f, v)).toEqual([
      "Notices for w to read first (none blocks):",
      "  n3 (prd-x): sync",
      "bye: w-1 (slice) is clean: nothing open.",
      "A slice has no session of its own to end: send your hand-off message now, and nothing after it.",
    ]);
  });
});

// The stub claude: waits for its record (STUB_RECORDED, a file bye() makes once it has
// written it) or, under session.sh, records itself (when STUB_NAME is set; with its dir, as
// session.sh records one, so `prd end` counts only the claude-stubs in this test's
// repo, never another test file's session under the same name), writes its pid, takes a
// lease as itself (STUB_LEASE) and starts a background job (STUB_JOB), which lives as long
// as the stub, however slow the run (RISA-4642), then runs
// bye in STUB_CWD in the background and waits for it, so a TERM lands at once.
// STUB_RM removes STUB_CWD's worktree once the stub is in it, as `rm` leaves an
// orchestrator's shell (RISA-1200).
const STUB = `#!/usr/bin/env bash
mkdir -p "$STUB_STATE"
echo "$$" > "$STUB_STATE/pid"
if [[ -n \${STUB_RECORDED:-} ]]; then until [[ -e $STUB_RECORDED ]]; do sleep 0.02; done
elif [[ -n \${STUB_NAME:-} ]]; then node "$SESSIONS_MJS" set "$STUB_NAME" pid=$$ kind="$STUB_KIND" topic="\${STUB_TOPIC:-}" started="$(date -u +%Y-%m-%dT%H:%M:%SZ)" dir="$STUB_CWD"; fi
if [[ -n \${STUB_LEASE:-} ]]; then
  mkdir -p "$RISA_LEASE_ROOT/check/1"
  printf 'kind=check\\nworktree=%s\\ncheck=stub\\npid=%s\\ncmd=claude-stub\\nstarted=1\\n' "$STUB_LEASE" "$$" > "$RISA_LEASE_ROOT/check/1/name"
fi
[[ -z \${STUB_JOB:-} ]] || { bash -c 'while kill -0 "$0"; do sleep 1; done' $$ & }
trap 'touch "$STUB_STATE/ended"; exit 143' TERM
cd "$STUB_CWD"
[[ -z \${STUB_RM:-} ]] || git -C "$STUB_MAIN" worktree remove --force "$STUB_CWD"
"$NODE" "$FRONT" bye \${STUB_ARGS:-} > "$STUB_STATE/out" 2>&1 &
wait $!
echo "$?" > "$STUB_STATE/code"
`;

let runs = 0;
let root, main, origin, loops, state, stub, env, leaseRoot, asksDir, noticesDir;
const scripts = (f) => join(main, "loops", f);

/**
 * Runs the stub to its end: the bye output, its exit code (null when the session was ended) and whether it was ended.
 * With VIA (session.sh's args: the name, its options, `--`, claude's), session.sh starts the stub as its claude.
 */
function bye(extra = {}, via = null) {
  // end-session.sh's TERM-to-KILL wait: 5 s, scaled, so a stub slow to run its TERM trap isn't killed first.
  const endWait = String(Math.round(scaledWait(5_000) / 1000));
  const [cmd, args] = via ? ["bash", [scripts("sessions/session.sh"), ...via]] : [stub, []];
  // The stub's record, written here: a node start less in each run (RISA-4642).
  const recorded = extra.STUB_NAME && !via ? join(root, `recorded-${++runs}`) : "";
  const child = spawn(cmd, args, {
    cwd: main,
    env: { ...env, RISA_END_WAIT: endWait, STUB_RECORDED: recorded, ...extra },
    stdio: "ignore",
  });
  if (recorded) {
    writeRecord(env.RISA_SESSIONS_DIR, extra.STUB_NAME, {
      pid: child.pid,
      kind: extra.STUB_KIND,
      topic: extra.STUB_TOPIC ?? "",
      started: new Date().toISOString(),
      dir: extra.STUB_CWD ?? main,
    });
    writeFileSync(recorded, "");
  }
  return new Promise((resolve) =>
    child.on("close", () => {
      const read = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), "utf8") : null);
      resolve({ out: read("out") ?? "", code: read("code")?.trim() ?? null, ended: read("ended") !== null });
    }),
  );
}
const until = async (what, ms = 10_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
};

beforeAll(() => {
  root = realpathSync(tempDir("bye-test-"));
  main = join(root, "repo");
  origin = join(root, "origin.git");
  loops = join(main, ".loops");
  state = join(root, "state");
  leaseRoot = join(root, "lease");
  asksDir = join(root, "asks");
  noticesDir = join(root, "notices");
  const bin = join(root, "bin");
  mkdirSync(bin);
  stub = join(bin, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  execFileSync("git", ["init", "-q", "--bare", origin]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  // With session.sh's entry points, for the runs it starts.
  copyLoops(main, {
    roots: [
      "loops/commands/cli.ts",
      "loops/sessions/bye.ts",
      "loops/asks/message-pickup.ts",
      ...SESSION_SH.roots,
    ],
    extra: ["sessions/end-session.sh", ...SESSION_SH.extra],
  });
  // The PRD registry's readers, which bye reads for a prd session whose worktree is gone.
  mkdirSync(join(main, "backlog"), { recursive: true });
  copyBacklog(main, { cli: false });
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), "# Backlog\n");
  writeFileSync(join(main, "notes.md"), "mine\n");
  writeFileSync(join(main, ".gitignore"), ".loops/\n.env.loop\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "--no-verify", "-m", "chore: init");
  git(main, "remote", "add", "origin", origin);
  git(main, "push", "-q", "origin", "dev");
  env = {
    ...process.env,
    TRUNK: "dev",
    RISA_CLAUDE_BIN: stub,
    RISA_SESSIONS_DIR: join(loops, ".sessions"),
    RISA_ASKS_DIR: asksDir,
    RISA_NOTICES_DIR: noticesDir,
    RISA_LEASE_ROOT: leaseRoot,
    RISA_SESSION: "",
    STUB_STATE: state,
    STUB_CWD: main,
    STUB_MAIN: main,
    FRONT: scripts("commands/cli.ts"),
    NODE: process.execPath,
    SESSIONS_MJS: scripts("sessions/sessions.ts"),
  };
}, scaledWait(60_000));
afterAll(() => removeTemp(root));
beforeEach(() => {
  for (const d of [state, leaseRoot, asksDir, noticesDir, join(loops, ".sessions")])
    rmSync(d, { recursive: true, force: true });
});

describe("pnpm prd bye", () => {
  it("a clean session prints its hand-off line, releases its leases and ends", async () => {
    createNotice(noticesDir, {
      text: "landed x: sync at your next wave boundary",
      session: "prd-x",
      topic: "w",
    });
    // Beside its own lease, one of its worktree's whose holder has ended.
    const { pid: dead } = runShort("true", []);
    mkdirSync(join(leaseRoot, "check/2"), { recursive: true });
    writeFileSync(
      join(leaseRoot, "check/2/name"),
      `kind=check\nworktree=w\ncheck=pnpm check\npid=${dead}\ncmd=true\nstarted=1\n`,
    );
    const r = await bye({ STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_LEASE: "w" });
    expect(r.ended, r.out).toBe(true);
    expect(r.code).toBeNull();
    expect(r.out).toContain("Notices for w to read first (none blocks):");
    expect(r.out).toContain("bye: prd-w (prd) is clean: nothing open; released 2 leases.");
    expect(r.out).toContain("Hand-off: the session ends now; say nothing after this.");
    expect(r.out).toMatch(/Ending prd-w \(pid \d+, from its record\)\./);
    expect(existsSync(join(leaseRoot, "check/1"))).toBe(false);
    expect(existsSync(join(leaseRoot, "check/2"))).toBe(false);
  });

  it("--dry-run on a clean session releases and ends nothing", async () => {
    const r = await bye({
      STUB_NAME: "prd-w",
      STUB_KIND: "prd",
      STUB_TOPIC: "w",
      STUB_LEASE: "w",
      STUB_ARGS: "--dry-run",
    });
    expect(r.ended).toBe(false);
    expect(r.code).toBe("0");
    expect(r.out).toContain("bye: prd-w (prd) is clean: nothing open (dry run: nothing released or ended).");
    expect(existsSync(join(leaseRoot, "check/1/name"))).toBe(true);
  });

  // RISA-4608: the daemon restarts a background session's claude under a new pid.
  it("finds a session restarted under a new pid by its session id: its role, its hand-off and its end", async () => {
    const ID = "0d5c1f6e-7a2b-4c3d-9e8f-112233445566";
    const sessionsDir = join(loops, ".sessions");
    const file = join(sessionsDir, "coordinator.json");
    const stale = { pid: 1, kind: "coordinator", sessionId: ID, dir: main, started: "2026-11-29T10:00:00Z" };
    writeRecord(sessionsDir, "coordinator", stale);
    const restarted = { STUB_NAME: "", CLAUDE_CODE_SESSION_ID: ID };
    const dry = await bye({ ...restarted, STUB_ARGS: "--hand-off --dry-run" });
    expect(dry.code, dry.out).toBe("0");
    expect(dry.out).toContain("bye: coordinator (coordinator) is clean");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(stale);
    const r = await bye(restarted);
    expect(r.ended, r.out).toBe(true);
    expect(r.out).toMatch(/Ending coordinator \(pid \d+, from its record\)\./);
    const after = JSON.parse(readFileSync(file, "utf8"));
    expect(after.pid).toBe(Number(readFileSync(join(state, "pid"), "utf8")));
    expect(after.bye).toBeTruthy();
  });

  it("lists each open thing and closes nothing; once they're cleared a second run reads clean", async () => {
    const wt = join(loops, "w");
    git(main, "worktree", "add", "-q", "-b", "prd/w", wt, "dev");
    writeFileSync(join(wt, "done.md"), "work\n");
    git(wt, "add", "done.md");
    git(wt, "commit", "-q", "--no-verify", "-m", "feat(w): done");
    writeFileSync(join(wt, "draft.md"), "half done\n");
    // A check another process runs for the worktree, live until it is ended below.
    const holder = standIn();
    mkdirSync(join(leaseRoot, "check/2"), { recursive: true });
    writeFileSync(
      join(leaseRoot, "check/2/name"),
      `kind=check\nworktree=w\ncheck=pnpm check\npid=${holder.pid}\ncmd=cat\nstarted=1\n`,
    );
    const ask = createAsk(asksDir, {
      kind: "question",
      topic: "w",
      text: "Which tier?",
      session: "prd-w",
      options: ["a", "b"],
    });
    createAsk(asksDir, {
      kind: "question",
      topic: "w",
      text: "Someone else's",
      session: "prd-x",
      options: ["a", "b"],
    });
    const head = git(wt, "rev-parse", "HEAD");

    const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_CWD: wt };
    const r = await bye({ ...session, STUB_JOB: "1" });
    expect(r.ended).toBe(false);
    expect(r.code).toBe("3");
    expect(r.out).toContain("bye: prd-w (prd) has 6 open things; nothing was closed:");
    expect(r.out).toContain(`uncommitted work: 1 file in ${wt} (draft.md)`);
    expect(r.out).toContain("unpushed commits: 1 commit on prd/w on no remote and not in the trunk");
    expect(r.out).toContain(`a worktree still out: ${wt}`);
    expect(r.out).toContain(`a check lease held: w: pnpm check (pid ${holder.pid})`);
    expect(r.out).toMatch(/a background job running: pid \d+: bash -c while kill -0 /);
    expect(r.out).toContain(`an open question it filed: ${ask.id}: Which tier?`);
    expect(r.out).not.toContain("Someone else's");
    // Nothing was discarded or released.
    expect(readFileSync(join(wt, "draft.md"), "utf8")).toBe("half done\n");
    expect(git(wt, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(leaseRoot, "check/2/name"))).toBe(true);
    expect(getAsk(asksDir, ask.id).doneAt).toBeNull();

    // Clear them: drop the worktree with its work and its branch, let the check end, dismiss the ask.
    git(main, "worktree", "remove", "--force", wt);
    git(main, "branch", "-q", "-D", "prd/w");
    process.kill(holder.pid, "SIGKILL");
    await until(() => !alive(holder.pid));
    dismissAsk(asksDir, ask.id);
    rmSync(state, { recursive: true, force: true });
    // Its close (the leases released, the session ended) is the clean session's case, above.
    const again = await bye({ ...session, STUB_CWD: main, STUB_ARGS: "--dry-run" });
    expect(again.code, again.out).toBe("0");
    expect(again.out).toContain("bye: prd-w (prd) is clean: nothing open (dry run");
  });

  // RISA-1558: a reused pid running the same command isn't the holder whose start time the lease recorded.
  it("counts a check lease held only by its holder at its recorded start time", async () => {
    const holder = standIn();
    const real = runShort("ps", ["-p", String(holder.pid), "-o", "lstart="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    })
      .stdout.trim()
      .split(/\s+/)
      .join(" ");
    const lease = (pstart) => {
      mkdirSync(join(leaseRoot, "check/2"), { recursive: true });
      writeFileSync(
        join(leaseRoot, "check/2/name"),
        `kind=check\nworktree=w\ncheck=pnpm check\npid=${holder.pid}\ncmd=cat\npstart=${pstart}\nstarted=1\n`,
      );
    };
    const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_ARGS: "--dry-run" };
    lease(real);
    const held = await bye(session);
    expect(held.out).toContain(`a check lease held: w: pnpm check (pid ${holder.pid})`);
    rmSync(state, { recursive: true, force: true });
    lease("Mon Jan  1 00:00:00 2001");
    const reused = await bye({ ...session, STUB_ARGS: "" });
    expect(reused.out).toContain("bye: prd-w (prd) is clean: nothing open; released 1 lease.");
    expect(existsSync(join(leaseRoot, "check/2"))).toBe(false);
  });

  // RISA-1200: `rm` removed the orchestrator's worktree under its shell; bye reads the
  // role from the session and the verdict from the branch and the PRD registry.
  describe("from a prd session whose worktree is gone", () => {
    const registry = (flags) =>
      writeFileSync(
        join(main, "plans/backlog.md"),
        `# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| \`g\` | ${flags} | — | — | — |\n`,
      );
    const removed = (topic) => {
      const wt = join(loops, topic);
      git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, wt, "dev");
      writeFileSync(join(wt, `${topic}.ts`), "code\n");
      git(wt, "add", ".");
      git(wt, "commit", "-q", "--no-verify", "-m", `feat(${topic}): code`);
      return wt;
    };

    it("reads clean with its branch merged and its row done, and ends", async () => {
      const wt = removed("g");
      git(main, "merge", "-q", "--no-ff", "-m", "feat(g): land", "prd/g");
      const session = { STUB_NAME: "prd-g", STUB_KIND: "prd", STUB_TOPIC: "g", STUB_CWD: wt, STUB_RM: "1" };
      try {
        // A landed branch whose row isn't done is open.
        registry("—");
        const open = await bye({ ...session, STUB_ARGS: "--dry-run" });
        expect(existsSync(wt)).toBe(false);
        expect(open.code, open.out).toBe("3");
        expect(open.out).toContain("a landed PRD whose row isn't done: g in the PRD registry");

        git(main, "worktree", "add", "-q", wt, "prd/g");
        registry("done");
        rmSync(state, { recursive: true, force: true });
        const r = await bye(session);
        expect(r.out).toContain("bye: prd-g (prd) is clean: nothing open.");
        expect(r.out).toContain("Hand-off: the session ends now; say nothing after this.");
        expect(r.ended, r.out).toBe(true);
      } finally {
        git(main, "checkout", "--", "plans/backlog.md");
        git(main, "reset", "-q", "--hard", "HEAD~1");
        git(main, "branch", "-q", "-D", "prd/g");
      }
    });

    it("lists a branch with code still unlanded; an unrecorded one takes its role from the gone folder", async () => {
      const wt = removed("h");
      try {
        const r = await bye({ STUB_CWD: wt, STUB_RM: "1", STUB_ARGS: "--dry-run" });
        expect(existsSync(wt)).toBe(false);
        expect(r.code, r.out).toBe("3");
        expect(r.out).toContain("bye: prd-h (prd) has 1 open thing; nothing was closed:");
        expect(r.out).toContain(
          "a branch not merged into the trunk: prd/h (1 commit never landed) (land it (pnpm prd land h), or hand it off)",
        );
      } finally {
        git(main, "branch", "-q", "-D", "prd/h");
      }
    });
  });

  it("--handed records a worktree handed off in the session's record; later runs leave it out", async () => {
    const wt = join(loops, "w-5");
    git(main, "worktree", "add", "-q", "-b", "slice/w/5", wt, "dev");
    try {
      const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w" };
      const open = await bye({ ...session, STUB_ARGS: "--dry-run" });
      expect(open.code, open.out).toBe("3");
      expect(open.out).toContain(`a worktree still out: ${wt}`);

      rmSync(state, { recursive: true, force: true });
      const handed = await bye({ ...session, STUB_ARGS: `--json --handed ${wt}` });
      expect(handed.code, handed.out).toBe("0");
      const rec = JSON.parse(readFileSync(join(loops, ".sessions/prd-w.json"), "utf8"));
      expect(rec.handedOff).toEqual([wt]);

      rmSync(state, { recursive: true, force: true });
      const again = await bye({ ...session, STUB_ARGS: "--dry-run" });
      expect(again.code, again.out).toBe("0");
      expect(again.out).toContain(`is clean: nothing open; handed off: ${wt} (dry run`);
    } finally {
      git(main, "worktree", "remove", "--force", wt);
      git(main, "branch", "-q", "-D", "slice/w/5");
    }
  });

  it("a new session under the name drops the last one's hand-off; a continued one keeps it (RISA-1635)", async () => {
    const wt = join(loops, "w-6");
    git(main, "worktree", "add", "-q", "-b", "slice/w/6", wt, "dev");
    try {
      const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_ARGS: "--dry-run" };
      const handOff = () => writeRecord(join(loops, ".sessions"), "prd-w", { kind: "prd", handedOff: [wt] });
      handOff();
      const fresh = await bye(session, ["prd-w", "--", "a prompt"]);
      expect(fresh.code, fresh.out).toBe("3");
      expect(fresh.out).toContain(`a worktree still out: ${wt}`);

      handOff();
      rmSync(state, { recursive: true, force: true });
      const continued = await bye(session, ["prd-w", "--", "--continue", "carry on"]);
      expect(continued.code, continued.out).toBe("0");
      expect(continued.out).toContain(`is clean: nothing open; handed off: ${wt} (dry run`);
    } finally {
      git(main, "worktree", "remove", "--force", wt);
      git(main, "branch", "-q", "-D", "slice/w/6");
    }
  });

  it("a slice reports only: it never ends the claude it runs under, and its stack is open", async () => {
    const wt = join(loops, "w-1");
    git(main, "worktree", "add", "-q", "-b", "slice/w/1", wt, "dev");
    const session = { STUB_NAME: "prd-w", STUB_KIND: "prd", STUB_TOPIC: "w", STUB_CWD: wt };
    const r = await bye(session);
    expect(r.ended).toBe(false);
    expect(r.code).toBe("0");
    expect(r.out).toContain("bye: w-1 (slice) is clean: nothing open.");
    expect(r.out).toContain("send your hand-off message now");

    writeFileSync(join(wt, ".env.loop"), "SLOT=3\n"); // (ignored, as in the repo)
    rmSync(state, { recursive: true, force: true });
    const up = await bye(session);
    expect(up.code).toBe("3");
    expect(up.out).toContain(`a stack still up: ${wt} (pnpm prd stack down)`);
    expect(up.ended).toBe(false);
    git(main, "worktree", "remove", "--force", wt);
  });

  it("a backlog session counts only the backlog files in the main checkout", async () => {
    const session = { STUB_NAME: "backlog", STUB_KIND: "backlog" };
    writeFileSync(join(main, "notes.md"), "the user's own edit\n");
    const r = await bye({ ...session, STUB_ARGS: "--dry-run" });
    expect(r.code).toBe("0");
    expect(r.out).toContain("bye: backlog (backlog) is clean");
    writeFileSync(join(main, "plans/backlog.md"), "# Backlog\n\n- half written\n");
    rmSync(state, { recursive: true, force: true });
    const dirty = await bye({ ...session, STUB_ARGS: "--dry-run" });
    expect(dirty.code).toBe("3");
    expect(dirty.out).toContain(`uncommitted work: 1 file in ${main} (plans/backlog.md)`);
    git(main, "checkout", "--", "plans/backlog.md", "notes.md");
  });

  it("a backlog session counts a project's own backlog path, and no file at the default one (RISA-4799)", async () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.paths.backlog = "work/tasks.md";
    const own = join(root, "own-paths.json");
    writeFileSync(own, JSON.stringify(config));
    const session = { STUB_NAME: "backlog", STUB_KIND: "backlog", RISA_CONFIG: own, STUB_ARGS: "--dry-run" };
    writeFileSync(join(main, "plans/backlog.md"), "# not the backlog here\n");
    const clean = await bye(session);
    expect(clean.code, clean.out).toBe("0");
    mkdirSync(join(main, "work"));
    writeFileSync(join(main, "work/tasks.md"), "# Backlog\n");
    rmSync(state, { recursive: true, force: true });
    const dirty = await bye(session);
    expect(dirty.code, dirty.out).toBe("3");
    expect(dirty.out).toContain("(work/tasks.md)");
    rmSync(join(main, "work"), { recursive: true });
    git(main, "checkout", "--", "plans/backlog.md");
  });
});
