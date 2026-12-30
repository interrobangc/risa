// Asking Claude for an account's limits (limits.ts): its answer read, and the command run, a stub in Claude's place.
// Every answer is fictional.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../test-support/test-env.mjs";
import { testTempDir } from "../../test-support/test-temp.mjs";
import { askLimits, parseLimits } from "./limits.ts";

const RESET = "2026-12-05T17:00:00+00:00";
const row = (/** @type {string} */ kind, /** @type {any} */ percent, extra = {}) => ({
  kind,
  percent,
  resets_at: RESET,
  scope: null,
  ...extra,
});
const scoped = (/** @type {string} */ name, /** @type {any} */ percent) =>
  row("weekly_scoped", percent, { scope: { model: { display_name: name } } });
/** An answer whose report is REPORT, with what the run cost. */
const answer = (/** @type {any} */ report, /** @type {any} */ cost = { total_cost_usd: 0 }) =>
  [{ type: "system" }, { type: "assistant", usage_report: report }, { type: "result", ...cost }]
    .map((m) => JSON.stringify(m))
    .join("\n");
const limits = (/** @type {any} */ ...rows) => answer({ rate_limits: { limits: rows } });
const ALL = ["five_hour", "weekly", "weekly:fable"];

describe("parseLimits", () => {
  it("names each limit by its kind and its model, wherever it stands, and skips another model's", () => {
    const got = parseLimits(limits(scoped("Quill", 90), scoped("Fable", 43), row("weekly_all", 52), row("session", 7), row("monthly", 1))); // prettier-ignore
    const resetsAt = Date.parse(RESET);
    expect(got).toEqual({
      windows: {
        five_hour: { percent: 7, resetsAt },
        weekly: { percent: 52, resetsAt },
        "weekly:fable": { percent: 43, resetsAt },
      },
      problems: {},
      cost: 0,
    });
  });

  it("gives a limit with no row its problem, and the others their figures", () => {
    const got = parseLimits(limits(row("weekly_all", 52)));
    expect(Object.keys(got.windows)).toEqual(["weekly"]);
    expect(Object.keys(got.problems).sort()).toEqual(["five_hour", "weekly:fable"]);
  });

  it("has a problem and no 0 for each limit it can't read", () => {
    for (const out of [
      "",
      "not json",
      answer(undefined),
      answer({}),
      answer({ rate_limits: { limits: {} } }),
    ]) {
      const got = parseLimits(out);
      expect(got.windows).toEqual({});
      expect(Object.keys(got.problems).sort()).toEqual(ALL);
    }
    const odd = parseLimits(limits(row("weekly_all", "31"), row("session", 5, { resets_at: "soon" }), scoped("Fable", null))); // prettier-ignore
    expect(odd.windows).toEqual({});
    expect(Object.keys(odd.problems).sort()).toEqual(ALL);
  });

  it("reads what the run cost, null when the answer doesn't say", () => {
    expect(parseLimits(answer({}, { total_cost_usd: 0.02 })).cost).toBe(0.02);
    expect(parseLimits(answer({}, {})).cost).toBeNull();
  });
});

it("says that a line of the answer was torn, and reads the rest", () => {
  const whole = limits(row("weekly_all", 52));
  expect(parseLimits(whole).fault).toBeUndefined();
  const torn = parseLimits(whole.slice(0, -5));
  expect(torn).toMatchObject({ windows: { weekly: { percent: 52 } }, cost: null, fault: expect.any(String) });
});

describe("askLimits", () => {
  /** A stub claude that notes how it was run, then runs SCRIPT; and the env that names it. */
  const stub = (/** @type {string} */ script) => {
    const home = realpathSync(testTempDir("claude-limits-"));
    mkdirSync(join(home, "crew"));
    const bin = join(home, "claude-stub");
    writeFileSync(join(home, "answer"), limits(row("weekly_all", 52)));
    writeFileSync(
      bin,
      `#!/bin/sh\nprintf '%s\\n' "$PWD" "$CLAUDE_CONFIG_DIR" "$@" > "${home}/ran"\n${script}\n`,
      { mode: 0o755 },
    );
    return {
      home,
      env: childEnv({ HOME: home, RISA_CLAUDE_BIN: bin }),
      ran: () => readFileSync(join(home, "ran"), "utf8").trim().split("\n"),
    };
  };

  it("runs /usage in Risa's own folder, under the account's", async () => {
    const { home, env, ran } = stub(`cat "$HOME/answer"`);
    const got = await askLimits(join(home, "crew"), { env });
    expect(got.windows.weekly?.percent).toBe(52);
    const [cwd, account, ...args] = ran();
    expect([cwd, account]).toEqual([join(home, ".risa"), join(home, "crew")]);
    expect(args.slice(0, 2)).toEqual(["-p", "/usage"]);
    expect(args).toContain("--no-session-persistence");
  });

  it("says a failed run, one that doesn't start and one that doesn't end as every limit's problem", async () => {
    const failed = stub(`cat "$HOME/answer"; exit 3`);
    const slow = stub(`cat "$HOME/answer"; exec sleep 30`);
    const answers = [
      await askLimits(null, { env: failed.env }),
      await askLimits(null, { env: { ...failed.env, RISA_CLAUDE_BIN: join(failed.home, "none") } }),
      await askLimits(null, { env: slow.env, limitMs: 2000 }),
    ];
    // One that hangs once it has answered still says what it cost.
    expect(answers.map((a) => a.cost)).toEqual([0, null, 0]);
    for (const got of answers) {
      expect(got.windows).toEqual({});
      expect(Object.keys(got.problems).sort()).toEqual(ALL);
    }
  });
});
