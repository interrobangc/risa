// What rotate --park's two test files share (sessions/rotate-park*.test.mjs): rotate-fixture.mjs's throwaway
// repo with a registry, a plan, an origin and a live session of topic `pk`. Every topic is made up.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import {
  git,
  plan,
  MERGED,
  main,
  loops,
  root,
  state,
  scripts,
  stubPid,
  start,
  until,
} from "./rotate-fixture.mjs";

const registry = `# Backlog tracker

Intro.

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`pk\` | — | — | — | a PRD |
| \`w\` | — | — | — | a PRD |

## Items

### B-1 · feature · Something

- status: triaged
- prd: pk
`;
export const pkDir = () => join(loops, "pk");
export const origin = () => join(root, "origin.git");
/** A topic with a commit of its own not landed, its session live, and an origin to push to. */
export const setUp = async () => {
  writeFileSync(join(main, "plans/backlog.md"), registry);
  writeFileSync(join(main, "plans/pk-plan.md"), plan(MERGED));
  git(main, "add", "plans");
  git(main, "commit", "-q", "-m", "chore: registry");
  git(root, "init", "-q", "--bare", origin());
  git(main, "remote", "add", "origin", origin());
  git(main, "worktree", "add", "-q", "-b", "prd/pk", pkDir(), "dev");
  writeFileSync(join(pkDir(), "lamp.txt"), "lit\n");
  git(pkDir(), "add", "lamp.txt");
  git(pkDir(), "commit", "-q", "-m", "feat: the lamp (B-1)");
  const s = start(
    "bash",
    [scripts("sessions/session.sh"), "prd-pk", "--", "x"],
    { STUB_MODE: "wait", STUB_NAME: "prd-pk" },
    pkDir(),
  );
  await until(() => existsSync(join(state, "ready")));
  return { s, pid: stubPid(), tip: git(pkDir(), "rev-parse", "HEAD") };
};
/** Removes what setUp made, after each test. */
export const useParkTopic = () =>
  afterEach(() => {
    if (!existsSync(join(main, "plans/pk-plan.md"))) return;
    if (existsSync(pkDir())) git(main, "worktree", "remove", "--force", pkDir());
    if (git(main, "branch", "--list", "prd/pk")) git(main, "branch", "-D", "prd/pk");
    if (git(main, "remote").includes("origin")) git(main, "remote", "remove", "origin");
    rmSync(origin(), { recursive: true, force: true });
    git(main, "rm", "-q", "plans/backlog.md", "plans/pk-plan.md");
    git(main, "commit", "-q", "-m", "chore: no registry");
  });
