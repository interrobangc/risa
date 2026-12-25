// A builder topic (builder-topic.ts) from its start to its close (RISA-4686), with the real start, code gate,
// landing and close on test-support/rotate-fixture.mjs's throwaway repo and its own backlog:
// only claude and GitHub (land-fixture.mjs's gh) are stand-ins. The test does the builder's
// part: it commits the work and marks the plan's parts done.
// Tests ./builder-topic.ts, ../sessions/session.sh and open-session.sh. The second case lands a built topic
// through `risa check-and-land` (landing-call-0), with the real review, CI and Codex checks.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { recordVerdict } from "../review/door.ts";
import { sessionLine } from "../dispatch/session-line.ts";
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
const CALL_TOPIC = "throwaway-y";
const SESSION = `prd-${TOPIC}`;
const BRANCH = `prd/${TOPIC}`;
const CARD = "Card: a lamp on the desk.";
const REGISTRY = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`${TOPIC}\` | — | — | — | a lamp |
| \`${CALL_TOPIC}\` | — | — | — | a lamp |

## Items
`;
const plan = (/** @type {string} */ state, topic = TOPIC) => `# Plan: ${topic}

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

// The repo's origin, its plans and the stand-ins, for both cases.
beforeAll(() => {
  // The landing's CI readers, which the fixture leaves out.
  cpSync(join(import.meta.dirname, "../../ci"), join(main, "ci"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.mjs"),
  });
  cpSync(join(import.meta.dirname, "../docs"), scripts("docs"), { recursive: true });
  cpSync(join(FIXTURE_CONFIG, "../docs"), join(main, "docs"), { recursive: true });
  git(main, "add", "ci", "docs", "loops/docs");
  writeFileSync(join(main, ".git/info/exclude"), ".sample-stack\n"); // the stub stack's own
  commit(
    main,
    {
      "plans/backlog.md": REGISTRY,
      ...Object.fromEntries(
        [TOPIC, CALL_TOPIC].flatMap((t) => [
          [`plans/${t}-plan.md`, plan("to do", t)],
          [`plans/${t}-prd.md`, `# PRD\n\n## Card\n\nAsk a1 · answered: "Build it as carded"\n\n> ${CARD}\n`],
        ]),
      ),
      // A CI workflow, so the landing waits for CI's verdict.
      ".github/workflows/ci.yml": "name: CI\n",
      // What the code review's brief reads, with the docs copied above.
      "plans/fixes-rules.md": readFileSync(join(FIXTURE_CONFIG, "../plans/fixes-rules.md"), "utf8"),
      "check-plan-rules.json": readFileSync(join(FIXTURE_CONFIG, "../check-plan-rules.json"), "utf8"),
    },
    "docs: a plan in parts",
  );
  for (const t of [TOPIC, CALL_TOPIC]) backlog("prd", "set", t, "flags+=builder");
  runGroup("git", ["init", "-q", "--bare", "-b", "dev", join(root, "origin.git")]);
  git(main, "remote", "add", "origin", join(root, "origin.git"));
  git(main, "push", "-q", "origin", "dev");

  // The stand-ins: GitHub, and the install a new worktree runs.
  const bin = join(root, "bin");
  writeFileSync(join(bin, "gh"), GH);
  writeFileSync(join(bin, "pnpm"), "#!/bin/sh\nexit 0\n");
  for (const f of ["gh", "pnpm"]) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
}, scaledWait(60_000));

