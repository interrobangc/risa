// The throwaway repo the dispatcher's tests share (dispatch*.test.mjs): the
// dispatcher and its modules copied in, and stubs for the rest: the worktree
// command (commands/new.sh), the opener (sessions/open-session.sh), commands/rm.sh, tidy (commands/tidy-cli.ts),
// the pickup (commands/cli.ts), the backlog command (backlog.mjs, its registry rows a
// JSON file) and the tick's own read of them (backlog-read-stub.ts), the wrapper (sessions/session.sh), a stub claude (RISA_CLAUDE_BIN,
// bg-claude-stub.ts: the background launches), osascript, a load file and a
// clock file; `env` is the environment a tick runs in. A test file calls
// useDispatchRepo() once: the repo is the file's own, and each test starts with
// no worktrees, branches, records, asks or dispatcher state, the clock at T0.
// ok()'s ticks run in the test's own process, dispatch()'s and okRun()'s as the command does.
// Nothing here starts a real claude, opens a tab or reads the real load.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import "../test-support/config-fixture.mjs";
import { stubBacklogRead } from "../test-support/backlog-read-stub.ts";
import { bgCalls, bgClaudeStub } from "../test-support/bg-claude-stub.ts";
import { answerAsk } from "../attention/door.ts";
import { carryOnPrompt } from "../sessions/open-choice.ts";
import { adapterFor } from "../providers/door.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, stopGroupsUnder, tempDir } from "../test-support/test-temp.mjs";

