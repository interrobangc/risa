// The registry's CLI tests (registry*.cli.test.mjs): the commands run in a child
// process, and a throwaway repo, a "main checkout" on dev plus a prd/ worktree.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runGroup, tempDir } from "../loops/test-support/test-temp.mjs";

export const CLI = new URL("../loops/commands/backlog-front.ts", import.meta.url).pathname;
export const env = {
  ...process.env,
  BACKLOG_BY: "",
  GIT_AUTHOR_NAME: "Test",
  GIT_COMMITTER_NAME: "Test",
};
/** A command's stdout; throws with stdout, stderr and the exit status when it fails. */
export const run = (cmd, args, opts) => {
  const r = runGroup(cmd, args, { encoding: "utf8", ...opts });
  if (r.status === 0) return r.stdout;
  throw Object.assign(new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr}`), r);
};
export const git = (cwd, ...a) => run("git", ["-C", cwd, ...a]).trim();
export const cli = (cwd, ...a) => run("node", [CLI, ...a], { cwd, env }).trim();
/** stdout and stderr of a command that fails, with its exit code. */
export const cliFails = (cwd, ...a) => {
  const r = runGroup("node", [CLI, ...a], { cwd, encoding: "utf8", env });
  if (r.status === 0) throw new Error("expected the command to fail");
  return { out: `${r.stdout}${r.stderr}`, code: r.status };
};

// The table before the registry (refused), and the registry's (written by hand in a test).
export const OLD_TABLE = `| PRD | Doc | Depends on | Hot files |
| --- | --- | ---------- | --------- |
| \`alpha\` | [PRD](alpha-prd.md): **done** (\`abc1234\`) | — | none now |
| \`beta\` | [plan](beta-plan.md): 3 slices | \`alpha\` | \`scripts/loops/\` |
| \`gamma\` | to write (B-2) | (none) | none now |
| \`fixes-x\` | standing fixes | — | — |
`;
export const NEW_TABLE = `| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | done | — | — | [PRD](alpha-prd.md): **done** (\`abc1234\`) |
| \`beta\` | — | — | — | [plan](beta-plan.md): 3 slices |
| \`gamma\` | — | — | — | to write (B-2) |
| \`fixes-x\` | — | — | — | standing fixes |
`;
export const BACKLOG = `# Backlog tracker

Intro.

## PRDs

Which PRDs exist.

${OLD_TABLE}
## Items

### B-1 · bug · Something in beta

- status: triaged
- prd: beta

### B-2 · feature · A gamma thing

- status: triaged
- prd: gamma

### B-3 · bug · A fix

- status: triaged
- prd: fixes-x
`;

/** The repo, its backlog holding `backlog`; returns its folders and reads. */
export const registryRepo = (backlog) => {
  const root = realpathSync(tempDir("registry-test-"));
  const main = join(root, "repo");
  const prd = join(root, "prd-beta");
  run("git", ["init", "-q", "-b", "dev", main]);
  git(main, "config", "user.email", "test@example.com");
  git(main, "config", "user.name", "Test");
  git(main, "config", "commit.gpgsign", "false");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), backlog);
  writeFileSync(join(main, "plans/beta-plan.md"), "# Plan: beta\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", "-b", "prd/beta", prd);
  return {
    root,
    main,
    prd,
    file: () => readFileSync(join(main, "plans/backlog.md"), "utf8"),
    order: () => JSON.parse(cli(prd, "prd", "list", "--json")).map((r) => r.topic),
  };
};
