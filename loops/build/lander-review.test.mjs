// The diff review record (fix-lander slice 5): the review agent, `risa lander review` and the
// verdict's facts, on lander-review-fixture.ts's bakery repo.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { applyResult } from "./lander-plan.ts";
import { realAgentJobs } from "../test-support/real-agent-jobs.ts";
import { PLAN, PRD_LINE, fixture } from "./lander-review-fixture.ts";
import * as reviewSeam from "./lander-review.ts";
import { BIN, commands, sliceCriteria } from "./lander-review.ts";
import { askBack, writeWave } from "./lander-store.ts";
import { gatherFacts, stepWave } from "./lander.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const open = (/** @type {any} */ w) => w.exceptions.filter((/** @type {any} */ e) => e.state === "open");

describe("the diff review record", () => {
  it(
    "through real jobs: a review agent starts, reads live, and its end is collected (RISA-4773)",
    async () => {
      const f = fixture();
      const real = realAgentJobs(f.deps, join(f.main, ".."));
      await stepWave("crust", real.deps);
      const { id } = f.read().slices[0].reviewAgent;
      expect(real.record(id)).toMatchObject({ state: "running", label: "review-crust-1", cwd: f.sliceDir });
      const state = async () => (await gatherFacts(f.read(), real.deps)).agents[id]?.state;
      expect(await state()).toBe("live");
      await stepWave("crust", real.deps);
      expect(f.read().slices[0].reviewAgent.id).toBe(id);
      real.answer(id, "clean");
      const ended = real.wait(id);
      expect(ended.stdout).toContain(`Job result: ${id}\nclean`);
      expect(ended.status, ended.stderr).toBe(0);
      expect(await state()).toBe("ended");
    },
    scaledWait(90_000),
  );

  it(
    "with the Codex mark, a checked slice gets one Sonnet review agent, this release's bin first, no merge; a pass merges it",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(1);
      expect(f.agents[0]).toMatchObject({ model: "sonnet", label: "review-crust-1", cwd: f.sliceDir });
      expect(f.agents[0].prompt).toContain("ORDERS-HANDED-IN");
      expect(f.agents[0].env.PATH.split(":")[0]).toBe(BIN);
      expect(f.merged()).toBe(false);
      expect(f.review(["--verdict", "pass", "--why", "does what the item asks"])).toBe(0);
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(true);
      expect(f.agents).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a send-back raises send-back with the why as evidence; a wake's pass then merges it",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      expect(f.review(["--verdict", "send-back", "--why", "no regression test"])).toBe(0);
      await stepWave("crust", f.deps);
      const [ex] = open(f.read());
      expect(ex).toMatchObject({
        case: "send-back",
        slice: 1,
        evidence: { head: f.head, findings: "no regression test" },
      });
      expect(f.merged()).toBe(false);
      f.end("a1");
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "pass" }, {}, f.deps.now()),
        f.hub,
      );
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "a new commit on the slice after a pass gives review again",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      expect(f.review(["--verdict", "pass", "--why", "fine"])).toBe(0);
      const head2 = f.commit("crisper\n");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(f.agents[1].prompt).toContain(`git diff prd/crust...${head2}`);
      expect(f.merged()).toBe(false);
    },
    scaledWait(60_000),
  );

  it(
    "a stale agent's verdict for an older head is refused and doesn't count for the new head; the old agent is stopped (RISA-2069)",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      const head2 = f.commit("crisper\n");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(f.stops).toEqual(["a1"]);
      expect(f.agents[1].prompt).toContain(`--head ${head2}`);
      const before = JSON.stringify(f.read());
      expect(f.review(["--verdict", "pass", "--why", "fine"], f.head)).toBe(1);
      expect(f.lines.at(-1)).toMatch(/stale review/);
      expect(JSON.stringify(f.read())).toBe(before);
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(false);
      expect(f.review(["--verdict", "pass", "--why", "fine"], head2.slice(0, 10))).toBe(0);
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "a verdict with no --head is a usage error",
    () => {
      const f = fixture();
      expect(commands.review(["crust", "1", "--verdict", "pass", "--why", "fine"], f.deps)).toBe(2);
    },
    scaledWait(60_000),
  );

  it(
    "with no mark, no agent starts and the slice merges",
    async () => {
      const f = fixture({ codexOut: false });
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(0);
      expect(f.merged()).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "while the drain says draining, no review agent starts",
    async () => {
      const f = fixture();
      f.deps.drain = "draining";
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(0);
      expect(f.merged()).toBe(false);
    },
    scaledWait(60_000),
  );

  it(
    "two agents ending with no verdict raise unrecognised",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      f.end("a1");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(open(f.read())).toHaveLength(0);
      f.end("a2");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(open(f.read()).map((/** @type {any} */ e) => e.case)).toEqual(["unrecognised"]);
    },
    scaledWait(60_000),
  );

  it(
    "refuses a verdict for a back wave, a wave asked back, another machine, a slice not in the wave and a long why, each in one line, the record unchanged",
    async () => {
      const cases = [
        { set: (/** @type {any} */ f) => writeWave({ ...f.read(), state: "back" }, f.hub) },
        {
          set: (/** @type {any} */ f) => {
            const w = f.read();
            askBack({
              project: f.project,
              topic: "crust",
              wave: 1,
              startedAt: w.startedAt,
              why: "by hand",
              by: "user",
              ...f.hub,
            });
          },
        },
        { machine: "oven-b" },
        {
          args: (/** @type {any} */ f) => [
            "crust",
            "2",
            "--head",
            f.head,
            "--verdict",
            "pass",
            "--why",
            "fine",
          ],
        },
        {
          args: (/** @type {any} */ f) => [
            "crust",
            "1",
            "--head",
            f.head,
            "--verdict",
            "pass",
            "--why",
            "x".repeat(601),
          ],
        },
      ];
      for (const c of cases) {
        const f = fixture({ machine: c.machine });
        c.set?.(f);
        const before = JSON.stringify(f.read());
        const args = c.args?.(f) ?? ["crust", "1", "--head", f.head, "--verdict", "pass", "--why", "fine"];
        const code = commands.review(args, f.deps);
        expect(code).not.toBe(0);
        expect(f.lines).toHaveLength(1);
        expect(JSON.stringify(f.read())).toBe(before);
      }
    },
    scaledWait(60_000),
  );

  it(
    "the prompt holds the item's title, the criteria and the diff command, and nothing of the PRD",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      const p = f.agents[0].prompt;
      expect(p).toContain("A crisper crust");
      expect(p).toContain("the crust comes out pale");
      expect(p).toContain("The crust browns at 220 degrees.");
      expect(p).toContain(`git diff prd/crust...${f.head}`);
      expect(p).toContain(`risa lander review crust 1 --head ${f.head} --verdict pass|send-back`);
      expect(p).not.toContain(PRD_LINE);
    },
    scaledWait(60_000),
  );
});