/** What a landing of BRANCH meets at TIP: CI green and Codex clean. */
const landEnv = (/** @type {string} */ branch, /** @type {string} */ tip) => {
  const verdict = { version: 1, commit: tip, runId: "11", tier: "full", ranTier: "full", kind: "green" };
  writeFileSync(
    join(root, "fixture.json"),
    JSON.stringify({ byCommit: { [tip]: [{ id: 11, tier: "full", verdict }] } }),
  );
  const state = { code_review: { commit_sha: tip, status: "completed" } };
  return {
    GH_CI: join(root, "gh-ci.mjs"),
    GH_CI_FIXTURE: join(root, "fixture.json"),
    GH_MERGE_LOG: join(root, `${branch.replace("/", "-")}.merges`),
    PR_BRANCH: branch,
    PR_HEAD: tip,
    PR_COMMENTS: JSON.stringify([
      {
        author: { login: "chatgpt-codex-connector" },
        body: `<!-- codex-review-state:v1 ${JSON.stringify(state)} -->`,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ]),
    RISA_SKEPTIC_DIR: join(root, "skeptic"),
    RISA_NOTICES_DIR: join(root, "notices"),
    RISA_SERVICES_CONFIG: "",
    RISA_CI_POLL: "0",
    RISA_LAND_WATCH: "off",
    RISA_LAND_HEAD_SLEEP: "0",
    RISA_LOAD_GATE: "off",
  };
};

/** TOPIC landed with every part done: its row is done, and its close takes the worktree, and the branch where none of it is UNLANDED. */
const expectClosed = (/** @type {string} */ topic, /** @type {string} */ said, unlanded = false) => {
  const row = JSON.parse(backlog("prd", "list", "--json")).find((r) => r.topic === topic);
  expect(row.flags, said).toContain("done");
  const closed = run("commands/rm.sh", [topic]);
  expect(closed.status, closed.stdout + closed.stderr).toBe(0);
  expect(existsSync(join(loops, topic))).toBe(false);
  const left = git(main, "branch", "--list", `prd/${topic}`);
  expect(left, closed.stdout + closed.stderr).toBe(unlanded ? `prd/${topic}` : "");
};

it("is built by one session on the builder's prompt, reopened after it dies, landed only on a code review's go, then closed", async () => {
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
  const at = landEnv(BRANCH, tip);
  const land = () => run("landing/land.sh", [TOPIC, "-m", `feat(${TOPIC}): a lamp with a switch`], at);
  const refused = land();
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain(`prompt skeptic code --topic ${TOPIC} --tip ${tip} --round 1`);
  expect(existsSync(at.GH_MERGE_LOG)).toBe(false);
  recordVerdict(at.RISA_SKEPTIC_DIR, {
    kind: "code",
    verdict: "go",
    why: "holds up",
    topic: TOPIC,
    tip,
    round: 1,
  });
  const landed = land();
  expect(landed.status, landed.stdout + landed.stderr).toBe(0);
  expect(readFileSync(at.GH_MERGE_LOG, "utf8").trim()).toBe("merged");

  expect(git(main, "branch", "--list", "slice/*")).toBe("");
  expectClosed(TOPIC, landed.stdout + landed.stderr);
});

it("lands through one check-and-land, a commit made meanwhile left on the branch, its review, CI and Codex read for real, then closes", () => {
  // New work is cut from origin's trunk (fleet-reconciler): the case above landed in the local trunk only, where a
  // real landing leaves both level, so origin is brought level first.
  git(main, "push", "-q", "origin", "dev");
  const made = run("commands/new.sh", ["prd", CALL_TOPIC]);
  expect(made.status, made.stderr).toBe(0);
  const wt = join(loops, CALL_TOPIC);
  commit(
    wt,
    { "shade.txt": "green\n", [`plans/${CALL_TOPIC}-plan.md`]: plan("done", CALL_TOPIC) },
    `feat(${CALL_TOPIC}): a shade`,
  );
  const branch = `prd/${CALL_TOPIC}`;
  const reviewer = join(root, "bin/reviewer");
  // The builder commits once more while its landing is being reviewed.
  const meanwhile = `[ -e ${root}/went-on ] || { touch ${root}/went-on; git -C ${wt} commit -q --allow-empty -m "went on"; }`;
  writeFileSync(reviewer, `#!/bin/sh\n${meanwhile} >&2\nprintf 'go\\nholds up\\n'\n`);
  chmodSync(reviewer, 0o755);
  // The reviewer stands in for the default program, which this machine's entry names for the review.
  const machine = join(root, "machine-reviewer.json");
  writeFileSync(machine, JSON.stringify({ repos: [], agents: { skeptic: { cli: "claude" } } }));
  const at = {
    ...landEnv(branch, git(wt, "rev-parse", "HEAD")),
    RISA_CLAUDE_BIN: reviewer,
    RISA_MACHINE_CONFIG: machine,
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
  };
  const args = [CALL_TOPIC, "-m", `feat(${CALL_TOPIC}): a lamp with a shade`];
  const r = run("landing/check-and-land.ts", args, at, wt);
  const said = r.stdout + r.stderr;
  expect(r.status, said).toBe(0);
  expect(readFileSync(at.GH_MERGE_LOG, "utf8").trim()).toBe("merged");
  expect(git(wt, "log", "-1", "--format=%s")).toBe("went on");
  const onTrunk = git(main, "log", "--format=%s", "dev").split("\n");
  expect(onTrunk).toContain(`feat(${CALL_TOPIC}): a shade`);
  expect(onTrunk).not.toContain("went on");
  expect(existsSync(join(loops, `.land-${CALL_TOPIC}`))).toBe(false);
  const events = readFileSync(at.RISA_RUN_LOG, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const checks = events.filter((e) => e.kind === "land-check").map((e) => [e.check, e.result]);
  expect(Object.fromEntries(checks)).toEqual({
    ...{ "code review": "passed", "GitHub tests": "passed", Codex: "passed" },
  });
  expectClosed(CALL_TOPIC, said, true);
});
