// The wave's landing by code (fix-lander slice 6): the PR, Codex's verdict, the landing and its
// refusals, through loops/dispatch/lander.ts stepWave and doJob with the land seam. Set-up in
// lander-land-fixture.ts.
import { describe, expect, it } from "vitest";
import { appendEvent } from "../landing/run-log.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { PR_URL, T0, fixture, gitOut, iso, landJobs, openCases } from "./lander-land-fixture.ts";
import * as landSeam from "./lander-land.ts";
import { stepWave } from "./lander.ts";

describe("the PR and Codex's verdict", () => {
  it(
    "opens the PR, then the review job; 0 lands without --no-review, 1 raises review-finding and lands nothing",
    async () => {
      for (const [exit, want] of /** @type {const} */ ([
        [0, "land"],
        [1, "review-finding"],
      ])) {
        const f = fixture();
        await f.throughPr();
        expect(f.read().landing.pr).toBe(true);
        expect(f.runs.some((a) => a.join(" ") === "pr crust -m fix(crust): wave 1 (BAKE-1, BAKE-2)")).toBe(
          true,
        );
        expect(f.cmdOf(f.last())).toBe("risa review crust --wait");
        f.end(f.last().id, exit);
        await stepWave("crust", f.deps);
        if (want === "land") {
          expect(f.cmdOf(f.last())).toBe("risa land crust -m fix(crust): wave 1 (BAKE-1, BAKE-2)");
          expect(openCases(f.read())).toEqual([]);
        } else {
          expect(openCases(f.read())).toEqual(["review-finding"]);
          expect(landJobs(f)).toEqual([]);
        }
      }
    },
    scaledWait(60_000),
  );

  it(
    "a Markdown-only wave runs no review job and lands",
    async () => {
      const f = fixture({ ext: ".md" });
      await f.throughPr();
      expect(f.started.some((j) => f.cmdOf(j).startsWith("risa review"))).toBe(false);
      expect(landJobs(f)).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "out of credits (4): each merged slice with no pass is reviewed first, then it lands with --no-review",
    async () => {
      const f = fixture();
      const w = f.read();
      f.reviews[1] = { head: w.slices[0].head, verdict: "pass", at: iso(T0) };
      await f.throughPr();
      f.end(f.last().id, 4);
      await stepWave("crust", f.deps);
      expect(f.read().landing.noReview).toBe(true);
      expect(f.read().slices.map((/** @type {any} */ s) => s.reviewAgent?.id ?? null)).toEqual([null, "rv2"]);
      expect(landJobs(f)).toEqual([]);
      f.reviews[2] = { head: w.slices[1].head, verdict: "pass", at: iso(T0) };
      await stepWave("crust", f.deps);
      expect(landJobs(f).map((j) => f.cmdOf(j))).toEqual([
        "risa land crust -m fix(crust): wave 1 (BAKE-1, BAKE-2) --no-review",
      ]);
    },
    scaledWait(60_000),
  );

  it(
    "Codex with no verdict (75) three times raises unrecognised, with no fourth job",
    async () => {
      const f = fixture();
      await f.throughPr();
      for (let i = 0; i < 3; i++) {
        f.end(f.last().id, 75);
        await stepWave("crust", f.deps);
      }
      expect(f.started.filter((j) => f.cmdOf(j).startsWith("risa review"))).toHaveLength(3);
      expect(openCases(f.read())).toEqual(["unrecognised"]);
      expect(landJobs(f)).toEqual([]);
    },
    scaledWait(60_000),
  );
});

describe("the landing's refusals", () => {
  /** A fixture through a clean Codex verdict to its first landing job. */
  async function toLanding() {
    const f = fixture();
    await f.throughPr();
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    expect(landJobs(f)).toHaveLength(1);
    return f;
  }

  it(
    "stale-head runs it once more with no exception; a second raises land-refused with the cause and line",
    async () => {
      const f = await toLanding();
      f.landEnd({ exit: 1, cause: "stale-head", why: "the head moved under the gate" });
      f.end(f.last().id, 1);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(2);
      expect(openCases(f.read())).toEqual([]);
      f.landEnd({ exit: 1, cause: "stale-head", why: "the head moved again" });
      f.end(f.last().id, 1);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(2);
      const ex = f.read().exceptions.find((/** @type {any} */ e) => e.state === "open");
      expect(ex.case).toBe("land-refused");
      expect(ex.evidence).toMatchObject({ cause: "stale-head", why: "the head moved again" });
    },
    scaledWait(60_000),
  );

  it(
    "skeptic raises at once",
    async () => {
      const f = await toLanding();
      f.landEnd({ exit: 1, cause: "skeptic", why: "the skeptic said no" });
      f.end(f.last().id, 1);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(1);
      expect(f.read().exceptions[0]).toMatchObject({ case: "land-refused", evidence: { cause: "skeptic" } });
    },
    scaledWait(60_000),
  );

  it(
    "exit 75 runs it again three times, then raises",
    async () => {
      const f = await toLanding();
      for (let i = 0; i < 4; i++) {
        f.landEnd({ exit: 75, cause: "queue", why: "the queue couldn't answer" });
        f.end(f.last().id, 75);
        await stepWave("crust", f.deps);
      }
      expect(landJobs(f)).toHaveLength(4);
      expect(openCases(f.read())).toEqual(["land-refused"]);
    },
    scaledWait(60_000),
  );
});

describe("a Codex job's reviewed head (RISA-2264)", () => {
  /**
   * The codex job's reported head and the branch's: the job starts at T0 + 10 min; EVS, given the
   * topic branch's head, are the run log's codex events.
   * @param {(head: string) => { at: number, head: string, pr?: number }[]} evs
   */
  function codexHead(evs) {
    const f = fixture();
    const wave = f.read();
    const head = gitOut(f.topicDir, ["rev-parse", "prd/crust"]);
    wave.lines.push({ part: "pr", result: `opened PR #7 ${PR_URL}` }, { job: "jc", at: iso(T0 + 600_000) });
    wave.jobs = { codex: { id: "jc" } };
    for (const e of evs(head))
      appendEvent(
        f.deps.env.RISA_RUN_LOG,
        "codex",
        { topic: "crust", pr: e.pr ?? 7, head: e.head, findings: 1 },
        { now: new Date(e.at) },
      );
    const out = landSeam.facts(wave, { jobs: { jc: { id: "jc", state: "ended", exit: 1 } } }, f.deps);
    return { head, got: out.jobs.jc.head };
  }

  it(
    "with only an earlier event (deduplicated by landing/review.sh), takes its head when it is the branch's current head",
    () => {
      const r = codexHead((head) => [{ at: T0, head }]);
      expect(r.got).toBe(r.head);
    },
    scaledWait(60_000),
  );

  it(
    "an earlier event on another head or PR leaves no head; an event after the start is preferred",
    () => {
      expect(codexHead(() => [{ at: T0, head: "0".repeat(40) }]).got).toBe(null);
      expect(codexHead((head) => [{ at: T0, head, pr: 8 }]).got).toBe(null);
      const later = "1".repeat(40);
      expect(
        codexHead((head) => [
          { at: T0, head },
          { at: T0 + 700_000, head: later },
        ]).got,
      ).toBe(later);
    },
    scaledWait(60_000),
  );
});