export const HERE = new URL(".", import.meta.url).pathname;
export const git = (cwd, ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

// The stubs. Each records its arguments, one call per line, in $STUB_STATE.
const NEW_SH = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/new.calls"
[[ -z \${STUB_NEW_FAIL:-} ]] || { echo "no room" >&2; exit 1; }
if [[ -n \${STUB_NEW_MAKE:-} ]]; then
  if [[ $1 == plan ]]; then name=plan-$2; else name=$2; fi
  git worktree add -q -b "$1/$2" ".loops/$name" dev
fi
[[ -z \${STUB_NEW_FAIL_AFTER:-} ]] || { echo "migrate failed" >&2; exit 1; }
echo "made $2"
`;
// commands/rm.sh: removes the worktree and its session record, as the real one does.
const RM_SH = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/rm.calls"
if [[ $1 == plan-* ]]; then session=$1; else session=prd-$1; fi
git worktree remove --force ".loops/$1"
rm -f ".loops/.sessions/$session.json"
echo "removed $1"
`;
const OPEN_SH = `#!/usr/bin/env bash
printf '%s\\x1f' "$@" >> "$STUB_STATE/open.calls"; echo >> "$STUB_STATE/open.calls"
if [[ -n \${STUB_OPEN_FAIL:-} && " $* " == *" $STUB_OPEN_FAIL "* ]]; then echo "no tab" >&2; exit \${STUB_OPEN_EXIT:-1}; fi
echo "Reopened in the background."
`;
// prompt.sh: no prompt, so a recorded launch is one line.
const PROMPT_SH = "#!/usr/bin/env bash\n";
// session.sh: records its arguments. A background launch (--headless: a start, or a wake's
// --headless --resume, wake.ts) starts unless STUB_SESSION_FAIL, failing as headless.ts
// does; any other call fails at once, silent.
const SESSION_SH = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/session.calls"
[[ " $* " == *" --headless "* ]] || exit 1
[[ -z \${STUB_SESSION_FAIL:-} ]] || { echo "headless: $1 didn't start headless: no row in time" >&2; exit 1; }
echo "started $1 headless"
`;
const TIDY = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_STATE + "/tidy.calls", process.argv.slice(2).join(" ") + "\\n");
console.log("tidy: removed 0 safe ones");
`;
// The backlog: prd list --json prints the rows file; prd set writes flags into it; list
// --json prints the items file STUB_ITEMS names (none: no items); unblock records its
// flags in unblock.calls and prints the file STUB_UNBLOCK names (none: nothing flipped),
// or fails with STUB_UNBLOCK_FAIL.
// STUB_BACKLOG_HANG: unblock never answers (its pid in $STUB_STATE/backlog.hang).
// STUB_BACKLOG_EXIT: every command prints STUB_BACKLOG_ERR and exits with it (69: a moved
// project's hub down or not configured, backlog.mjs).
const BACKLOG = `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const file = process.env.STUB_ROWS;
const [a, b, topic, ...kv] = process.argv.slice(2);
if (process.env.STUB_BACKLOG_EXIT) {
  console.error(process.env.STUB_BACKLOG_ERR || "backlog: failed");
  process.exit(Number(process.env.STUB_BACKLOG_EXIT));
}
if (a === "unblock" && process.env.STUB_BACKLOG_HANG) {
  writeFileSync(process.env.STUB_STATE + "/backlog.hang", String(process.pid));
  setInterval(() => {}, 1000);
} else if (a === "prd" && b === "list") console.log(readFileSync(file, "utf8"));
else if (a === "list" && b === "--json")
  console.log(process.env.STUB_ITEMS ? readFileSync(process.env.STUB_ITEMS, "utf8") : "[]");
else if (a === "unblock") {
  appendFileSync(process.env.STUB_STATE + "/unblock.calls", process.argv.slice(3).join(" ") + "\\n");
  if (process.env.STUB_UNBLOCK_FAIL) {
    console.error("the backlog is locked");
    process.exit(1);
  }
  console.log(
    process.env.STUB_UNBLOCK
      ? readFileSync(process.env.STUB_UNBLOCK, "utf8")
      : JSON.stringify({ dryRun: false, items: [], warning: null, told: null }),
  );
} else if (a === "prd" && b === "set") {
  appendFileSync(process.env.STUB_STATE + "/backlog.calls", ["prd set", topic, ...kv].join(" ") + "\\n");
  if (process.env.STUB_BACKLOG_FAIL) {
    console.error("registry locked");
    process.exit(1);
  }
  const rows = JSON.parse(readFileSync(file, "utf8"));
  const row = rows.find((r) => r.topic === topic);
  for (const w of kv) {
    if (w.startsWith("flags=")) row.flags = w.slice(6).split(",").filter(Boolean);
    if (w.startsWith("flags+=")) row.flags = [...new Set([...(row.flags ?? []), ...w.slice(7).split(",")])];
  }
  writeFileSync(file, JSON.stringify(rows));
} else process.exit(2);
`;

// The pickup: the front door's `dev-sync <why>` (loops/commands/cli.ts, which the dispatcher starts as
// `node loops/commands/cli.ts …`), recorded to prd.calls; STUB_PICKUP says how it ends. A dispatcher call
// moved from prd.sh to the front door stubs here, the same way: scripts("commands/cli.ts"), a Node file
// (copyLoops wrote the real one first), its imports through process.getBuiltinModule.
const CLI_TS = `const { appendFileSync } = process.getBuiltinModule("node:fs");
appendFileSync(process.env.STUB_STATE + "/prd.calls", process.argv.slice(2).join(" ") + "\\n");
switch (process.env.STUB_PICKUP || "same") {
  case "same":
    console.log("dev-sync: dev already has origin/dev");
    break;
  case "moved":
    console.log("dev-sync: fast-forwarded dev to abc1234");
    break;
  case "refused":
    console.error("dev-sync: the main checkout is in the middle of a merge, rebase or cherry-pick (MERGE_HEAD)");
    process.exit(1);
}
`;

/**
 * The stub claude a tick runs: its session list (`agents --json`, asked on most ticks) answered
 * by the shell as bgClaudeStub's node one in DIR would, and anything else handed to that one.
 */
const claudeSh = (dir) => `#!/usr/bin/env bash
if [[ $* == "agents --json" ]]; then
  if [[ -n \${CLAUDE_CONFIG_DIR+x} ]]; then at="\\"$CLAUDE_CONFIG_DIR\\""; else at=null; fi
  echo "{\\"args\\":[\\"agents\\",\\"--json\\"],\\"configDir\\":$at}" >> "${dir}/claude-bg.calls"
  row=
  if [[ -e "${dir}/claude-bg.row.json" ]]; then row=$(<"${dir}/claude-bg.row.json"); fi
  echo "[$row]"
  exit 0
fi
exec "${dir}/claude-bg-stub" "$@"
`;

/**
 * The stub claude's name, the fixture's own (RISA-1483): a tick reads the machine's whole
 * process table for a claude under `session.sh <session>`, so a name every fixture shared
 * let one test file's stand-in (dispatch-superseded's claude under `session.sh prd-a`),
 * or another checkout's running the same tests, read as this tick's earlier session.
 */
export const CLAUDE = `claude-stub-${randomBytes(4).toString("hex")}`;
export let root, main, loops, sessions, asks, state, env, clock, rowsFile, inboxDir, claudeConfig, stubBin;
export const scripts = (f) => join(main, "loops", f);
export const calls = (f) => {
  const p = join(state, `${f}.calls`);
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
};
/**
 * Copies the hub child a live tick spawns (hub-ops.ts and all it reaches) into the fixture's repo, and
 * keeps the shell scripts already there: the copy reaches the real session.sh, which would replace its stub.
 */
export const copyHub = () => {
  const dir = join(main, "loops");
  const kept = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".sh"))
    .map((f) => [join(dir, f), readFileSync(join(dir, f))]);
  copyLoops(main, { roots: ["loops/store/hub-ops.ts"] });
  for (const [f, text] of kept) writeFileSync(f, text);
};
export const openCalls = () => calls("open").map((l) => l.split("\x1f").filter(Boolean));
/** The stub claude's calls this test (bg-claude-stub.ts bgCalls): its background launches and agents reads. */
export const claudeCalls = () => bgCalls(stubBin);
/** The push helper's background starts this test: each one's claude args (its prompt the last). */
export const helperStarts = () =>
  claudeCalls()
    .filter((c) => c.args[0] === "--bg" && c.args[c.args.indexOf("--name") + 1] === "dispatch-push")
    .map((c) => c.args);
