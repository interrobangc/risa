// The checkout the finish tests (landing/finish-cli.test.mjs, dispatch/finish-tick.test.mjs) run
// finish.ts, rm.sh and the dispatcher in: a throwaway repo with those scripts and the backlog tool
// copied in, the sample project's stack hooks, a stub claude, fake osascript and lsof, and the
// sessions, heartbeat, landing journals and asks in the throwaway folder: nothing here reads or
// touches a real session, the asks queue or GitHub.
//
// What it keeps off the clock (RISA-4580):
// - The scripts are ignored by the repo, not committed: each topic's worktree is a few files, not
//   the thousand or so of loops/.
// - lsof is a stub: finish looks up the folder of every claude on the machine, so the real one
//   would read the sessions that run beside the test; rm.sh's sweep for listeners lists every TCP one.
// - recordSession writes a session's record itself; session.sh, some four node starts, runs only
//   where a case ends the session (startSession).
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureTierData, stubHookConfig } from "./config-fixture.mjs";
import { gitInit } from "./git-init.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";
import { scaledWait } from "./test-limits.mjs";
import { copyLoops, DISPATCH_ROOTS, SESSION_SH } from "./test-loops-files.mjs";
import { runShort, spawnGroup } from "./test-temp.mjs";

/** The stub claude: says where it works and that it's ready, records a TERM (its end) and exits on it. */
const STUB = `#!/usr/bin/env bash
trap 'touch "$STUB_STATE/term-$STUB_NAME"; exit 143' TERM
pwd -P >"$STUB_STATE/cwd-$$"
echo $$ >"$STUB_STATE/pid-$STUB_NAME.tmp" && mv "$STUB_STATE/pid-$STUB_NAME.tmp" "$STUB_STATE/pid-$STUB_NAME"
for i in $(seq 1200); do sleep 0.1; done
`;

/**
 * lsof: each pid's folder (sessions.ts cwdsOf's one `-p` list): a stub claude's own, / for any other
 * process (left out, it would be an unread claude, which finish waits on); no listener is found.
 */
const LSOF = `#!/usr/bin/env bash
pid=""
while (($#)); do
  [[ $1 != -p ]] || pid=$2
  shift
done
[[ -n $pid ]] || exit 1
for p in \${pid//,/ }; do
  cwd=/
  [[ ! -f $STUB_STATE/cwd-$p ]] || cwd=$(<"$STUB_STATE/cwd-$p")
  printf 'p%s\\nfcwd\\nn%s\\n' "$p" "$cwd"
done
`;

/** A plan whose one slice is merged: nothing left to run. */
export const PLAN = `# Plan: T

## Status

| Slice | Wave | State | Merge |
| ----- | ---- | ----- | ----- |
| 1 | 1 | merged | abc |
`;

const registry = (topics: string[]) => `# Backlog tracker

Intro.

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
${topics.map((t) => `| \`${t}\` | — | — | — | landed |`).join("\n")}

## Items
`;

/** SECS scaled for the load, in whole seconds: a fraction times 1000 can be a timeout spawn refuses. */
export const scaledSecs = (secs: number) => Math.ceil(scaledWait(secs * 1000) / 1000);

/** git in CWD, its trimmed stdout; throws what it said when it fails. */
export function git(cwd: string, ...args: string[]): string {
  const r = runShort("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    limit: scaledSecs(30),
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (${r.status}): ${r.stderr}`);
  return String(r.stdout).trim();
}

/** The checkout at ROOT/repo, on dev, with TOPICS' plans and registry rows, and what env() names beside it. */
export function buildFinishRepo(root: string, topics: string[]) {
  const main = join(root, "repo");
  const bin = join(root, "bin");
  for (const d of ["bin", "state", "iTerm.app", "stack-state"]) mkdirSync(join(root, d));
  for (const [name, text] of Object.entries({
    "claude-stub": STUB,
    osascript: "#!/usr/bin/env bash\n",
    lsof: LSOF,
  })) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(root, "load"), "1 1 1");
  writeFileSync(join(root, "processes"), "");
  gitInit(["-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
  ] as const)
    git(main, "config", k, v);
  copyLoops(main, {
    roots: [...DISPATCH_ROOTS, ...SESSION_SH.roots, "loops/landing/finish.ts"],
    extra: [...SESSION_SH.extra, "commands/rm.sh", "sessions/end-session.sh"],
  });
  copyBacklog(main);
  fixtureTierData(main);
  stubHookConfig(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n/loops/\n/backlog/\n/ci/\n");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), registry(topics));
  for (const t of topics) writeFileSync(join(main, `plans/${t}-plan.md`), PLAN);
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
}

