// What the CI client is handed (./ci-ports.ts), the real things on a temp main checkout: a notice
// posted, listed and withdrawn, an event with its topic, and the client's warning when none is written.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brakeNotice } from "../../ci/brake-notice.mjs";
import { backlogIds } from "../config/config.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const ROOT = join(import.meta.dirname, "../..");
const FIELDS = { branch: "prd/garden", sha: "a".repeat(40), tier: "unit", verdict: "green", reran: false };

/**
 * CODE run in a Node of its own in a worktree of a new main checkout, `io` being the client's real Io
 * with the real ports; ENV over an environment naming no other board or log.
 */
function ran(/** @type {string} */ code, env = {}) {
  const top = testTempDir("ci-ports-");
  const main = join(top, "main");
  mkdirSync(main);
  const git = (/** @type {string[]} */ ...a) => {
    const r = runGroup("git", ["-C", main, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], {
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("worktree", "add", "-q", join(top, "wt"));
  const { RISA_NOTICES_DIR: _n, RISA_RUN_LOG: _l, RISA_SESSIONS_DIR: _s, ...clean } = process.env;
  const from = (/** @type {string} */ f) => JSON.stringify(join(ROOT, f));
  const r = runGroup(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { realIo } from ${from("ci/ci-io.mjs")}; import { ciPorts } from ${from("loops/landing/ci-ports.ts")};
       const io = realIo(ciPorts()); ${code}`,
    ],
    { cwd: join(top, "wt"), encoding: "utf8", env: { ...clean, ...env } },
  );
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return { main, out: r.stdout };
}
const noticesIn = (/** @type {string} */ dir) =>
  readdirSync(dir)
    .filter((f) => /^n\d+\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));

describe("the CI client's ports", () => {
  it("post a notice from the session ci for a day, on the main checkout's board", () => {
    const { main, out } = ran(
      `io.board().post("main brake"); console.log(JSON.stringify(io.board().list().map((n) => n.text)));`,
    );
    expect(JSON.parse(out)).toEqual(["main brake"]);
    const [notice, ...others] = noticesIn(join(main, ".loops/.notices"));
    expect(others).toEqual([]);
    expect(notice).toMatchObject({ session: "ci", topic: null, text: "main brake" });
    expect(Date.parse(notice.expiresAt) - Date.parse(notice.postedAt)).toBe(24 * 3600_000);
  });

  it("use the board RISA_NOTICES_DIR names, and withdraw from it", () => {
    const dir = join(testTempDir("ci-ports-board-"), "board");
    const { main } = ran(`const b = io.board(); b.post("one"); b.post("two"); b.withdraw(b.list()[0].id);`, {
      RISA_NOTICES_DIR: dir,
    });
    expect(noticesIn(dir).map((n) => n.text)).toEqual(["two"]);
    expect(existsSync(join(main, ".loops/.notices"))).toBe(false);
  });

  it("write a verdict's event to the main checkout's run log, its topic from the branch", () => {
    const record = (/** @type {object} */ fields) => `io.record("ci-verdict", ${JSON.stringify(fields)});`;
    const { main, out } = ran(record(FIELDS) + record({ ...FIELDS, branch: "main" }));
    expect(out).toBe("");
    const events = readFileSync(join(main, ".loops/.run-log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(events).toEqual([
      { time: expect.any(String), kind: "ci-verdict", topic: "garden", ...FIELDS },
      { time: expect.any(String), kind: "ci-verdict", topic: "", ...FIELDS, branch: "main" },
    ]);
  });

  it("warn once when the event can't be written, and go on", () => {
    // A file where the log's folder should be.
    const file = join(testTempDir("ci-ports-log-"), "file");
    writeFileSync(file, "");
    const { out } = ran(`io.record("ci-verdict", ${JSON.stringify(FIELDS)}); console.log("went on");`, {
      RISA_RUN_LOG: join(file, "run-log.jsonl"),
    });
    expect(out).toBe("warning: could not record the ci-verdict event in the run log\nwent on\n");
  });
});

describe("what each front puts together", () => {
  it("gives ci and the CI check the board, the writer and the backlog's three calls", () => {
    const from = (/** @type {string} */ f) => JSON.stringify(join(ROOT, f));
    const { out } = ran(
      `const { ciIo } = await import(${from("ci/ci.mjs")});
       const { checkIo } = await import(${from("loops/landing/ci-check.ts")});
       const names = ["board", "record", "fileFindings", "flakeTopic", "backlogItems"];
       console.log(JSON.stringify([ciIo(), checkIo()].map((io) => names.filter((n) => typeof io[n] !== "function"))));`,
    );
    expect(JSON.parse(out)).toEqual([[], []]);
  });

  it("gives risa status a sweep that reads the board, then the backlog only for a live brake", () => {
    const failure = { key: "k1", brake: true, file: "a.test.mjs", name: "one" };
    const text = JSON.stringify(brakeNotice(backlogIds().id(1), failure));
    const { out } = ran(
      `const { trunkSweep } = await import(${JSON.stringify(join(ROOT, "loops/landing/ci-ports.ts"))});
       const sweep = await trunkSweep(io);
       console.log(sweep({ kind: "green" }));
       io.board().post(${text});
       console.log(sweep({ kind: "green" }));`,
      // No backlog answers here, so the sweep is left to retry.
      { RISA_HUB_URL: "postgres://127.0.0.1:1/none" },
    );
    expect(out.trim().split("\n")).toEqual([
      "true",
      expect.stringContaining("could not read the backlog"),
      "false",
    ]);
  });
});
