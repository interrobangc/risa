// What a landing and a review came to (outcome.ts, RISA-5139): one test per row of the plan's table of
// outcomes, the events as the lines land.sh's `land_log_end` and review.sh's `codex` event write today.
// The pure two run with no file and no repo; the readers on a temp run log and a throwaway repo.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { landedCommit, landingOf, landingOutcome, reviewOf, reviewOutcome } from "./door.ts";
import { CAUSES } from "./phase-result.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const BRANCH = "prd/garden";
const START = "2026-12-24T15:00:00.000Z";
const events = (/** @type {string[]} */ lines) => lines.map((l) => JSON.parse(l));

// land.sh's lines, as it writes them (the fields of land_log_end, in its order).
const LANDED =
  '{"time":"2026-12-24T15:08:39.874Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":0,"landed":true,"seconds":174,"reruns":0,"step":"splits"}';
const NOTHING =
  '{"time":"2026-12-24T15:11:43.326Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":0,"landed":false,"seconds":3,"reruns":0,"step":""}';
const refusedLine = (/** @type {number} */ exit, /** @type {string} */ cause, why = "the gate is red") =>
  `{"time":"2026-12-24T15:09:00.000Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":${exit},"landed":false,"seconds":40,"reruns":0,"step":"gate","cause":"${cause}","why":"${why}"}`;
const MERGED_THEN_3 =
  '{"time":"2026-12-24T15:09:30.000Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":3,"landed":true,"seconds":90,"reruns":0,"step":"report"}';
const BEFORE =
  '{"time":"2026-12-24T14:00:00.000Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":1,"landed":false,"seconds":12,"reruns":0,"step":"","cause":"precondition","why":"uncommitted work"}';
const OTHERS =
  '{"time":"2026-12-24T15:09:10.000Z","kind":"land-end","topic":"orchard","branch":"prd/orchard","path":"pr","exit":1,"landed":false,"seconds":4,"reruns":0,"step":"","cause":"drift","why":"the trunk moved"}';

// review.sh's line (run_log --once pr,head,answer codex …).
const codexLine = (/** @type {string} */ time, /** @type {string} */ head, findings = 2, pr = 41) =>
  `{"time":"${time}","kind":"codex","topic":"garden","pr":${pr},"head":"${head}","branch":"prd/garden","answer":"review","state":"findings","findings":${findings},"carried":""}`;
const HEAD = "b7066b23dd6d0beb57921980ce7bb6ec80e4270d";
const OLD_HEAD = "e16313575e785c4315fca36614a88655240cbdbb";

describe("landingOf", () => {
  it("exit 0 is landed, by the exit alone, with no cause and no why", () => {
    for (const lines of [[LANDED], [NOTHING], []])
      expect(landingOf(events(lines), BRANCH, START, 0)).toMatchObject({
        state: "landed",
        exit: 0,
        cause: null,
        why: null,
      });
    expect(landingOf(events([NOTHING]), BRANCH, START, 0).attempt?.landed).toBe(false);
  });

  it("exit 75 is busy, with the attempt's cause and why", () => {
    const o = landingOf(events([refusedLine(75, "queue", "the hub is down")]), BRANCH, START, 75);
    expect(o).toMatchObject({ state: "busy", exit: 75, cause: "queue", why: "the hub is down" });
  });

  it("exit 75 with no land-end is busy, with the why of a missing event", () => {
    expect(landingOf([], BRANCH, START, 75)).toEqual({
      state: "busy",
      exit: 75,
      attempt: null,
      cause: null,
      why: "exit 75 with no land-end event in the run log",
    });
  });

  it.each([...CAUSES, "other"])("any other exit with a land-end is refused: %s, copied through", (cause) => {
    // The exits a refusal has been seen with: 1, a red gate's 2 to 6 and 64, a TERM's 143.
    for (const exit of [1, 2, 3, 4, 5, 6, 64, 143]) {
      const o = landingOf(events([BEFORE, refusedLine(exit, cause), OTHERS]), BRANCH, START, exit);
      expect(o).toEqual({
        state: "refused",
        exit,
        attempt: { landed: false, step: "gate", cause, why: "the gate is red" },
        cause,
        why: "the gate is red",
      });
    }
  });

  it("a landing that merged and then ended non-zero is refused with no cause and no why, the attempt landed", () => {
    // Today's behaviour, kept: the lander never read `landed`, so this is its land-refused with a null cause.
    for (const exit of [3, 5, 1])
      expect(landingOf(events([MERGED_THEN_3]), BRANCH, START, exit)).toEqual({
        state: "refused",
        exit,
        attempt: { landed: true, step: "report", cause: null, why: null },
        cause: null,
        why: null,
      });
  });

  it("a non-zero exit with no land-end since the start is refused, with the why of a missing event", () => {
    // An earlier attempt's line and another branch's are not this job's.
    expect(landingOf(events([BEFORE, OTHERS]), BRANCH, START, 2)).toEqual({
      state: "refused",
      exit: 2,
      attempt: null,
      cause: null,
      why: "exit 2 with no land-end event in the run log",
    });
    expect(landingOf(events([BEFORE]), BRANCH, null, 1).cause).toBe("precondition");
  });

  it("an exit it doesn't know is refused, never busy", () => {
    for (const exit of [7, 143, NaN, -1, 74, 76])
      expect(landingOf([], BRANCH, START, exit).state, String(exit)).toBe("refused");
  });
});

