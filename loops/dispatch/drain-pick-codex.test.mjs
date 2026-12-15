// The dispatcher's starts and resumes judged by the CLI their role runs on: Codex's drain for a
// kind on Codex, Claude's otherwise. Pure: facts in, a pick or a resume decision out.
import { describe, expect, it } from "vitest";
import { pick } from "./dispatch-pick.ts";
import { resumeDecision } from "./resume-decision.ts";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const MIN = 60_000;
const normal = { state: "normal", why: "under the line" };
const limited = { state: "limited", why: "weekly 97%" };
const planned = { topic: "t", flags: [], after: [], hot: [], state: "planned", waiting: 1 };

const startOf = (extra) => pick({ now: NOW, rows: [planned], ...extra });

describe("the pick's drain hold by CLI", () => {
  it("starts on Codex's normal drain when Claude is limited and orchestrators run on Codex", () => {
    const p = startOf({ drain: limited, codexDrain: normal, codexKinds: ["prd"] });
    expect(p.action).toBe("start");
  });
  it("holds on Claude's drain when orchestrators run on Claude", () => {
    const p = startOf({ drain: limited, codexDrain: normal, codexKinds: [] });
    expect(p.action).not.toBe("start");
    expect(p.why).toContain("usage is limited");
  });
  it("holds on Codex's limit, naming Codex's usage, with Claude normal", () => {
    const p = startOf({ drain: normal, codexDrain: limited, codexKinds: ["prd"] });
    expect(p.action).not.toBe("start");
    expect(JSON.stringify(p)).toContain("Codex usage is limited");
  });
  it("judges a plan by the planner's CLI apart from the orchestrator's", () => {
    const draft = { ...planned, state: "draft", waiting: 0 };
    const p = pick({
      now: NOW,
      rows: [draft],
      drain: normal,
      codexDrain: limited,
      codexKinds: ["prd"],
    });
    expect(p.action).not.toBe("plan-blocked");
    expect(JSON.stringify(p.reasons)).not.toContain("Codex usage");
  });
  it("picks as today with no Codex roles", () => {
    expect(startOf({ drain: normal }).action).toBe("start");
    expect(startOf({ drain: limited }).action).not.toBe("start");
  });
});

describe("the resume's drain by CLI", () => {
  const worktrees = [{ name: "a", branch: "prd/a" }];
  const decide = (over) =>
    resumeDecision({
      marks: [
        {
          session: "prd-a",
          stalled: {
            at: new Date(NOW - 120 * MIN).toISOString(),
            error: "limited",
            resetsAt: new Date(NOW - MIN).toISOString(),
            pid: 99_999_999,
          },
        },
      ],
      sessions: [
        {
          name: "prd-a",
          live: false,
          managed: true,
          pid: 99_999_999,
          started: new Date(NOW - 180 * MIN).toISOString(),
        },
      ],
      worktrees,
      rows: [],
      now: NOW,
      ...over,
    });
  it("resumes a Codex orchestrator when Codex is normal though Claude is limited", () => {
    const d = decide({ drain: limited, codexDrain: normal, codexKinds: ["prd"] });
    expect(d.claim.map((c) => c.session)).toEqual(["prd-a"]);
  });
  it("leaves a Codex orchestrator while Codex is limited", () => {
    const d = decide({ drain: normal, codexDrain: limited, codexKinds: ["prd"] });
    expect(d.claim).toEqual([]);
  });
  it("judges a Claude orchestrator by Claude's drain", () => {
    const d = decide({ drain: limited, codexDrain: normal, codexKinds: [] });
    expect(d.claim).toEqual([]);
  });
  it("resumes as today with no Codex roles", () => {
    expect(decide({ drain: normal }).claim.map((c) => c.session)).toEqual(["prd-a"]);
  });
});