/** What a finish, an rm.sh or a dispatcher tick in ROOT runs with: hermetic, no load gate, keep-alive, usage or pickup. */
export function finishEnv(root: string, extra: Record<string, string> = {}) {
  const main = join(root, "repo");
  return {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    TRUNK: "dev",
    RISA_MAIN: main,
    RISA_CONFIG: join(main, "risa.json"),
    RISA_CLAUDE_BIN: join(root, "bin", "claude-stub"),
    RISA_ITERM_APP: join(root, "iTerm.app"),
    RISA_SESSIONS_DIR: join(main, ".loops/.sessions"),
    RISA_LANDING_DIR: join(root, "landing"),
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_ASK_NOTIFY: "",
    RISA_REQUESTS_DIR: join(root, "requests"),
    RISA_NOTICES_DIR: join(root, "notices"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_END_WAIT: String(scaledSecs(3)),
    RISA_SESSION: "",
    RISA_LOAD_FILE: join(root, "load"),
    RISA_LOAD_BUSY: "8",
    RISA_LOAD_GATE: "",
    RISA_MAX_PRDS: "",
    RISA_CLOCK_FILE: "",
    RISA_FINISH_IDLE_MIN: "",
    RISA_KEEP_SESSIONS: "off",
    RISA_PROCESS_FILE: join(root, "processes"),
    RISA_USAGE_WATCH: "off",
    RISA_USAGE_DIR: join(root, "usage"),
    RISA_PICKUP_EVERY: "off",
    RISA_STUCK_WATCH: "off",
    RISA_INBOX_DIR: join(root, "home/.risa/inbox"),
    RISA_CLAUDE_PROJECTS: join(root, "projects"),
    RISA_CLAUDE_CONFIG: join(root, "claude.json"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    BACKLOG_BY: "",
    STUB_STATE: join(root, "state"),
    // session.sh's pidfile (mktemp in $TMPDIR) goes in the fixture's dir, removed with it although
    // the test's end kills session.sh before its EXIT trap can remove the file. The dir itself, so
    // the records' folder is still in the temp dir (sessions.ts's guard).
    TMPDIR: root,
    SAMPLE_STACK_STATE: join(root, "stack-state"),
    ...extra,
  };
}

/** prd/TOPIC landed in dev, then TAIL (file to text) committed on it, checked out at .loops/TOPIC with SLOT. */
export function landedTopic(root: string, topic: string, tail: Record<string, string>, slot: string) {
  const main = join(root, "repo");
  const dir = join(main, ".loops", topic);
  git(main, "worktree", "add", "-q", "-b", `prd/${topic}`, dir, "dev");
  writeFileSync(join(dir, `${topic}.txt`), "work\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `feat(${topic}): work`);
  git(main, "merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
  for (const [f, text] of Object.entries(tail)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `docs(${topic}): landed`);
  const at = join(main, ".loops/.slots", slot);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "name"), `${topic}\n`);
  return dir;
}

/** WHAT once it holds, polled; throws past MS, scaled for the load. */
async function until<T>(what: () => T | null | false, ms = 10_000): Promise<T> {
  const end = Date.now() + scaledWait(ms);
  for (;;) {
    const got = what();
    if (got) return got;
    if (Date.now() > end) throw new Error("timed out waiting for the stub claude");
    await new Promise((r) => setTimeout(r, 20));
  }
}

type Env = ReturnType<typeof finishEnv>;
type OnFinished = (fn: () => void) => void;

/** CMD running as session prd-TOPIC in its worktree: the stub's pid once it is ready. */
async function stubIn(root: string, topic: string, env: Env, cmd: string[], onFinished: OnFinished) {
  const name = `prd-${topic}`;
  spawnGroup(cmd[0] as string, cmd.slice(1), {
    cwd: join(root, "repo/.loops", topic),
    env: { ...env, STUB_NAME: name },
    stdio: "ignore",
    limit: 600,
    onFinished,
  });
  const ready = join(root, "state", `pid-${name}`);
  return until(() => existsSync(ready) && Number(readFileSync(ready, "utf8")), 30_000);
}

/** Before the last event of idleHeartbeat's. */
const longAgo = () => new Date(Date.now() - 30 * 60_000).toISOString();

/** A heartbeat for PID of prd-TOPIC whose last event was 20 minutes ago, no call running. */
function idleHeartbeat(root: string, topic: string, pid: number) {
  const at = new Date(Date.now() - 20 * 60_000).toISOString();
  const dir = join(root, "repo/.loops/.heartbeat", `prd-${topic}`);
  mkdirSync(dir, { recursive: true });
  const times = { firstAt: at, lastStart: at, lastEnd: at, stoppedAt: at };
  writeFileSync(
    join(dir, "session.json"),
    JSON.stringify({ session: `prd-${topic}`, pid, agent: null, ...times, running: {} }),
  );
}

/** Session prd-TOPIC, the stub started by session.sh, which records it: for a case that ends it. Idle 20 minutes. */
export async function startSession(root: string, topic: string, env: Env, onFinished: OnFinished) {
  const script = join(root, "repo/loops/sessions/session.sh");
  const pid = await stubIn(root, topic, env, ["bash", script, `prd-${topic}`, "--", "x"], onFinished);
  // Opened before it fell idle, as nothing heard before that is its own (RISA-5882).
  const file = join(env.RISA_SESSIONS_DIR, `prd-${topic}.json`);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), opened: longAgo() }));
  idleHeartbeat(root, topic, pid);
}

/** Session prd-TOPIC, the stub alone with the record session.sh would write: for a case that only reads it. Idle 20 minutes. */
export async function recordSession(root: string, topic: string, env: Env, onFinished: OnFinished) {
  const started = new Date().toISOString();
  const pid = await stubIn(root, topic, env, [env.RISA_CLAUDE_BIN], onFinished);
  mkdirSync(env.RISA_SESSIONS_DIR, { recursive: true });
  const dir = join(root, "repo/.loops", topic);
  writeFileSync(
    join(env.RISA_SESSIONS_DIR, `prd-${topic}.json`),
    JSON.stringify({ pid, kind: "prd", topic, started, dir, opened: longAgo() }),
  );
  idleHeartbeat(root, topic, pid);
}

/** The asks filed in ROOT for TOPIC (every topic's without one). */
export function filedFor(root: string, topic?: string): { topic: string }[] {
  const asks = join(root, "asks");
  if (!existsSync(asks)) return [];
  return readdirSync(asks)
    .filter((f: string) => f.endsWith(".json"))
    .map((f: string) => JSON.parse(readFileSync(join(asks, f), "utf8")))
    .filter((a: { topic: string }) => topic === undefined || a.topic === topic);
}