describe("the project's branches", () => {
  it(
    "diffs against the topic's PRD branch by the config's prefix and reads its plans folder (RISA-2067)",
    async () => {
      const f = fixture();
      const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      f.deps.config = {
        ...base,
        paths: { ...base.paths, plans: "notes" },
        branches: { ...base.branches, prefixes: { ...base.branches.prefixes, prd: "topic/" } },
      };
      mkdirSync(join(f.main, ".loops", "crust", "notes"));
      writeFileSync(join(f.main, ".loops", "crust", "notes", "crust-plan.md"), PLAN.replace("220", "230"));
      const wave = f.read();
      const r = await reviewSeam.steps.review(
        { kind: "review", slice: 1, head: f.head },
        { wave, topic: "crust", deps: f.deps },
      );
      expect(r).toEqual({ agent: "a1" });
      expect(f.agents[0].prompt).toContain(`git diff topic/crust...${f.head}`);
      expect(f.agents[0].prompt).not.toContain("prd/crust");
      expect(f.agents[0].prompt).toContain("The crust browns at 230 degrees.");
    },
    scaledWait(60_000),
  );
});

describe("a plan that can't be read (RISA-3441)", () => {
  it(
    "an unreadable plan logs and the prompt has no criteria; a missing one logs nothing",
    async () => {
      const f = fixture();
      const plan = join(f.main, ".loops", "crust", "plans", "crust-plan.md");
      const step = async () =>
        reviewSeam.steps.review(
          { kind: "review", slice: 1, head: f.head },
          { wave: f.read(), topic: "crust", deps: f.deps },
        );
      rmSync(plan);
      await step();
      expect(f.agents[0].prompt).not.toContain("The crust browns at 220 degrees.");
      expect(f.lines.filter((l) => l.includes(plan))).toEqual([]);
      mkdirSync(plan);
      await step();
      expect(f.agents.at(-1)?.prompt).toContain(`git diff prd/crust...${f.head}`);
      expect(f.agents.at(-1)?.prompt).not.toContain("The crust browns at 220 degrees.");
      expect(f.lines.filter((l) => l.includes(plan))).toHaveLength(1);
    },
    scaledWait(60_000),
  );
});

describe("the prompt's parts", () => {
  it("reads only the named slice's criteria", () => {
    const plan = `${PLAN}\n## Slice 2: Softer\n\n**Acceptance criteria:**\n\n- Soft.\n`;
    expect(sliceCriteria(plan, 2)).toContain("- Soft.");
    expect(sliceCriteria(plan, 1)).not.toContain("Soft");
    expect(sliceCriteria(plan, 3)).toBeNull();
  });
});

describe("the review agent's command", () => {
  it("asks for the machine's review entry's model, so the review still runs on that entry's program; with none, the role's own", () => {
    const dir = testTempDir("lander-review-machine-");
    const at = (/** @type {object} */ machine) => {
      const file = join(dir, "machine.json");
      writeFileSync(file, JSON.stringify({ repos: [], ...machine }));
      return reviewSeam.reviewModel({ env: { ...process.env, RISA_MACHINE_CONFIG: file }, log: () => {} });
    };
    const usual = at({});
    expect(usual).toBeTruthy();
    expect(at({ agents: { review: { cli: "codex", model: "gpt-test" } } })).toBe("gpt-test");
    expect(at({ agents: { review: { model: "gpt-test" } } })).toBe("gpt-test");
    // An entry for another role is not the review's.
    expect(at({ agents: { skeptic: { cli: "codex", model: "gpt-test" } } })).toBe(usual);
    // A config that doesn't load is said, by a caller that hands in no log too (RISA-5435).
    writeFileSync(join(dir, "machine.json"), "not json");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const env = { ...process.env, RISA_MACHINE_CONFIG: join(dir, "machine.json") };
      expect(reviewSeam.reviewModel({ env })).toBe(usual);
      expect(said.mock.calls.join()).toContain("doesn't load");
    } finally {
      said.mockRestore();
    }
  });

  it("starts this release's bin/risa job agent, never prd.sh, which refuses front commands (RISA-1984)", () => {
    const [cmd, args] = reviewSeam.agentCommand({ label: "review-crust-1", model: "sonnet", prompt: "read" });
    expect(cmd).toBe(join(BIN, "risa"));
    expect(cmd.endsWith(join("bin", "risa"))).toBe(true);
    expect(args).toEqual([
      "job",
      "agent",
      "--role",
      "review",
      "--model",
      "sonnet",
      "--label",
      "review-crust-1",
      "--",
      "read",
    ]);
  });
});