/** A dispatch run's hard limit, scaled for the load: one that never exits (a dropped --once) fails its test, not the whole run. */
const dispatchLimit = () => scaledWait(60_000);
export const dispatch = (args = ["--once"], extra = {}, timeout = dispatchLimit()) =>
  spawnSync("node", [scripts("dispatch.mjs"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...extra },
    timeout,
    killSignal: "SIGKILL",
  });
/** The fixture's dispatcher and what its command does round a tick, loaded into this process by the first tick here. */
let loaded = null;
/** Node's own loader, as the command has: Vitest's would transform the copy's six hundred modules first. */
const load = createRequire(import.meta.url);
const dispatcherHere = () =>
  (loaded ??= {
    ...load(scripts("dispatch.mjs")),
    ...load(scripts("dispatch/log.ts")),
    ...load(scripts("dispatch/cadence.ts")),
  });
/**
 * One tick in this process with EXTRA in its environment, as the long-running dispatcher's are, printed and
 * logged as the command does: its stdout and stderr. Most of a run as a process is Node loading the dispatcher.
 * What the command does round a tick (its lock, its start and end) isn't run: that is okRun()'s and dispatch()'s.
 * Fleet's door isn't handed in, as main loads none: the fixture project has no inbox.
 */
const tickHere = (args, extra) => {
  const [stdout, stderr] = [[], []];
  const saved = { env: { ...process.env }, cwd: process.cwd(), log: console.log, error: console.error };
  const become = (vars) => {
    for (const k of Object.keys(process.env)) if (!(k in vars)) delete process.env[k];
    // An undefined one is left out, as a process started with it has none.
    for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v;
  };
  const json = args.includes("--json");
  try {
    become({ ...env, ...extra });
    process.chdir(main);
    console.log = (...words) => void stdout.push(words.join(" "));
    console.error = (...words) => void stderr.push(words.join(" "));
    const here = dispatcherHere();
    const p = here.pathsOf(main);
    const how = json ? { say: () => {} } : {};
    if (args.includes("--dry-run")) {
      const t = here.tick(p, { dryRun: true, ...how });
      if (json) console.log(JSON.stringify(t.summary ?? null));
    } else {
      const now = here.nowOf();
      const said = [];
      const t = here.tick(p, { ...how, say: (l) => void said.push(l), watcher: null });
      here.logEntry(p, t.lines, now);
      console.log(json ? JSON.stringify(t.summary ?? null) : `${here.stamp(now)} ${said.join("\n")}`);
    }
  } finally {
    Object.assign(console, { log: saved.log, error: saved.error });
    process.chdir(saved.cwd);
    become(saved.env);
  }
  const text = (lines) => lines.map((l) => `${l}\n`).join("");
  return { stdout: text(stdout), stderr: text(stderr) };
};
/** Whether a case has put another module in the copy than the setup committed: one loaded already would not be read again. */
const moduleSwapped = () =>
  spawnSync("git", ["-C", main, "diff", "--quiet", "HEAD", "--", "*.ts", "*.mjs"]).status !== 0;
