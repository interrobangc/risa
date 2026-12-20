// A builder topic (builder-topic.ts) from its start to its close (RISA-4686), with the real start, code gate,
// landing and close on test-support/rotate-fixture.mjs's throwaway repo and its own backlog:
// only claude and GitHub (land-fixture.mjs's gh) are stand-ins. The test does the builder's
// part: it commits the work and marks the plan's parts done.
// Tests ./builder-topic.ts, session.sh and open-session.sh.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { recordVerdict } from "../asks/skeptics.ts";
import { sessionLine } from "../dispatch/base.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { GH, GH_CI } from "../test-support/land-fixture.mjs";
import {
  backlog,
  env,
  git,
  loops,
  main,
  newArgs,
  record,
  root,
  run,
  scripts,
  stateFile,
  until,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(6 * BASE.testTimeout) });
useRotateRepo();

// The name land-fixture.mjs's gh answers for.
const TOPIC = "throwaway-x";
const SESSION = `prd-${TOPIC}`;
const BRANCH = `prd/${TOPIC}`;
const CARD = "Card: a lamp on the desk.";
const REGISTRY = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`${TOPIC}\` | — | — | — | a lamp |

## Items
`;
const plan = (/** @type {string} */ state) => `# Plan: ${TOPIC}

## Status

| Part | Title | Wave | State | Merge |
| ---- | ----- | ---- | ----- | ----- |
| 1 | The lamp | 1 | ${state} | |
| 2 | Its switch | 1 | ${state} | |

## Part 1: The lamp

Build \`lamp.txt\` (new).

## Part 2: Its switch

Build \`switch.txt\` (new).
`;

/** FILES committed in DIR. */
const commit = (
  /** @type {string} */ dir,
  /** @type {Record<string, string>} */ files,
  /** @type {string} */ subject,
) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  git(dir, "add", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", subject);
};

