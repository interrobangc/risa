// new-sh-fixture.ts: commands/new.sh's tests' shared fixture (commands/new*.test.mjs,
// RISA-3714): throwaway repos on dev with the stub stack hook, the env with fake pnpm, lsof,
// nvm and claude, and new.sh run in a repo.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bgCalls, bgClaudeStub, bgLaunches } from "./bg-claude-stub.ts";
import { stubHookConfig } from "./config-fixture.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "./test-loops-files.mjs";

/** loops/, whose modules a tool repo copies. */
const LOOPS = join(dirname(fileURLToPath(import.meta.url)), "..");

type Env = Record<string, string | undefined>;

/** Topic t's plan, of one slice. */
export const PLAN = `# Plan: T

## Slice 1: First

Stack: no · Reads: none · Tests: unit
`;
/** A second slice, for a plan's end. */
export const SLICE_2 = `
## Slice 2: Second

Stack: no · Reads: none · Tests: unit · Check: loops/x.test.mjs
`;

/** git ARGS in CWD, its trimmed stdout; throws on a failure. */
export const git = (cwd: string, ...a: string[]): string =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/**
 * new.sh's env under ROOT: fake pnpm, lsof and nvm (in ROOT/bin and ROOT/nvm), the stub claude
 * (bg-claude-stub.ts, ROOT/bin/claude, RISA_CLAUDE_BIN and the PATH's both: a slice's headless
 * start never reaches the real claude, RISA-4095), the stack state, leases and usage in ROOT,
 * no disk, load or usage gate; EXTRA last.
 */
export function newShEnv(root: string, extra: Env = {}): Env {
  const fakes = join(root, "bin");
  const nvm = join(root, "nvm");
  mkdirSync(fakes);
  mkdirSync(nvm);
  writeFileSync(join(fakes, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
  writeFileSync(join(fakes, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
  for (const f of ["pnpm", "lsof"]) chmodSync(join(fakes, f), 0o755);
  const claude = join(fakes, "claude");
  renameSync(bgClaudeStub(fakes), claude);
  writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
  return {
    ...process.env,
    PATH: `${fakes}:${process.env.PATH}`,
    SAMPLE_STACK_STATE: join(root, "stack-state"),
    NVM_DIR: nvm,
    RISA_FREE_GB: "100",
    RISA_MIN_FREE_GB: "",
    RISA_MAX_PRDS: "",
    RISA_LOAD_GATE: "off",
    RISA_LEASE_ROOT: join(root, "leases"),
    RISA_USAGE_DIR: join(root, "usage"),
    RISA_SESSIONS_DIR: "",
    RISA_USAGE_WATCH: "",
    RISA_USAGE_DRAIN: "",
    RISA_USAGE_STOP: "",
    RISA_USAGE_STALE_MIN: "",
    RISA_CLAUDE_BIN: claude,
    ...extra,
  };
}

/** A prompt.sh that has none. */
const NO_PROMPT = '#!/usr/bin/env bash\necho "prompt: none in this fixture" >&2\nexit 1\n';

/**
 * A repo at DIR on dev with the stub hook config (CONFIG edits its JSON), with TOOL loops/'s
 * modules and backlog/ too, and FILES (path to text), committed; then untracked db/.env and
 * web/.env. Returns the config's path.
 */
export function makeRepo(
  dir: string,
  {
    tool = false,
    config,
    files = {},
  }: {
    tool?: boolean;
    config?: (raw: Record<string, unknown>) => object;
    files?: Record<string, string>;
  } = {},
): string {
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  if (tool) {
    mkdirSync(join(dir, "loops"));
    for (const f of readdirSync(LOOPS).filter(loopsCopyFilter))
      copyFileSync(join(LOOPS, f), join(dir, "loops", f));
    copyLoopsFolders(join(dir, "loops"));
    // No slice's prompt builds here, so a start makes its worktree and opens no session; buildablePrompt lets one.
    writeFileSync(join(dir, "loops/prompt.sh"), NO_PROMPT);
    // The backlog command, for the registry commands/new.sh slice reads (lib.sh's backlog_run).
    copyBacklog(dir);
  }
  const cfg = stubHookConfig(dir);
  if (config)
    writeFileSync(cfg, `${JSON.stringify(config(JSON.parse(readFileSync(cfg, "utf8"))), null, 2)}\n`);
  writeFileSync(join(dir, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "chore: init");
  mkdirSync(join(dir, "db"), { recursive: true });
  mkdirSync(join(dir, "web"), { recursive: true });
  writeFileSync(join(dir, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
  writeFileSync(join(dir, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
  return cfg;
}

/** The stub claude's calls under ROOT (newShEnv's), oldest first: bg-claude-stub.ts bgCalls. */
export const claudeCalls = (root: string) => bgCalls(join(root, "bin"));

/** The stub claude's background launches under ROOT of the session named NAME. */
export const claudeLaunches = (root: string, name: string) => bgLaunches(join(root, "bin"), name);

/**
 * Lets a headless slice start in tool repo REPO build its prompt (RISA-4095): a stub
 * loops/prompt.sh printing `slice prompt for <topic>-<n>`, and session.sh's settings files,
 * which makeRepo's flat copy leaves out. Returns the undo, putting prompt.sh back.
 */
export function buildablePrompt(repo: string): () => void {
  const promptSh = join(repo, "loops/prompt.sh");
  const saved = readFileSync(promptSh, "utf8");
  writeFileSync(promptSh, '#!/usr/bin/env bash\necho "slice prompt for $2-$3"\n');
  for (const f of ["context-settings.json", "inbox-settings.json"])
    copyFileSync(join(LOOPS, f), join(repo, "loops", f));
  return () => writeFileSync(promptSh, saved);
}

/** REPO's SCRIPT (commands/new.sh unless named; a .ts one under node, else bash) run there with ARGS under ENV. */
export function runNewSh(repo: string, env: Env, args: string[], script = "loops/commands/new.sh") {
  const cmd = script.endsWith(".ts") ? process.execPath : "bash";
  const r = spawnSync(cmd, [join(repo, script), ...args], { cwd: repo, env, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, err: r.stderr, out: `${r.stdout}${r.stderr}` };
}
