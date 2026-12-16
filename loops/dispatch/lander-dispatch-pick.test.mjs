// The dispatcher's pick and the opener for a lander wave (fix-lander slice 8, RISA-2064): rule
// 2's lander cases (dispatch-pick.ts) and the opener's fresh start for a marked record
// (open-session.ts). Pure. All fictional: a bakery project, topic `crust`.
import { describe, expect, it } from "vitest";
import { toolCmd } from "../config/config.ts";
import { chooseCommand } from "../sessions/open-session.ts";
import { pick } from "./dispatch-pick.ts";

const NOW = Date.parse("2026-12-04T09:00:00.000Z");

// ---- the pick ------------------------------------------------------------------------------

const crust = (/** @type {Record<string, any>} */ extra = {}) => ({
  topic: "crust",
  flags: ["standing", "lander"],
  after: [],
  hot: [],
  state: "running",
  waiting: 1,
  open: 1,
  ...extra,
});
const facts = (/** @type {Record<string, any>} */ s, /** @type {Record<string, any>} */ more = {}) => ({
  now: NOW,
  rows: [crust(more.row)],
  worktrees: [{ name: "crust", branch: "prd/crust" }],
  sessions: [{ name: "prd-crust", live: false, managed: true, ...s }],
  ...more.facts,
});

describe("rule 2's lander cases", () => {
  it("running: not reopened, with the PRD's reason; open: a reopen with counted false, but not on a held row", () => {
    const running = pick(facts({ lander: "running" }));
    expect(running.action).not.toBe("reopen");
    expect(running.reasons.find((r) => r.topic === "crust")?.why).toBe(
      `its wave is run by the lander (\`${toolCmd.prd} lander state crust\`): not reopened`,
    );
    expect(pick(facts({ lander: "open" }))).toMatchObject({
      action: "reopen",
      topic: "crust",
      session: "prd-crust",
      counted: false,
    });
    // A held row's closer stays down too (RISA-2571).
    const held = pick(facts({ lander: "open" }, { row: { flags: ["standing", "lander", "hold"] } }));
    expect(held.action).not.toBe("reopen");
    expect(held.reasons.find((r) => r.topic === "crust")?.why).toMatch(/^on hold/);
    // Past the reopen limit too: that count is not its.
    expect(pick(facts({ lander: "open" }, { facts: { reopens: { "prd-crust": 2 } } }))).toMatchObject({
      action: "reopen",
      counted: false,
    });
    // Marked opened (the closer was taken): an ordinary death, counted.
    const opened = pick(facts({ lander: "opened" }));
    expect(opened.action).toBe("reopen");
    expect(opened.counted).toBeUndefined();
  });

  it("open on a standing row with no item open and no slice worktree: still a reopen", () => {
    expect(pick(facts({ lander: "open" }, { row: { waiting: 0, open: 0 } }))).toMatchObject({
      action: "reopen",
      counted: false,
    });
    expect(pick(facts({}, { row: { waiting: 0, open: 0 } })).action).toBe("none");
  });

  it("a record that isn't managed: open is reopened, running is not", () => {
    expect(pick(facts({ lander: "open", managed: false }))).toMatchObject({
      action: "reopen",
      counted: false,
    });
    expect(pick(facts({ lander: "running", managed: false })).action).toBe("none");
  });

  it("a drain and a usage stall pass the closer over as any reopen", () => {
    const drain = { state: /** @type {const} */ ("draining"), why: "five-hour at 91%" };
    expect(pick(facts({ lander: "open" }, { facts: { drain } })).action).toBe("none");
    expect(pick(facts({ lander: "open", stalled: true })).action).toBe("none");
  });
});

// ---- the opener ----------------------------------------------------------------------------

describe("the opener's choice for a marked record", () => {
  it("is fresh with the resume prompt, never the saved conversation, a tab-era record or headless", () => {
    const base = {
      dir: "/w/.loops/crust",
      branch: "prd/crust",
      runThrough: true,
      wrapper: "/o/session.sh",
    };
    for (const lander of ["open", "opened", "running"]) {
      const tab = chooseCommand({ ...base, record: { managed: true, lander } });
      expect(tab.mode).toBe("fresh");
      expect(tab.command).toContain(`"$(/o/prompt.sh orchestrator crust --resume --auto)"`);
      const headless = chooseCommand({
        ...base,
        record: { managed: true, lander, headless: true, sessionId: "s1", configDir: "/c" },
        headless: { live: false, configDir: "/c", transcript: true },
      });
      expect(headless.mode).toBe("fresh");
      expect(headless.command).toContain("--resume --auto)");
    }
    const unmarked = { managed: true, headless: true, sessionId: "s1", configDir: "/c" };
    expect(
      chooseCommand({
        ...base,
        record: unmarked,
        headless: { live: false, configDir: "/c", transcript: true },
      }).mode,
    ).toBe("resume");
  });
});
