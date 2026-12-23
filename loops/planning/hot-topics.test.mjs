// The running topics' hot files (hot-topics.ts), on rows and landed topics handed in.
import { describe, expect, it } from "vitest";
import { hotTopics, runningHot } from "./door.ts";

// RISA-2502: a topic's row reads `running` until `risa rm` drops its worktree, so one whose
// last wave has landed held its hot files against every other topic's gate.
describe("the hot-file gate skips a running topic whose last wave has landed", () => {
  /** @param {string} topic @param {string} hot @param {string[]} [flags] */
  const row = (topic, hot, flags = []) => ({ topic, state: "running", hot: [hot], flags });
  const beta = row("beta", "loops/");
  const gamma = row("gamma", "ci/");

  it("hotTopics drops a landed topic, never a standing one", () => {
    const topics = (/** @type {any[]} */ rs) => rs.map((x) => x.topic);
    expect(topics(hotTopics([beta, gamma], "own", { beta: { sha: "abc" } }))).toEqual(["gamma"]);
    expect(topics(hotTopics([beta, gamma], "own", {}))).toEqual(["beta", "gamma"]);
    expect(topics(hotTopics([beta, gamma], "own"))).toEqual(["beta", "gamma"]);
    const standing = row("beta", "loops/", ["standing"]);
    expect(topics(hotTopics([standing, gamma], "own", { beta: { sha: "abc" } }))).toEqual(["beta", "gamma"]);
  });
});

describe("hotTopics", () => {
  it("skips a running topic the plan's own row is After (RISA-1376)", () => {
    const row = (
      /** @type {string} */ topic,
      /** @type {string} */ state,
      /** @type {string[]} */ hot,
      after = [],
    ) => ({
      topic,
      state,
      hot,
      after,
    });
    const own = row("own", "running", [], ["beta"]);
    const others = [
      row("beta", "running", ["loops/"]),
      row("gamma", "running", ["ci/"]),
      row("delta", "idle", ["bin/"]),
    ];
    expect(hotTopics([own, ...others], "own").map((r) => r.topic)).toEqual(["gamma"]);
    expect(hotTopics(others, "own").map((r) => r.topic)).toEqual(["beta", "gamma"]);
    // A standing topic never closes: After it hides nothing (RISA-1737).
    const standing = [{ ...row("beta", "running", ["loops/"]), flags: ["standing"] }, ...others.slice(1)];
    expect(hotTopics([own, ...standing], "own").map((r) => r.topic)).toEqual(["beta", "gamma"]);
  });
});

describe("runningHot", () => {
  const row = (/** @type {string} */ topic, state = "running", /** @type {string[]} */ flags = []) => ({
    topic,
    state,
    hot: ["loops/"],
    flags,
  });

  it("asks which of the other running topics have landed, never a standing one, and leaves those out", () => {
    const rows = [
      row("own"),
      row("beta"),
      row("gamma"),
      row("idle", "idle"),
      row("fixes", "running", ["standing"]),
    ];
    /** @type {string[][]} */
    const asked = [];
    const landed = (/** @type {string[]} */ topics) => (asked.push(topics), { beta: { sha: "abc" } });
    const got = runningHot("own", { rows: () => rows, landed });
    expect(asked).toEqual([["beta", "gamma"]]);
    expect(got).toMatchObject({ ok: true, running: [{ topic: "gamma" }, { topic: "fixes" }] });
  });

  it("gives a failed listing's first line, or says what failed", () => {
    const failing = (/** @type {string} */ why) => ({
      rows: () => {
        throw new Error(why);
      },
      landed: () => ({}),
    });
    expect(runningHot("own", failing("no hub\nat x"))).toEqual({ ok: false, error: "no hub" });
    expect(runningHot("own", failing(""))).toEqual({ ok: false, error: "prd list --json failed" });
  });
});
