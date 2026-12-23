// The cost report counts Codex runs (codex-adapter-later slice 4): a fixture Codex home
// (RISA_CODEX_HOME) beside an empty Claude projects folder (RISA_CLAUDE_PROJECTS), read in
// process through projectRows with no hub rows. Every log, id and model here is made up but
// gpt-5.3-codex, which the price table prices.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectRows } from "./ledger.ts";
import { FACTS } from "./transcript-fixture.ts";
import { BASE_MODEL, PRICES, unpricedModels, weightedTokens } from "./token-price.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const root = tempDir("cost-codex-");
const main = join(root, "main.repo");
const projects = join(root, "projects");
const home = join(root, "codex-home");
const env = { ...process.env, RISA_MAIN: main, RISA_CLAUDE_PROJECTS: projects, RISA_CODEX_HOME: home };
/** No hub rows: only the live logs count. */
const hub = () => [];

const usage = (/** @type {number[]} */ [input, cached, output, reasoning]) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
  reasoning_output_tokens: reasoning,
  total_tokens: input + output,
});

/**
 * A Codex log in CWD (on git BRANCH, if given) on MODEL, one token_count per turn of TURNS
 * ([input, cached, output, reasoning]), after the project's instructions and PROMPT, if given.
 */
function log(
  /** @type {string} */ id,
  /** @type {string} */ cwd,
  /** @type {string} */ model,
  turns,
  /** @type {string | undefined} */ branch = undefined,
  /** @type {string | undefined} */ prompt = undefined,
) {
  const total = [0, 0, 0, 0];
  const git = branch ? { git: { commit_hash: "abc123", branch, repository_url: null } } : {};
  const lines = [
    { timestamp: "2026-12-01T10:00:00.000Z", type: "session_meta", payload: { id, cwd, ...git } },
    { timestamp: "2026-12-01T10:00:01.000Z", type: "turn_context", payload: { cwd, model } },
  ];
  const said = (/** @type {string} */ text) => ({
    timestamp: "2026-12-01T10:00:02.000Z",
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
  });
  if (prompt) lines.push(said("# AGENTS.md instructions\n\nBe brief."), said(prompt));
  turns.forEach((t, i) => {
    t.forEach((v, k) => (total[k] += v));
    lines.push({
      timestamp: `2026-12-01T10:0${i + 1}:00.000Z`,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { total_token_usage: usage(total), last_token_usage: usage(t), model_context_window: 400000 },
      },
    });
  });
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

const put = (/** @type {string} */ name, /** @type {string} */ text) => {
  const dir = join(home, "sessions", "2026", "12", "01");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};

let slicePath = "";
let ownPath = "";
beforeAll(() => {
  mkdirSync(main, { recursive: true });
  mkdirSync(projects, { recursive: true });
  // A slice builder's log: two turns, both kept (same model, same counts: only the id parts them).
  slicePath = put(
    "rollout-2026-12-01T10-00-00-s1.jsonl",
    log(
      "s1",
      join(main, ".loops", "t-2"),
      "gpt-5.3-codex",
      [
        [1000, 400, 300, 100],
        [1000, 400, 300, 100],
      ],
      "slice/t/2",
    ),
  );
  // Topic t-2's own orchestrator, in a worktree named as t's slice 2 is: its prd branch
  // makes it t-2's, never t's; and an unlisted variant of a priced model, unpriced.
  ownPath = put(
    "rollout-2026-12-01T10-00-00-q1.jsonl",
    log("q1", join(main, ".loops", "t-2"), "gpt-5.3-codex-spark", [[11, 0, 3, 0]], "prd/t-2"),
  );
  put(
    "rollout-2026-12-01T10-00-00-p1.jsonl",
    log("p1", join(main, ".loops", "plan-t", "loops"), "gpt-zephyr-9", [[50, 0, 20, 5]]),
  );
  put(
    "rollout-2026-12-01T10-00-00-o1.jsonl",
    log("o1", join(main, ".loops", "t"), "gpt-5.3-codex", [[7, 0, 1, 0]]),
  );
  // Another topic's slice and a folder outside .loops: neither is topic t's.
  put(
    "rollout-2026-12-01T10-00-00-x1.jsonl",
    log("x1", join(main, ".loops", "tx-1"), "gpt-5.3-codex", [[9, 0, 9, 0]]),
  );
  put("rollout-2026-12-01T10-00-00-m1.jsonl", log("m1", main, "gpt-5.3-codex", [[9, 0, 9, 0]]));
});
afterAll(() => removeTemp(root));

