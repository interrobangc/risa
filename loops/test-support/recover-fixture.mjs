// The throwaway repo recover*.test.mjs share (`pnpm prd recover` and `pnpm prd down`:
// commands/recover.sh, commands/down.sh, commands/recover-lib.ts, commands/inventory-facts.ts, build/inventory.ts): these
// scripts copied in, real git worktrees (a PRD, its slices, a planner), slot leases,
// the sample project's stub stack hook (its state and calls shared with the fakes),
// and fake lsof, open, sleep, claude, nvm and osascript (notifications only): nothing touches real containers, servers, slots, sessions, tabs, asks or
// worktrees. The dispatcher is a node process that only sleeps, its pid in the lock;
// the fake `risa dispatch` (main/bin/risa) starts one (a minute at most). The fakes keep their state
// (running projects, listening ports) in FAKE_STATE. A describe group calls
// useRecoverRepo() once: the repo is built before its first test and removed after
// its last; the calls log is cleared before each test.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { stubHookConfig } from "./config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { displayName } from "../sessions/session-names.ts";
import { useCompileCache } from "./compile-cache.ts";
import { copyBacklog } from "./test-backlog-files.mjs";
import { MIN_CLAUDE } from "../providers/claude/version.ts";
import { copyLoopsFolders, loopsCopyFilter } from "./test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";

/** The recovery agent's Remote Control name as session.sh shows it (session-names.ts). */
export const RECOVER = displayName({
  name: "recover",
  kind: "recovery",
  remote: "recover",
  project: loadConfig().config.name,
});