/** Whether a run with ARGS and EXTRA is a tick for this process: no other flag, and the config and modules the dispatcher is loaded with. */
const ticksHere = (args, extra) =>
  !("RISA_CONFIG" in extra) &&
  args.some((a) => a === "--once" || a === "--dry-run") &&
  args.every((a) => ["--once", "--dry-run", "--json"].includes(a)) &&
  !moduleSwapped();
/** The dispatcher run with ARGS, nothing on its stderr: its stdout. A tick runs in this process, any other flag as the command. */
export const ok = (args = ["--once"], extra = {}) => {
  if (!ticksHere(args, extra)) return okRun(args, extra);
  const r = tickHere(args, extra);
  expect(r.stderr).toBe("");
  return r.stdout;
};
/** The same, always as the command, in a process of its own: for a case about the command itself. */
export const okRun = (args = ["--once"], extra = {}) => {
  const limit = dispatchLimit(); // read once: the limit applied is the one the error names
  const r = dispatch(args, extra, limit);
  if (r.error || r.signal)
    throw new Error(
      `dispatch ${args.join(" ")} didn't exit: ${r.signal ?? ""} ${r.error?.message ?? ""} (limit ${limit / 1000} s)`.replace(
        /\s+/g,
        " ",
      ),
    );
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout;
};
export const dstate = () => JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8"));
export const logText = () => readFileSync(join(loops, ".dispatch.log"), "utf8");
/** The rows `prd list --json` gives; a planned one has an item waiting unless the test says (none is spent: scheduling/pick-holds.ts spentRow). */
export const setRows = (rows) =>
  writeFileSync(
    rowsFile,
    JSON.stringify(
      rows.map((r) => ({
        flags: [],
        after: [],
        hot: [],
        waiting: r.state === "planned" ? 1 : 0,
        notes: "",
        ...r,
      })),
    ),
  );
export const setClock = (secs) => writeFileSync(clock, String(secs));
export const T0 = 1_800_000_000;
/** A managed record whose pid is long gone: a dead session. */
export const deadRecord = (name, extra = {}) => {
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, `${name}.json`),
    JSON.stringify({
      pid: 999_999,
      started: "2026-01-01T00:00:00Z",
      ended: "2026-01-01T01:00:00Z",
      managed: true,
      ...extra,
    }),
  );
};
/**
 * A stopped background session NAME (prd-<topic> or plan-<topic>), as session.sh --headless
 * records it, with its conversation's transcript: the wake after a usage limit resumes it
 * (open-choice.ts's `resume` choice). Its config folder: the one its kind gets here (HOME's).
 */