it("is built by one session on the builder's prompt, reopened after it dies, landed only on a code review's go, then closed", async () => {
  // The landing's CI readers, which the fixture leaves out.
  cpSync(join(import.meta.dirname, "../../ci"), join(main, "ci"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.mjs"),
  });
  git(main, "add", "ci");
  writeFileSync(join(main, ".git/info/exclude"), ".sample-stack\n"); // the stub stack's own
  commit(
    main,
    {
      "plans/backlog.md": REGISTRY,
      [`plans/${TOPIC}-plan.md`]: plan("to do"),
      [`plans/${TOPIC}-prd.md`]: `# PRD\n\n## Card\n\nAsk a1 · answered: "Build it as carded"\n\n> ${CARD}\n`,
      // A CI workflow, so the landing waits for CI's verdict.
      ".github/workflows/ci.yml": "name: CI\n",
      "check-plan-rules.json": readFileSync(join(FIXTURE_CONFIG, "../check-plan-rules.json"), "utf8"),
    },
    "docs: a plan in parts",
  );
  backlog("prd", "set", TOPIC, "flags+=builder");
  runGroup("git", ["init", "-q", "--bare", "-b", "dev", join(root, "origin.git")]);
  git(main, "remote", "add", "origin", join(root, "origin.git"));
  git(main, "push", "-q", "origin", "dev");

  // The stand-ins: GitHub, and the install a new worktree runs.
  const bin = join(root, "bin");
  writeFileSync(join(bin, "gh"), GH);
  writeFileSync(join(bin, "pnpm"), "#!/bin/sh\nexit 0\n");
  for (const f of ["gh", "pnpm"]) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);

  // The start, as the dispatcher makes it.
  const made = run("commands/new.sh", ["prd", TOPIC]);
  expect(made.status, made.stderr).toBe(0);
  const wt = join(loops, TOPIC);
  const line = sessionLine({
    kind: "prd",
    topic: TOPIC,
    dir: wt,
    wrapper: scripts("sessions/session.sh"),
    headless: true,
  });
  const started = runGroup("bash", ["-c", line], { cwd: main, encoding: "utf8", env });
  expect(started.status, started.stderr).toBe(0);
  expect(record(SESSION)).toMatchObject({ kind: "prd", builder: true });
  const first = newArgs().find((a) => a.startsWith("You are"));
  expect(first).toContain(`You are the builder for "${TOPIC}"`);
  expect(first).toContain(CARD);

  // It commits its first part and dies; the reopen carries on in the same worktree.
  commit(wt, { "lamp.txt": "on\n" }, `feat(${TOPIC}): a lamp`);
  const { pid, sessionId } = record(SESSION);
  process.kill(pid);
  await until(() => runGroup("kill", ["-0", String(pid)]).status !== 0);
  const reopened = run("sessions/open-session.sh", [TOPIC]);
  expect(reopened.status, reopened.stderr).toBe(0);
  expect(record(SESSION)).toMatchObject({ builder: true });
  expect(JSON.parse(stateFile("rows.json")).at(-1).cwd).toBe(wt);
  expect(record(SESSION).sessionId).not.toBe(sessionId);
  const resumed = newArgs().find((a) => a.startsWith("You are"));
  expect(resumed).toContain(`You are the builder for "${TOPIC}"`);
  expect(resumed).toContain(`land --resume ${BRANCH}`);

  // The rest of the work, every part done.
  commit(
    wt,
    { "switch.txt": "off\n", [`plans/${TOPIC}-plan.md`]: plan("done") },
    `feat(${TOPIC}): its switch`,
  );
  git(wt, "push", "-q", "origin", BRANCH);
  const tip = git(main, "rev-parse", BRANCH);

  // The landing: CI green and Codex clean on the tip; only the code review is missing.
  const verdict = { version: 1, commit: tip, runId: "11", tier: "full", ranTier: "full", kind: "green" };
  writeFileSync(
    join(root, "fixture.json"),
    JSON.stringify({ byCommit: { [tip]: [{ id: 11, tier: "full", verdict }] } }),
  );
  const state = { code_review: { commit_sha: tip, status: "completed" } };
  const skeptics = join(root, "skeptic");
  const land = () =>
    run("landing/land.sh", [TOPIC, "-m", `feat(${TOPIC}): a lamp with a switch`], {
      GH_CI: join(root, "gh-ci.mjs"),
      GH_CI_FIXTURE: join(root, "fixture.json"),
      GH_MERGE_LOG: join(root, "merges.log"),
      PR_HEAD: tip,
      PR_COMMENTS: JSON.stringify([
        {
          author: { login: "chatgpt-codex-connector" },
          body: `<!-- codex-review-state:v1 ${JSON.stringify(state)} -->`,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ]),
      RISA_SKEPTIC_DIR: skeptics,
      RISA_NOTICES_DIR: join(root, "notices"),
      RISA_SERVICES_CONFIG: "",
      RISA_CI_POLL: "0",
      RISA_LAND_WATCH: "off",
      RISA_LAND_HEAD_SLEEP: "0",
      RISA_LOAD_GATE: "off",
    });
  const refused = land();
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain(`prompt skeptic code --topic ${TOPIC} --tip ${tip} --round 1`);
  expect(existsSync(join(root, "merges.log"))).toBe(false);
  recordVerdict(skeptics, { kind: "code", verdict: "go", why: "holds up", topic: TOPIC, tip, round: 1 });
  const landed = land();
  expect(landed.status, landed.stdout + landed.stderr).toBe(0);
  expect(readFileSync(join(root, "merges.log"), "utf8").trim()).toBe("merged");

  // Every part done: the topic is done, and its close takes the worktree and the branch.
  const row = JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === TOPIC);
  expect(row.flags, landed.stdout + landed.stderr).toContain("done");
  expect(git(main, "branch", "--list", "slice/*")).toBe("");
  const closed = run("commands/rm.sh", [TOPIC]);
  expect(closed.status, closed.stdout + closed.stderr).toBe(0);
  expect(existsSync(wt)).toBe(false);
  expect(git(main, "branch", "--list", BRANCH)).toBe("");
});
