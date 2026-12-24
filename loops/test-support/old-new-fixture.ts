// A script of the release before and this one's, each run in a scratch repository of its own
// (rewrite-workshop-20): two live runs compared, never a stored text. `sides(tag)` unpacks the old tree once a
// file; a scenario lays the same files down in each and `both` gives what each run said and left. A test that
// takes this is its PR's evidence, removed by the next part's PR.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { stubHookConfig } from "./config-fixture.mjs";
import { unpackRelease } from "./last-release.ts";
import { copyBacklog } from "./test-backlog-files.mjs";
import { childEnv } from "./test-env.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { removeTemp, runShort, spawnGroup, tempDir } from "./test-temp.mjs";

const REPO = join(import.meta.dirname, "../..");
const DIRS = ["loops", "backlog", "ci"];

/** What a scratch repository offers a scenario: git in it, a file laid down under it, and its folders. */
export type Scratch = {
  /** the folder that holds all of it: leases/, jobs/, tmp/ and releases/ stand for the machine's */
  root: string;
  main: string;
  loops: string;
  state: string;
  git: (...args: string[]) => string;
  put: (path: string, text: string) => void;
  /** a worktree NAME on a new BRANCH from FROM */
  worktree: (name: string, branch: string, from: string) => void;
};

/** One run: a loops/ script and its arguments, more env, the folder it runs from. */
export type Run = { script: string; args?: string[]; env?: Record<string, string>; cwd?: string };

const FAKES: Record<string, string> = {
  lsof: 'for p in $(cat "$SAMPLE_STACK_STATE/listen" 2>/dev/null); do [[ "$*" == *"TCP:$p "* ]] && { echo 4242; exit 0; }; done; exit 1',
  osascript: "cat >/dev/null",
  open: "exit 0",
  pnpm: "exit 0",
  claude: 'echo "no claude here" >&2; exit 1',
};

function scratch(tree: string, scripts: string[], lay: (s: Scratch) => void) {
  const root = realpathSync(tempDir("old-new-"));
  const main = join(root, "repo");
  const [loops, state, bin] = [join(main, ".loops"), join(root, "state"), join(root, "bin")];
  for (const dir of [main, loops, state, bin, join(root, "home"), join(root, "nvm")]) mkdirSync(dir);
  // What SCRIPTS reach of the tree, by the fixtures' own walk (test-loops-files.mjs), never a list of this file's.
  copyLoops(main, {
    root: tree,
    roots: scripts.filter((f) => !f.endsWith(".sh")).map((f) => `loops/${f}`),
    extra: scripts.filter((f) => f.endsWith(".sh")),
  });
  copyBacklog(main, { root: tree });
  cpSync(join(tree, "package.json"), join(main, "package.json"));
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(root, "nvm/nvm.sh"), "nvm() { :; }\n");
  const env = childEnv({
    PATH: `${bin}:${process.env.PATH}`,
    HOME: join(root, "home"),
    NVM_DIR: join(root, "nvm"),
    TMPDIR: root,
    TZ: "UTC",
    LANG: "en_US.UTF-8",
    TRUNK: "dev",
    RISA_CONFIG: stubHookConfig(main),
    RISA_MACHINE_CONFIG: "",
    RISA_ACCOUNT_STATE: "",
    RISA_CLAUDE_BIN: join(bin, "claude"),
    RISA_ASK_NOTIFY: "",
    RISA_LOAD_GATE: "off",
    RISA_FREE_GB: "100",
    RISA_LEASE_ROOT: join(root, "leases"),
    RISA_RUN_LOG: join(root, "run.jsonl"),
    RISA_TMP_ROOT: join(root, "tmp"),
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_RELEASES_DIR: join(root, "releases"),
    SAMPLE_STACK_STATE: state,
  });
  const git = (...args: string[]) => {
    const r = runShort("git", ["-C", main, ...args], { encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return String(r.stdout).trim();
  };
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(main, path)), { recursive: true });
    writeFileSync(join(main, path), text);
  };
  git("init", "-q", "-b", "dev");
  for (const [k, v] of [
    ["user.name", "Ada"],
    ["user.email", "ada@example.com"],
    ["commit.gpgsign", "false"],
  ])
    // prettier-ignore
    git("config", k as string, v as string);
  // The tool stays out of git here, so a worktree is a few files, not all of it.
  // The command itself, which no scenario here means to reach.
  put("bin/risa", "#!/usr/bin/env bash\necho no risa here >&2\nexit 1\n");
  chmodSync(join(main, "bin/risa"), 0o755);
  put(".gitignore", [".loops/", ".env", ".sample-*", ...DIRS.map((d) => `/${d}/`)].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "chore: init");
  lay({
    root,
    main,
    loops,
    state,
    git,
    put,
    worktree: (name, branch, from) =>
      void git("worktree", "add", "-q", "-b", branch, join(loops, name), from),
  });
  return { root, main, env, git };
}