describe("the cost report on Codex logs", () => {
  it("ties each turn to planning, its slice or orchestration, with the token split", () => {
    const { rows } = projectRows(main, "p", { ...FACTS, topic: "t", env, hub });
    const slice = rows.filter((r) => r.line === "slice 2");
    expect(slice.map((r) => r.id)).toEqual([`${slicePath}#0`, `${slicePath}#1`]);
    expect(slice[0]).toMatchObject({
      model: "gpt-5.3-codex",
      input: 600,
      cacheRead: 400,
      output: 300,
      cacheWrite: 0,
      at: "2026-12-01T10:01:00.000Z",
    });
    expect(rows.map((r) => r.line).sort()).toEqual(["orchestration", "planning", "slice 2", "slice 2"]);
  });

  it("prices a priced Codex model's rows and names an unpriced one", () => {
    const { rows } = projectRows(main, "p", { ...FACTS, topic: "t", env, hub });
    const slice = rows.find((r) => r.line === "slice 2");
    const p = PRICES["gpt-5.3-codex"];
    expect(weightedTokens(slice)).toBeCloseTo(
      (600 * p.input + 400 * p.read + 300 * p.output) / PRICES[BASE_MODEL].input,
    );
    expect(unpricedModels(rows)).toEqual(["gpt-zephyr-9"]);
  });

  it("tells topic t's slice 2 from topic t-2 by the log's branch", () => {
    const t = projectRows(main, "p", { ...FACTS, topic: "t", env, hub }).rows;
    expect(t.some((r) => r.id.startsWith(ownPath))).toBe(false);
    const own = projectRows(main, "p", { ...FACTS, topic: "t-2", env, hub }).rows;
    expect(own.map((r) => [r.id, r.line])).toEqual([[`${ownPath}#0`, "orchestration"]]);
    expect(unpricedModels(own)).toEqual(["gpt-5.3-codex-spark"]);
  });

  it("tells a Codex builder by its prompt, after the project's instructions (RISA-4690)", () => {
    put(
      "rollout-2026-12-01T10-00-00-b1.jsonl",
      log(
        "b1",
        join(main, ".loops", "lamp"),
        "gpt-5.3-codex",
        [[70, 0, 1, 0]],
        "prd/lamp",
        'You are the builder for "lamp": go.',
      ),
    );
    const { rows } = projectRows(main, "p", { ...FACTS, topic: "lamp", env, hub });
    expect(rows.map((r) => [r.line, r.input])).toEqual([["builder", 70]]);
  });

  it("with --since, a reviewer still follows a Codex builder whose log is older than the range (RISA-4690)", () => {
    const at = join(main, ".loops", "wick");
    const own = (/** @type {string} */ id, /** @type {number} */ input, /** @type {string} */ prompt) =>
      put(
        `rollout-2026-12-01T10-00-00-${id}.jsonl`,
        log(id, at, "gpt-5.3-codex", [[input, 0, 1, 0]], "prd/wick", prompt),
      );
    // As long as a real log's opening: the prompt is past the head read first.
    const old = own(
      "w1",
      500,
      `${"Codex's instructions. ".repeat(5000)}\nYou are the builder for "wick": go.`,
    );
    utimesSync(old, new Date("2026-11-30T12:00:00Z"), new Date("2026-11-30T12:00:00Z"));
    own("w2", 60, "You are a skeptic.");
    const { rows } = projectRows(main, "p", { ...FACTS, topic: "wick", since: "2026-12-01", env, hub });
    expect(rows.map((r) => [r.line, r.input])).toEqual([["builder", 60]]);
  });

  it("with no Codex home, reads only the Claude transcripts, as before", () => {
    const none = { ...env, RISA_CODEX_HOME: join(root, "no-such-home") };
    expect(projectRows(main, "p", { ...FACTS, topic: "t", env: none, hub }).rows).toEqual([]);
  });
});