const HERE = new URL("..", import.meta.url).pathname;
export const git = (cwd, ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
export const DEAD_PID = "999999"; // above macOS's and Linux's default pid_max

const FAKE_LSOF = `#!/usr/bin/env bash
echo "lsof $*" >> "$FAKE_LOG"
for p in \${FAKE_LISTEN:-} $(cat "$FAKE_STATE/listen" 2>/dev/null); do [[ "$*" == *"TCP:$p "* ]] && { echo 4242; exit 0; }; done
exit 1
`;

const FAKES = {
  // A notification (-e) logs only that: no tab is ever opened.
  osascript: `#!/usr/bin/env bash
cat >/dev/null
echo "osascript notify" >> "$FAKE_LOG"
`,
  open: `#!/usr/bin/env bash
echo "open $*" >> "$FAKE_LOG"
`,
  // A fake clock: with RISA_CLOCK_FILE, sleeping moves it on.
  sleep: `#!/usr/bin/env bash
echo "sleep $*" >> "$FAKE_LOG"
[[ -z \${RISA_CLOCK_FILE:-} ]] || echo $(($(cat "$RISA_CLOCK_FILE") + \${1%.*})) > "$RISA_CLOCK_FILE"
`,
  // The recovery agent (--remote-control): logs one line and records its cwd and
  // args, one per line, in $FAKE_STATE/agent-args. A probe (-p) fails
  // $FAKE_STATE/claude-fails times, then answers. The permission mode session.sh
  // leads with (RISA-1391) must be auto, and is dropped before the rest. --version answers
  // the minimum session.sh's gate takes (RISA-2324): this stub is claude on PATH. The settings a
  // foreground start leads with (inbox acceptance, RISA-4250) go to $FAKE_STATE/agent-settings.
  claude: `#!/usr/bin/env bash
[[ $1 != --version ]] || { echo "${MIN_CLAUDE} (Claude Code)"; exit 0; }
if [[ $1 == --settings ]]; then printf '%s\\n' "$2" > "$FAKE_STATE/agent-settings"; shift 2; fi
# The skills' folder and their allow rule (RISA-4683), dropped before the rest too.
if [[ $1 == --plugin-dir ]]; then shift 2; fi
if [[ $1 == --allowedTools=* ]]; then shift; fi
if [[ $1 == --permission-mode ]]; then
  [[ $2 == auto ]] || { echo "claude: permission mode $2, not auto" >> "$FAKE_LOG"; exit 1; }
  shift 2
fi
if [[ $1 == --settings ]]; then printf '%s\\n' "$2" > "$FAKE_STATE/agent-settings"; shift 2; fi
if [[ $1 == --bg ]]; then
  # A background start (the recovery agent, unattended): logs the same line and records its cwd and
  # args, lists a stand-in session as the daemon's row, and stops it on stop.
  lk=""; p=$(cat "$FAKE_DISPATCH_LOCK" 2>/dev/null) && kill -0 "$p" 2>/dev/null && lk=" [dispatcher locked]"
  rc=""; sid=""; nm=agent
  for ((i = 1; i < $#; i++)); do
    case \${!i} in
      --remote-control) j=$((i + 1)); rc=\${!j} ;;
      --session-id) j=$((i + 1)); sid=\${!j} ;;
      --name) j=$((i + 1)); nm=\${!j} ;;
    esac
  done
  echo "claude --remote-control $rc (agent)$lk" >> "$FAKE_LOG"
  printf '%s\\n' "$PWD" "$@" > "$FAKE_STATE/agent-args"
  node -e "setTimeout(() => {}, 60000)" </dev/null >/dev/null 2>&1 &
  echo $! >> "$FAKE_STATE/dispatchers"
  printf '[{"pid":%s,"id":"%s","cwd":"%s","kind":"background","startedAt":%s,"sessionId":"%s","name":"%s","status":"busy","state":"working"}]\\n' "$!" "\${sid:0:8}" "$PWD" "$(($(date +%s) * 1000))" "$sid" "$nm" > "$FAKE_STATE/row.json"
  echo "backgrounded · \${sid:0:8} · $nm"
  exit 0
fi
if [[ $1 == agents ]]; then cat "$FAKE_STATE/row.json" 2>/dev/null || echo "[]"; exit 0; fi
if [[ $1 == stop ]]; then rm -f "$FAKE_STATE/row.json"; exit 0; fi
if [[ $1 == --remote-control ]]; then
  lk=""; p=$(cat "$FAKE_DISPATCH_LOCK" 2>/dev/null) && kill -0 "$p" 2>/dev/null && lk=" [dispatcher locked]"
  echo "claude --remote-control $2 (agent)$lk" >> "$FAKE_LOG"
  printf '%s\\n' "$PWD" "$@" > "$FAKE_STATE/agent-args"
  exit 0
fi
echo "claude $*" >> "$FAKE_LOG"
n=$(cat "$FAKE_STATE/claude-fails" 2>/dev/null || echo 0)
((n > 0)) && { echo $((n - 1)) > "$FAKE_STATE/claude-fails"; exit 1; }
exit 0
`,
};

export let root, main, loops, log, env, state;
export const recover = (args = [], extra = {}) =>
  spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "recover", ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
export const okRecover = (args, extra) => {
  const r = recover(args, extra);
  if (r.status !== 0) throw new Error(`recover ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};
export const json = (extra) => JSON.parse(okRecover(["--dry-run", "--json"], extra));
export const steps = (inv) => inv.actions.map((a) => (a.target ? `${a.step} ${a.target}` : a.step));
export const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
/** Write or remove one of the stub hook's and the fakes' state files. */
export const put = (file, text) => writeFileSync(join(state, file), text);
export const drop = (...files) => {
  for (const f of files) rmSync(join(state, f), { force: true });
};

/** Every path under DIR with its size and mtime (and a directory's entries). */
export function snapshot(dir, out = new Map()) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (p === log || p === state) continue; // the fakes' own bookkeeping
    const st = lstatSync(p);
    out.set(p, `${st.isDirectory() ? "d" : "f"} ${st.size} ${st.mtimeMs}`);
    if (st.isDirectory()) snapshot(p, out);
  }
  return out;
}

export const worktree = (name, branch, from) =>
  git(main, "worktree", "add", "-q", "-b", branch, join(loops, name), from);
export const stackEnv = (name, slot) => {
  const dir = join(loops, name);
  writeFileSync(
    join(dir, ".sample-stack"),
    `project=sample-loop${slot}\nslot=${slot}\nweb_port=6${slot}73\n`,
  );
};

const compileCache = useCompileCache();

function build() {
  root = realpathSync(tempDir("recover-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  log = join(root, "calls.log");
  state = join(root, "state");
  mkdirSync(state);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const fakes = { lsof: FAKE_LSOF, ...FAKES };
  for (const [f, text] of Object.entries(fakes)) {
    writeFileSync(join(bin, f), text);
    chmodSync(join(bin, f), 0o755);
  }
  mkdirSync(join(root, "nvm"));
  writeFileSync(join(root, "nvm/nvm.sh"), "nvm() { :; }\n");
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_LOG: log,
    FAKE_STATE: state,
    SAMPLE_STACK_STATE: state,
    SAMPLE_STACK_LOG: log,
    SAMPLE_STACK_MARK: join(root, "repo/.loops/.down.json"),
    FAKE_RECORD: join(root, "repo/.loops/.down.json"),
    FAKE_DISPATCH_LOCK: join(root, "repo/.loops/.dispatch.lock"),
    NVM_DIR: join(root, "nvm"),
    TZ: "UTC",
    TRUNK: "dev",
    ...compileCache(root),
    RISA_FREE_GB: "50",
    RISA_MIN_FREE_GB: "",
    RISA_LEASE_ROOT: "",
    RISA_CLOCK_FILE: "",
    RISA_SESSIONS_DIR: "",
    RISA_LANDING_DIR: "",
    RISA_ASKS_DIR: "",
  };
  for (const k of [
    "RISA_RECOVER_PROBE_SECS",
    "RISA_RECOVER_STEP_SECS",
    "RISA_RECOVER_DISPATCH_SECS",
    "SAMPLE_STACK_FAIL",
  ])
    delete env[k];

  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  for (const f of readdirSync(HERE).filter(loopsCopyFilter))
    copyFileSync(join(HERE, f), join(main, "loops", f));
  copyLoopsFolders(join(main, "loops"));
  // The settings a headless launch reads its hook command from (launch-facts.ts launchOf).
  copyFileSync(join(HERE, "context-settings.json"), join(main, "loops/context-settings.json"));
  mkdirSync(join(main, "backlog"));
  copyBacklog(main, { cli: false });
  // `risa --no-pin dispatch`, started detached by recover: logs, and starts a stand-in dispatcher
  // that takes the lock, unless $FAKE_STATE/dispatch-fails exists.
  mkdirSync(join(main, "bin"));
  writeFileSync(
    join(main, "bin/risa"),
    `#!/usr/bin/env bash
lk=""; p=$(cat "$FAKE_DISPATCH_LOCK" 2>/dev/null) && kill -0 "$p" 2>/dev/null && lk=" [dispatcher locked]"
echo "risa $*$lk" >> "$FAKE_LOG"; printf '%s\\n' "$PWD $0 $*" > "$FAKE_STATE/dispatch-line"
echo "\${RISA_NO_HAND_OVER-unset}" > "$FAKE_STATE/dispatch-mark"
if [[ \${@: -1} == --restart && \${@: -2:1} == dispatch && ! -f $FAKE_STATE/dispatch-fails ]]; then
  node -e "setTimeout(() => {}, 60000)" </dev/null >/dev/null 2>&1 &
  echo $! >> "$FAKE_STATE/dispatchers"; echo $! > "$FAKE_DISPATCH_LOCK"
fi
`,
    { mode: 0o755 },
  );
  env.RISA_CONFIG = stubHookConfig(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.sample-*\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  git(main, "branch", "prd/t");

  // t: the PRD (stack, server port); t-1: merged (stack); t-2: active (stack); t-3: stackless and
  // dirty; t-4: merged and dirty; plan-u: a planner.
  git(main, "worktree", "add", "-q", join(loops, "t"), "prd/t");
  stackEnv("t", 1);
  for (const n of [1, 2, 3, 4]) {
    worktree(`t-${n}`, `slice/t/${n}`, "prd/t");
    writeFileSync(join(loops, `t-${n}`, `s${n}.txt`), `slice ${n}\n`);
    git(join(loops, `t-${n}`), "add", ".");
    git(join(loops, `t-${n}`), "commit", "-q", "-m", `feat(t): slice ${n}`);
  }
  for (const n of [1, 4])
    git(join(loops, "t"), "merge", "-q", "--no-ff", "-m", `feat(t): slice ${n}`, `slice/t/${n}`);
  stackEnv("t-2", 2);
  stackEnv("t-1", 3);
  writeFileSync(join(loops, "t-3", "wip.txt"), "uncommitted\n");
  writeFileSync(join(loops, "t-4", "wip.txt"), "uncommitted\n");
  worktree("plan-u", "plan/u", "dev");

  // Locks: a live and a stale slot lease.
  mkdirSync(join(loops, ".slots/1"), { recursive: true });
  writeFileSync(join(loops, ".slots/1/name"), "t\n");
  mkdirSync(join(loops, ".slots/9"), { recursive: true });
  writeFileSync(join(loops, ".slots/9/name"), "gone-7\n");
}
const BUILD_MS = 60_000; // dozens of git commands, slow when pnpm check runs beside it
/** End the stand-in dispatchers the fake tab started. */
export const endDispatchers = () => {
  const f = join(state, "dispatchers");
  if (!existsSync(f)) return;
  for (const pid of readFileSync(f, "utf8").split("\n").filter(Boolean))
    try {
      process.kill(Number(pid));
    } catch {
      // fallback: already gone
    }
  rmSync(f);
};
/** The throwaway repo, built once per describe group: call at the top of each. */
export const useRecoverRepo = () => {
  beforeAll(build, BUILD_MS);
  afterAll(() => {
    endDispatchers();
    removeTemp(root);
  });
  beforeEach(() => rmSync(log, { force: true }));
};