describe("reviewOf", () => {
  const ask = (/** @type {number} */ exit, over = {}) => ({
    topic: "garden",
    pr: 41,
    head: HEAD,
    since: START,
    exit,
    ...over,
  });
  const NONE = { findings: null, head: null, pr: null };
  const since = codexLine("2026-12-24T15:02:00.000Z", HEAD);

  it("exit 0 is clean", () => {
    expect(reviewOf(events([since]), ask(0))).toEqual({ state: "clean", exit: 0, ...NONE });
  });

  it("exit 1 is findings, with the count, head and PR of the topic's codex event since the start", () => {
    const older = codexLine("2026-12-24T14:00:00.000Z", OLD_HEAD, 5);
    const others = since.replaceAll("garden", "orchard").replace('"findings":2', '"findings":9');
    expect(reviewOf(events([older, since, others]), ask(1))).toEqual({
      state: "findings",
      exit: 1,
      findings: 2,
      head: HEAD,
      pr: 41,
    });
  });

  it("exit 1 with no event since the start takes the newest earlier one on the same PR and head", () => {
    const first = codexLine("2026-12-24T13:00:00.000Z", HEAD, 3);
    const moved = codexLine("2026-12-24T14:00:00.000Z", OLD_HEAD, 5);
    expect(reviewOf(events([first, moved]), ask(1))).toMatchObject({ findings: 3, head: HEAD, pr: 41 });
    // Another PR's verdict on that head is not this one's; with no PR known the head alone decides.
    expect(reviewOf(events([first]), ask(1, { pr: 42 }))).toEqual({ state: "findings", exit: 1, ...NONE });
    expect(reviewOf(events([first]), ask(1, { pr: null }))).toMatchObject({ findings: 3 });
  });

  it("exit 1 with no event is findings with nothing known", () => {
    const moved = codexLine("2026-12-24T14:00:00.000Z", OLD_HEAD, 5);
    expect(reviewOf(events([moved]), ask(1))).toEqual({ state: "findings", exit: 1, ...NONE });
    expect(reviewOf(events([moved]), ask(1, { head: null }))).toEqual({
      state: "findings",
      exit: 1,
      ...NONE,
    });
    // With no start, the newest of the topic, and none means none.
    expect(reviewOf(events([moved]), ask(1, { since: null }))).toMatchObject({ findings: 5, head: OLD_HEAD });
    expect(reviewOf([], ask(1, { since: null }))).toEqual({ state: "findings", exit: 1, ...NONE });
  });

  it("exit 4 is off", () => {
    expect(reviewOf(events([since]), ask(4))).toEqual({ state: "off", exit: 4, ...NONE });
  });

  it("exits 2 and 75 are waiting", () => {
    for (const exit of [2, 75]) expect(reviewOf([], ask(exit))).toEqual({ state: "waiting", exit, ...NONE });
  });

  it("any other exit is failed, never waiting", () => {
    for (const exit of [3, 5, 7, 143, NaN, -1, 74, 76])
      expect(reviewOf(events([since]), ask(exit)), String(exit)).toEqual({ state: "failed", exit, ...NONE });
  });
});