/** Every file under DIR (its worktrees' checkouts left out), path to text. */
function filesUnder(dir: string, at = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
    const path = join(at, e.name);
    if (e.isDirectory()) {
      const inside = readdirSync(join(dir, path));
      if (inside.includes(".git"))
        out[`${path}/`] = inside.filter((f: string) => !DIRS.includes(f)).join(" ");
      else if (inside.length) Object.assign(out, filesUnder(dir, path));
      else out[`${path}/`] = "";
    } else out[path] = readFileSync(join(dir, path), "utf8");
  }
  return out;
}

/** The two trees, the old one at TAG (or a commit, when no release has it yet). ALSO: scripts (paths from loops/) a scenario's own files run, or a run starts by a path the walk can't read. */
export function sides(tag: string, also: string[] = []) {
  let trees: string[] = [];
  beforeAll(() => {
    // This side is the checkout as it stands: nothing of it is copied but what a scenario's scripts reach.
    trees = [unpackRelease(tag), REPO];
  });
  afterAll(() => trees[0] && removeTemp(trees[0]));

  /**
   * RUNS in turn in a scratch repository of each side that LAY laid out: what each said and its exit, then the
   * files left under .loops/ and in the hooks' state, the branches and the worktrees. A run's own paths, pids
   * and times are written alike, since the two runs differ in nothing else that may.
   */
  return (lay: (s: Scratch) => void, runs: Run[], onFinished: OnFinished) =>
    Promise.all(trees.map((tree) => side(tree, lay, runs, also, onFinished)));
}

/** The case's own onTestFinished: cases run side by side, and the global one is whichever ends first. */
type OnFinished = (fn: () => void) => void;

/** CMD ARGS to its end, in a process group of its own. */
const ended = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; onFinished: OnFinished },
) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawnGroup(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    const said = { stdout: "", stderr: "" };
    for (const on of ["stdout", "stderr"] as const)
      child[on]?.setEncoding("utf8").on("data", (d: string) => void (said[on] += d));
    child.on("error", reject);
    child.on("close", (status: number | null) => resolve({ status, ...said }));
  });

/** One side of a scenario: RUNS in TREE's scratch repository. */
async function side(
  tree: string,
  lay: (s: Scratch) => void,
  runs: Run[],
  also: string[],
  onFinished: OnFinished,
) {
  // A script the scenario lays down itself is in neither tree: what it runs is named in ALSO.
  const reached = [...new Set([...runs.map((r) => r.script), ...also])].filter((f) =>
    existsSync(join(tree, "loops", f)),
  );
  const s = scratch(tree, reached, lay);
  const alike = (text: string) =>
    text
      .replaceAll(s.root, "<root>")
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<time>")
      .replace(/\b[0-9a-f]{40}\b/g, "<commit>")
      .replace(/"ageSecs": \d+/g, '"ageSecs": <age>')
      .replaceAll(String(process.pid), "<pid>");
  const said = [];
  for (const { script, args = [], env = {}, cwd = "." } of runs) {
    const cmd = script.endsWith(".ts") ? process.execPath : "bash";
    const at = { cwd: join(s.main, cwd), env: { ...s.env, ...env }, onFinished };
    const r = await ended(cmd, [join(s.main, "loops", script), ...args], at);
    said.push({ status: r.status, stdout: alike(r.stdout), stderr: alike(r.stderr) });
  }
  const left = {
    loops: JSON.parse(alike(JSON.stringify(filesUnder(join(s.main, ".loops"))))),
    state: filesUnder(s.env.SAMPLE_STACK_STATE as string),
    machine: ["leases", "jobs", "tmp"].flatMap((d) =>
      existsSync(join(s.root, d)) ? Object.keys(filesUnder(join(s.root, d))).map((f) => `${d}/${f}`) : [],
    ),
    refs: s.git("for-each-ref", "--format=%(refname)").split("\n"),
    worktrees: alike(s.git("worktree", "list", "--porcelain")),
  };
  removeTemp(s.root);
  return { said, left };
}