export const deadHeadless = (name, extra = {}) => {
  const [kind, ...rest] = name.split("-");
  const topic = rest.join("-");
  const sessionId = `${createHash("sha1").update(name).digest("hex").slice(0, 8)}-0000-4000-8000-000000000000`;
  const dir = join(loops, kind === "prd" ? topic : name);
  const folder = join(root, "projects", adapterFor(null).wrote.folderName(dir));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${sessionId}.jsonl`), '{"type":"user"}\n');
  deadRecord(name, {
    kind,
    topic,
    headless: "true",
    sessionId,
    bgId: sessionId.slice(0, 8),
    configDir: join(root, "home", ".claude"),
    ...extra,
  });
};
/** session.sh's launches this test that woke a stopped background session (--headless --resume). */
export const wakes = () => calls("session").filter((l) => l.includes(" --headless --resume "));
/** The launch the wake of managed session NAME (prd-<topic> or plan-<topic>) runs: its conversation, the carry-on prompt. */
export const wakeOf = (name) => {
  const [kind, ...rest] = name.split("-");
  return `${name} --headless --resume --managed -- ${carryOnPrompt(kind, rest.join("-"))}`;
};
export const worktree = (name, branch) => {
  if (!existsSync(join(loops, name)))
    git(main, "worktree", "add", "-q", "-b", branch, join(loops, name), "dev");
};
/** An ask answered at the fake clock's time, as `risa ask answer` does (attention's answerAsk; the command's own test is ask-front.test.mjs). */
export const answer = (id, text) =>
  void answerAsk(asks, id, text, { now: Number(readFileSync(clock, "utf8")) * 1000 });
export const askFile = (id) => JSON.parse(readFileSync(join(asks, `${id}.json`), "utf8"));
// A poll's wait, scaled for the machine's load (scaledWait): the same at a load of
// 15 or under, up to five times above it, so a loaded check's slow git and node
// starts don't time out a wait that passes alone (RISA-1259).
export const until = async (what, ms = 10_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** The file's throwaway repo: call once at the top of a test file. */
export function useDispatchRepo() {
  const compileCache = useCompileCache();
  beforeAll(() => {
    loaded = null;
    root = realpathSync(tempDir("dispatch-test-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    sessions = join(loops, ".sessions");
    asks = join(loops, ".asks");
    state = join(root, "state");
    clock = join(root, "clock");
    rowsFile = join(root, "rows.json");
    const bin = join(root, "bin");
    stubBin = bin;
    mkdirSync(bin);
    // The stub claude answers the background launches (`--bg`, `agents --json`, `stop`) and
    // records them in bin (bg-claude-stub.ts); under the fixture's own name.
    bgClaudeStub(bin);
    writeFileSync(join(bin, CLAUDE), claudeSh(bin));
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    // Each run once here: macOS checks a new executable on its first run, a second or
    // more under load, which the test whose tick first runs it would pay (RISA-1262).
    for (const f of [CLAUDE, "osascript"]) {
      chmodSync(join(bin, f), 0o755);
      execFileSync(join(bin, f));
    }
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    mkdirSync(join(main, "backlog"), { recursive: true });
    // The settings a headless launch reads its hook command from (launch-facts.ts launchOf).
    copyLoops(main, { extra: ["context-settings.json"] });
    writeFileSync(scripts("commands/new.sh"), NEW_SH);
    writeFileSync(scripts("sessions/open-session.sh"), OPEN_SH);
    // The wrapper the launch lines name (releaseScript finds it under sessions/): SESSION_SH;
    // a test that starts a session through it copies the real one over.
    writeFileSync(scripts("sessions/session.sh"), SESSION_SH);
    writeFileSync(scripts("prompt.sh"), PROMPT_SH);
    writeFileSync(scripts("commands/rm.sh"), RM_SH);
    writeFileSync(scripts("commands/tidy-cli.ts"), TIDY);
    writeFileSync(scripts("commands/cli.ts"), CLI_TS);
    writeFileSync(join(main, "loops/commands/backlog-front.ts"), BACKLOG);
    copyBacklog(main, { cli: false });
    stubBacklogRead(main);
    // As Risa's own package.json says of these folders: without it Node parses each module twice to tell what it is.
    for (const d of ["loops", "backlog", "ci"])
      writeFileSync(join(main, d, "package.json"), '{ "type": "module" }\n');
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    // .loops/ there from the start, as the earlier tests in one file once left it:
    // a file's first test may write its lock or state directly.
    mkdirSync(loops, { recursive: true });
    writeFileSync(join(root, "load"), "1 1 1");
    inboxDir = join(root, "home/.risa/inbox");
    claudeConfig = join(root, "claude.json");
    env = {
      ...process.env,
      // The fixture's own home, never the caller's: a tick's hub outage check writes
      // ~/.risa/hub-outage.json there (a test may pass its own HOME over it).
      HOME: join(root, "home"),
      // The repo's own main checkout, never test-setup's (hermeticEnv's `main`): a tick
      // finds the main it works in through RISA_MAIN before `git worktree list` (RISA-3665).
      RISA_MAIN: main,
      PATH: `${bin}:${process.env.PATH}`,
      RISA_CLAUDE_BIN: join(bin, CLAUDE),
      RISA_SESSIONS_DIR: "",
      RISA_ASKS_DIR: "",
      RISA_ASK_NOTIFY: "",
      RISA_REQUESTS_DIR: "",
      RISA_NOTICES_DIR: "",
      RISA_MAX_BACKLOG_SESSIONS: "",
      RISA_LOAD_FILE: join(root, "load"),
      RISA_LOAD_BUSY: "8",
      RISA_LOAD_GATE: "",
      RISA_MAX_PRDS: "",
      RISA_MAX_PLANNERS: "",
      RISA_FIXES_MIN: "",
      RISA_CLOCK_FILE: clock,
      // Off unless a test turns it on, and never the machine's real processes.
      RISA_KEEP_SESSIONS: "off",
      RISA_PROCESS_FILE: join(root, "processes"),
      // The drain: off unless a test turns it on; never the machine's own readings or landings.
      RISA_USAGE_WATCH: "off",
      RISA_USAGE_DIR: "",
      RISA_USAGE_DRAIN: "",
      RISA_USAGE_STOP: "",
      RISA_USAGE_STALE_MIN: "",
      RISA_LANDING_DIR: "",
      // The job tick: the repo's own .loops/.jobs unless a test names a folder.
      RISA_JOBS_DIR: "",
      // Off unless a test turns it on; never the machine's own inbox folder or Claude Code files.
      RISA_PICKUP_EVERY: "off",
      RISA_INBOX_DIR: inboxDir,
      RISA_CLAUDE_PROJECTS: join(root, "projects"),
      RISA_CLAUDE_CONFIG: claudeConfig,
      STUB_STATE: state,
      STUB_ROWS: rowsFile,
      // Node's compile cache, the run's where it has one (compile-cache.ts): each dispatcher run is a node start that strips
      // the types of its whole import graph, seconds alone and 10-20 s under load; the cache
      // keeps that work across the runs, a start some 2.5 times faster (RISA-4400, RISA-4426).
      ...compileCache(root),
    };
  });
  afterAll(async () => {
    // A tick starts tidy detached: one still running as its folder goes stays for hours (RISA-5254).
    await stopGroupsUnder(root);
    removeTemp(root);
  });
  beforeEach(() => {
    for (const d of [
      state,
      sessions,
      asks,
      join(loops, ".requests"),
      join(loops, ".notices"),
      join(loops, ".wave-go"),
    ])
      rmSync(d, { recursive: true, force: true });
    for (const f of [".dispatch.json", ".dispatch.log", ".dispatch.lock", ".prd-cap", ".wave-min"])
      rmSync(join(loops, f), { force: true });
    for (const w of existsSync(loops) ? readdirSync(loops) : [])
      if (!w.startsWith(".")) git(main, "worktree", "remove", "--force", join(loops, w));
    for (const b of git(main, "branch", "--format=%(refname:short)").split("\n"))
      if (b && b !== "dev") git(main, "branch", "-q", "-D", b);
    mkdirSync(state, { recursive: true });
    setClock(T0);
    setRows([]);
    writeFileSync(join(root, "processes"), "");
    rmSync(join(root, "home"), { recursive: true, force: true });
    rmSync(claudeConfig, { force: true });
    for (const f of ["claude-bg.calls", "claude-bg.row.json"]) rmSync(join(stubBin, f), { force: true });
  });
}

// The drain tests' shared helpers (dispatch-drain*.test.mjs): usage readings, live stand-in sessions, the drain's asks.
/** The live stand-in sessions a test started, killed by killProcs. */
export const procs = [];
/** Each drain test starts with no usage readings or landing markers. */
export const resetUsage = () => {
  rmSync(usageDir(), { recursive: true, force: true });
  rmSync(join(loops, ".landing"), { recursive: true, force: true });
};
export const killProcs = () => {
  for (const c of procs)
    try {
      process.kill(-c.pid, "SIGKILL");
    } catch {
      // fallback: the group is already gone
    }
  procs.length = 0;
};
export const usageDir = () => join(loops, ".usage");
export const on = { RISA_USAGE_WATCH: "" };
/** A current reading (by the fake clock) of the 5-hour window, from a session of its own. */
export const reading = (percent, resetSecs = T0 + 3600) => {
  mkdirSync(usageDir(), { recursive: true });
  writeFileSync(
    join(usageDir(), "reader.json"),
    JSON.stringify({
      session: "reader",
      windows: {
        fiveHour: {
          percent,
          at: new Date(T0 * 1000).toISOString(),
          resetsAt: new Date(resetSecs * 1000).toISOString(),
        },
      },
    }),
  );
};
export const readingOf = (name) => JSON.parse(readFileSync(join(usageDir(), `${name}.json`), "utf8"));
/** A live session on a real process (a bash loop standing in for claude). */
export const liveSession = (
  name,
  { managed = true, script = "while :; do sleep 0.2; done", ...extra } = {},
) => {
  const child = spawn("bash", ["-c", script], { detached: true, stdio: "ignore" });
  procs.push(child);
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, `${name}.json`),
    JSON.stringify({ pid: child.pid, managed, started: new Date().toISOString(), ...extra }),
  );
  return child;
};
export const gone = (child) => child.exitCode !== null || child.signalCode !== null;
export const drainAsks = () =>
  existsSync(asks)
    ? readdirSync(asks)
        .map((f) => askFile(f.replace(/\.json$/, "")))
        .filter((a) => a.session === "dispatch-usage")
    : [];
