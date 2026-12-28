// commands/new.sh slice says what a slow start waits on (RISA-2288): one progress line on
// stderr as the worktree and the install start, written before the step ends (the
// stub install snapshots stderr while it runs), and stdout keeps its lines with no
// progress line among them. A throwaway repo with the fixture config, the stub stack
// hook and a fake pnpm.
// Tests ./new.sh
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const HERE = new URL("..", import.meta.url).pathname;

it("prints the worktree and install lines on stderr before the install ends; stdout has none", () => {
  const root = realpathSync(testTempDir("new-slice-progress-"));
  const main = join(root, "repo");
  const bin = join(root, "bin");
  const nvm = join(root, "nvm");
  mkdirSync(bin);
  mkdirSync(nvm);
  const errFile = join(root, "stderr");
  const snapshot = join(root, "stderr-during-install");
  // The install, held: it copies what stderr holds so far, as it runs.
  writeFileSync(join(bin, "pnpm"), `#!/usr/bin/env bash\ncp "$PROGRESS_ERR" "$PROGRESS_SNAPSHOT"\nexit 0\n`);
  writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
  for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
  const git = (/** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", main, ...a], { encoding: "utf8", stdio: "pipe" });
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git("config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  for (const f of readdirSync(HERE).filter(loopsCopyFilter))
    copyFileSync(join(HERE, f), join(main, "loops", f));
  copyLoopsFolders(join(main, "loops"));
  copyBacklog(main);
  const config = stubHookConfig(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
  mkdirSync(join(main, "plans"));
  writeFileSync(
    join(main, "plans/t-plan.md"),
    "# Plan: T\n\n## Slice 1: First\n\nStack: no · Reads: none · Tests: unit\n",
  );
  git("add", ".");
  git("commit", "-q", "-m", "chore: init");
  git("branch", "prd/t");

  const env = {
    ...process.env,
    ...compileCache(root),
    PATH: `${bin}:${process.env.PATH}`,
    RISA_CONFIG: config,
    SAMPLE_STACK_STATE: join(root, "stack-state"),
    NVM_DIR: nvm,
    TRUNK: "dev",
    RISA_FREE_GB: "100",
    RISA_MIN_FREE_GB: "",
    RISA_MAX_PRDS: "",
    RISA_LOAD_GATE: "off",
    RISA_LEASE_ROOT: join(root, "leases"),
    RISA_USAGE_DIR: join(root, "usage"),
    RISA_SESSIONS_DIR: "",
    RISA_MACHINE_CONFIG: "",
    PROGRESS_ERR: errFile,
    PROGRESS_SNAPSHOT: snapshot,
  };
  const fd = openSync(errFile, "w");
  let r;
  try {
    r = runGroup("bash", [join(main, "loops/commands/new.sh"), "slice", "t", "1"], {
      cwd: main,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", fd],
    });
  } finally {
    closeSync(fd);
  }
  const stderr = readFileSync(errFile, "utf8");
  expect(r.status, `${r.stdout}${stderr}`).toBe(0);
  const worktreeLine = /^slice t-1: making the worktree .*\.loops\/t-1/m;
  const installLine = /^slice t-1: installing/m;
  const during = readFileSync(snapshot, "utf8");
  expect(during).toMatch(worktreeLine);
  expect(during).toMatch(installLine);
  expect(String(r.stdout)).toContain("Worktree t-1 ready (no stack)");
  expect(String(r.stdout)).not.toMatch(/^slice t-1: /m);
});