describe("the readers", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let repo;
  /** @type {string} */ let file;
  const git = (/** @type {string[]} */ ...a) => {
    const r = runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return String(r.stdout).trim();
  };
  const commit = (/** @type {string} */ name, /** @type {string} */ msg) => {
    writeFileSync(join(repo, name), `${msg}\n`);
    git("add", "-A");
    git("commit", "-qm", msg);
  };
  /** prd/<topic> with a commit, merged into dev when MERGE; the merge, or null. */
  const branch = (/** @type {string} */ topic, merge = true) => {
    git("checkout", "-qb", `prd/${topic}`, "dev");
    commit(`${topic}.txt`, `feat(${topic}): work`);
    git("checkout", "-q", "dev");
    if (!merge) return null;
    git("merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
    return git("rev-parse", "HEAD");
  };
  const ask = (/** @type {string} */ topic, /** @type {number} */ exit) =>
    landingOutcome({ file, repo, branch: `prd/${topic}`, trunk: "dev", since: START, exit });

  beforeAll(() => {
    root = tempDir("outcome-");
    repo = join(root, "repo");
    file = join(root, "run-log.jsonl");
    const made = runGroup("git", ["init", "-q", "-b", "dev", repo], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(made.stderr);
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["commit.gpgsign", "false"],
      ["core.hooksPath", "/dev/null"],
    ])
      git("config", k, v);
    commit("README.md", "chore: init");
    writeFileSync(
      file,
      `${[BEFORE, refusedLine(1, "ci"), codexLine("2026-12-24T15:02:00.000Z", HEAD)].join("\n")}\n`,
    );
  });

  afterAll(() => removeTemp(root));

  it("exit 0 with this job's merge of the branch on the trunk is landed, sha that merge", () => {
    const merge = branch("garden");
    expect(ask("garden", 0)).toMatchObject({ state: "landed", sha: merge });
    // The same commit, asked alone: what the lander's report reads once the job is gone.
    expect(landedCommit(repo, "prd/garden", "dev")).toBe(merge);
    expect(landedCommit(repo, "prd/never", "dev")).toBeNull();
  });

  it("exit 0 with nothing landed gives an earlier merge of the branch, when the trunk holds one", () => {
    // Nothing ties the merge to this job: an earlier landing's is what git finds (today's behaviour).
    const earlier = branch("orchard");
    git("checkout", "-q", "prd/orchard");
    commit("more.txt", "feat(orchard): more");
    git("checkout", "-q", "dev");
    expect(ask("orchard", 0)).toMatchObject({ state: "landed", sha: earlier });
  });

  it("exit 0 with no merge on the trunk reads origin's, and is a null sha with none on either", () => {
    branch("meadow", false);
    expect(ask("meadow", 0)).toMatchObject({ state: "landed", sha: null });
    // The merge on origin's trunk only (the local one behind).
    const at = git("rev-parse", "dev");
    const merge = branch("meadow-2");
    git("update-ref", "refs/remotes/origin/dev", merge ?? "");
    git("reset", "-q", "--hard", at);
    expect(ask("meadow-2", 0)).toMatchObject({ state: "landed", sha: merge });
  });

  it("a refusal and a busy run read the run log's line, and carry no sha", () => {
    expect(ask("garden", 1)).toEqual({
      state: "refused",
      exit: 1,
      attempt: { landed: false, step: "gate", cause: "ci", why: "the gate is red" },
      cause: "ci",
      why: "the gate is red",
    });
    expect(ask("garden", 75)).toMatchObject({ state: "busy", cause: "ci" });
    const none = landingOutcome({
      file: join(root, "none.jsonl"),
      repo,
      branch: BRANCH,
      trunk: "dev",
      since: START,
      exit: 1,
    });
    expect(none.why).toBe("exit 1 with no land-end event in the run log");
  });

  it("a review reads the run log's codex event", () => {
    const q = { file, topic: "garden", pr: 41, head: HEAD, since: START, exit: 1 };
    expect(reviewOutcome(q)).toEqual({ state: "findings", exit: 1, findings: 2, head: HEAD, pr: 41 });
    expect(reviewOutcome({ ...q, file: join(root, "none.jsonl") }).findings).toBeNull();
  });
});
