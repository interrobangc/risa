// lander-review.ts's code go before a landing when Codex is out of credits (RISA-2525,
// RISA-3943), on lander-review-fixture.ts's bakery repo.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recordVerdict } from "../review/door.ts";
import { applyResult } from "./lander-plan.ts";
import { fixture, git, gitOut } from "./lander-review-fixture.ts";
import * as reviewSeam from "./lander-review.ts";
import { writeWave } from "./lander-store.ts";
import { stepWave } from "./lander.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

describe("Codex out of credits: the code go before the landing (RISA-2525)", () => {
  /** F's wave with slice 1 passed and merged, the PR open and `--no-review` set (or not). */
  async function atLanding(/** @type {any} */ f, noReview = true) {
    f.deps.trunk = "main";
    f.deps.handlers = {
      wake: () => ({ agent: "w1" }),
      land: (/** @type {any} */ s) => ({
        job: f.deps.job.start({ label: "land", cmd: ["land", ...(s.noReview ? ["--no-review"] : [])] }),
      }),
      codex: () => ({ job: f.deps.job.start({ label: "codex", cmd: ["review"] }) }),
    };
    await stepWave("crust", f.deps);
    expect(f.review(["--verdict", "pass", "--why", "fine"])).toBe(0);
    await stepWave("crust", f.deps);
    expect(f.merged()).toBe(true);
    const w = f.read();
    writeWave(
      { ...w, landing: { ...w.landing, pr: true, codex: noReview ? null : "pass", noReview } },
      f.hub,
    );
    return gitOut(f.topicDir, ["rev-parse", "prd/crust"]);
  }
  const go = (/** @type {any} */ f, /** @type {string} */ tip) =>
    recordVerdict(f.skeptic, { kind: "code", verdict: "go", why: "holds up", topic: "crust", tip, round: 1 });
  const landJobs = (/** @type {any} */ f) =>
    f.started.filter((/** @type {any} */ j) => j.cmd.includes("land"));
  const refused = (/** @type {any} */ f) =>
    f.read().exceptions.filter((/** @type {any} */ e) => e.case === "land-refused");
  const codexJobs = (/** @type {any} */ f) => f.started.filter((/** @type {any} */ j) => j.label === "codex");
  /** Ends the last Codex job with EXIT (4: out of credits), as the job list reads it. */
  const codexEnds = (/** @type {any} */ f, /** @type {number} */ exit) => {
    const id = `j${f.started.lastIndexOf(codexJobs(f).at(-1)) + 1}`;
    f.jobs[id] = { id, state: "done", exit };
  };
  /** A wave out of credits whose re-asked Codex job, for its tip, ended exit 4 again. */
  async function outAgain(/** @type {any} */ f) {
    const tip = await atLanding(f);
    await stepWave("crust", f.deps);
    expect(codexJobs(f)).toHaveLength(1);
    codexEnds(f, 4);
    await stepWave("crust", f.deps);
    await stepWave("crust", f.deps);
    return tip;
  }

  it(
    "the fact: no record refuses naming the review, a go for the tip passes, a go carried past a docs commit passes",
    async () => {
      const f = fixture();
      const tip = await atLanding(f);
      const read = () => reviewSeam.facts(f.read(), {}, f.deps).codeGo;
      const none = read();
      expect(none.ok).toBe(false);
      expect(none.tip).toBe(tip);
      expect(none.line).toContain(`prompt skeptic code --topic crust --tip ${tip}`);
      go(f, tip);
      expect(read()).toMatchObject({ ok: true, tip });
      writeFileSync(join(f.topicDir, "NOTES.md"), "rises twice\n");
      git(f.topicDir, ["add", "-A"]);
      git(f.topicDir, ["commit", "-q", "-m", "docs"]);
      const carried = read();
      expect(carried.tip).not.toBe(tip);
      expect(carried.ok).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "with no go no land job starts and land-refused is raised once; after the go one land job starts with --no-review",
    async () => {
      const f = fixture();
      const tip = await outAgain(f);
      expect(codexJobs(f)).toHaveLength(1);
      expect(landJobs(f)).toEqual([]);
      const [ex] = refused(f);
      expect(refused(f)).toHaveLength(1);
      expect(ex.evidence).toMatchObject({ cause: "code-review", exit: 1 });
      expect(ex.evidence.why).toContain("prompt skeptic code");
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "pass" }, {}, f.deps.now()),
        f.hub,
      );
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toEqual([]);
      expect(refused(f)).toHaveLength(1);
      go(f, tip);
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(1);
      expect(landJobs(f)[0].cmd).toContain("--no-review");
    },
    scaledWait(60_000),
  );

  it(
    "Codex is asked again for the tip before the refusal: a clean verdict lands with no --no-review (RISA-3943)",
    async () => {
      const f = fixture();
      await atLanding(f);
      await stepWave("crust", f.deps);
      expect(codexJobs(f)).toHaveLength(1);
      expect(landJobs(f)).toEqual([]);
      expect(refused(f)).toEqual([]);
      codexEnds(f, 0);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(1);
      expect(landJobs(f)[0].cmd).not.toContain("--no-review");
      expect(codexJobs(f)).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a new tip is asked once more, not skipped by the old tip's recheck (RISA-3943)",
    async () => {
      const f = fixture();
      await outAgain(f);
      const [ex] = refused(f);
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "pass" }, {}, f.deps.now()),
        f.hub,
      );
      await stepWave("crust", f.deps);
      expect(codexJobs(f)).toHaveLength(1);
      writeFileSync(join(f.topicDir, "crust.txt"), "crisper\n");
      git(f.topicDir, ["add", "-A"]);
      git(f.topicDir, ["commit", "-q", "-m", "crisper"]);
      await stepWave("crust", f.deps);
      expect(codexJobs(f)).toHaveLength(2);
      expect(landJobs(f)).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "a wave whose code go is ok, or never out of credits, starts no extra Codex job (RISA-3943)",
    async () => {
      const ok = fixture();
      const tip = await atLanding(ok);
      go(ok, tip);
      await stepWave("crust", ok.deps);
      expect(codexJobs(ok)).toEqual([]);
      expect(landJobs(ok)).toHaveLength(1);
      expect(landJobs(ok)[0].cmd).toContain("--no-review");
      const plain = fixture();
      await atLanding(plain, false);
      await stepWave("crust", plain.deps);
      expect(codexJobs(plain)).toEqual([]);
      expect(landJobs(plain)).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a wave without --no-review, or whose code go can't be read, starts its land job as before",
    async () => {
      const plain = fixture();
      await atLanding(plain, false);
      expect(reviewSeam.facts(plain.read(), {}, plain.deps).codeGo).toBeUndefined();
      await stepWave("crust", plain.deps);
      expect(landJobs(plain)).toHaveLength(1);
      expect(landJobs(plain)[0].cmd).not.toContain("--no-review");
      const unread = fixture();
      await atLanding(unread);
      unread.deps.topicDir = () => join(unread.main, "gone");
      expect(reviewSeam.facts(unread.read(), {}, unread.deps).codeGo).toBeUndefined();
      unread.deps.topicDir = () => unread.topicDir;
      unread.deps.seams = [
        { ...reviewSeam, facts: (/** @type {any} */ w, /** @type {any} */ x) => reviewSeam.facts(w, x) },
        unread.deps.seams[1],
      ];
      await stepWave("crust", unread.deps);
      expect(landJobs(unread)).toHaveLength(1);
      expect(landJobs(unread)[0].cmd).toContain("--no-review");
    },
    scaledWait(60_000),
  );
});
