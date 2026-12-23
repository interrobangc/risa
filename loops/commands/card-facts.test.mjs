// What the card gate is handed (card-facts.ts): the asks as its port, over a files store; the running
// topics, over a throwaway repo's landings; a failed listing's reason. All of it is fictional.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { answerAsk, createAsk, getAsk } from "../attention/door.ts";
import { archiveAsks } from "../attention/tidy.ts";
import { askPort, asksDir, failReason, runningTopics } from "./card-facts.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";

describe("askPort", () => {
  it("lists a topic's asks, archived ones too, and writes through the store", () => {
    const dir = join(testTempDir("card-facts-"), "asks");
    const T = Date.parse("2026-11-20T09:00:00Z");
    const file = (/** @type {string} */ topic) =>
      createAsk(dir, { kind: "question", topic, text: "Build it?", card: true, now: T }).id;
    const [old, card, other] = [file("demo"), file("demo"), file("rye")];
    answerAsk(dir, old, "Go", { now: T });
    archiveAsks(dir, { owed: () => false, now: T + 5 * 86_400_000 });
    const port = askPort(dir);
    expect(port.list("demo").map((a) => [a.id, a.archived === true])).toEqual([
      [old, true],
      [card, false],
    ]);
    expect(port.get(old)?.answer).toBe("Go");
    expect(port.get("a99")).toBeNull();
    const fresh = /** @type {any} */ (port.get(card));
    expect(port.awaiting(fresh)).toBe(true);
    port.change(card, () => null);
    expect(getAsk(dir, card)).toEqual(fresh);
    port.change(card, (a) => ({ ...a, planned: { at: "2026-11-20T10:00:00.000Z" } }));
    expect(getAsk(dir, card)?.planned).toEqual({ at: "2026-11-20T10:00:00.000Z" });
    port.dismiss(card, T + 1000);
    expect(getAsk(dir, card)?.doneAt).toBe("2026-11-20T09:00:01.000Z");
    expect(port.awaiting(/** @type {any} */ (port.get(card)))).toBe(false);
    expect(port.awaiting(/** @type {any} */ (port.get(other)))).toBe(true);
  });
});

describe("asksDir", () => {
  it("reads the environment it is handed, never the process's", () => {
    onTestFinished(() => void vi.unstubAllEnvs());
    vi.stubEnv("RISA_ASKS_DIR", "/elsewhere/asks");
    const repo = join(testTempDir("card-facts-dir-"), "repo");
    runShort("git", ["init", "-q", repo]);
    expect(asksDir({ RISA_ASKS_DIR: "/named/asks" }, repo)).toBe("/named/asks");
    expect(asksDir({}, repo)).toBe(join(realpathSync(repo), ".loops", ".asks"));
  });
});

describe("failReason", () => {
  it.each([
    [
      "node:internal/x:1\n  throw e;\nTypeError: no rows\n  in the file\n    at f (x.ts:1)",
      "TypeError: no rows: in the file",
    ],
    ["node:internal/x:1\n\nfatal: not a repository\n", "fatal: not a repository"],
    ["", "failed"],
  ])("%j", (stderr, why) => expect(failReason(stderr)).toBe(why));
});

describe("runningTopics", () => {
  /** @param {string} topic @param {string} hot @param {string[]} [flags] */
  const row = (topic, hot, flags = []) => ({ topic, state: "running", hot: [hot], flags });
  const beta = row("beta", "loops/");
  const gamma = row("gamma", "ci/");

  it("runningTopics reads the landings in the repo: landed and finished out, a code tail in", () => {
    // The tests' config (fixture-project/risa.json) names `dev` the trunk.
    const repo = join(testTempDir("card-gate-landed-"), "repo");
    runShort("git", ["init", "-q", "-b", "dev", repo]);
    const git = (/** @type {string[]} */ ...a) => {
      const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    };
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["commit.gpgsign", "false"],
      ["core.hooksPath", "/dev/null"],
    ])
      git("config", k, v);
    const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(dirname(join(repo, f)), { recursive: true });
        writeFileSync(join(repo, f), text);
      }
      git("add", "-A");
      git("commit", "-qm", msg);
    };
    const plan =
      "# Plan: T\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n| 1 | 1 | merged | abc |\n";
    commit({ "README.md": "r\n" }, "chore: init");
    for (const topic of ["beta", "gamma"]) {
      git("checkout", "-qb", `prd/${topic}`, "dev");
      commit({ [`${topic}.ts`]: "1", [`plans/${topic}-plan.md`]: plan }, `feat(${topic}): work`);
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
    }
    git("checkout", "-q", "prd/gamma");
    commit({ "gamma.ts": "2" }, "fix(gamma): more");
    git("checkout", "-q", "dev");
    const rows = () => [beta, gamma];
    expect(runningTopics(repo, "own", { rows })).toEqual({ ok: true, running: [gamma] });
  });

  it("an unreadable repo leaves the list as prdRows gave it (the gate fails closed)", () => {
    const nowhere = join(testTempDir("card-gate-nowhere-"), "nowhere");
    expect(runningTopics(nowhere, "own", { rows: () => [beta, gamma] })).toEqual({
      ok: true,
      running: [beta, gamma],
    });
  });
});
