// A CI run's verdict in the run log (`ci-verdict`): requestRun records each verdict
// it acts on through the Io's recorder, under the source branch (the log's writer adds
// the topic: loops/landing/ci-ports.test.mjs), and nothing for a forced-flake proof run, a run left without a verdict, or an Io
// with no recorder. A fake git and gh, as ci.test.mjs's.
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { realIo } from "./ci-io.mjs";
import { findVerdict } from "./ci-runs.mjs";
import { EXIT, requestRun } from "./ci.mjs";
import { tierData } from "./tier-data.mjs";
import { sampleFoldersConfig } from "../loops/test-support/config-fixture.mjs";
import { removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";

const CONFIG_DIR = tempDir("ci-verdict-record-");
process.env.RISA_CONFIG = sampleFoldersConfig(CONFIG_DIR);
afterAll(() => removeTemp(CONFIG_DIR));

const SHA = "a".repeat(40);
const verdictOf = (/** @type {string} */ kind) => ({
  version: 1,
  commit: SHA,
  runId: "7",
  tier: "unit",
  kind,
});

/**
 * A fake world for one run on BRANCH's ref: each attempt's verdict in turn (null: none
 * left), and the events recorded when RECORDS is on.
 */
function world(/** @type {string} */ branch, /** @type {any[]} */ verdicts, records = true) {
  const ref = tierData().ciRefName("unit", branch);
  /** @type {{ kind: string, fields: any }[]} */ const events = [];
  let pushed = false;
  let attempt = 1;
  let clock = 0;
  const run = {
    databaseId: 7,
    headSha: SHA,
    headBranch: ref,
    workflowName: "CI",
    status: "in_progress",
    createdAt: "2026-11-22T10:00:00Z",
  };
  const io = {
    git(/** @type {string[]} */ args) {
      if (args[0] === "ls-remote") return { ok: true, out: "" };
      if (args[0] === "push") {
        pushed = !args.at(-1)?.startsWith(":");
        return { ok: true, out: "" };
      }
      return { ok: false, out: "" };
    },
    gh(/** @type {string[]} */ args) {
      if (args[1] === "list") return { ok: true, out: JSON.stringify(pushed ? [run] : []) };
      if (args[1] === "view")
        return { ok: true, out: JSON.stringify({ status: "completed", conclusion: "success", attempt }) };
      if (args[1] === "rerun") {
        attempt++;
        return { ok: true, out: "" };
      }
      if (args[1] === "download") {
        const v = verdicts[Math.min(attempt, verdicts.length) - 1];
        if (!v) return { ok: false, out: "" };
        writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(v));
        return { ok: true, out: "" };
      }
      return { ok: true, out: "" };
    },
    sleep: async (/** @type {number} */ ms) => {
      clock += ms;
    },
    now: () => clock,
    log: () => {},
    pollMs: 1000,
    ...(records
      ? { record: (/** @type {string} */ kind, /** @type {any} */ fields) => events.push({ kind, fields }) }
      : {}),
  };
  return { io, events };
}

const request = (/** @type {any} */ w, /** @type {string} */ branch) =>
  requestRun({ tier: "unit", branch, sha: SHA, waitMin: 5 }, w.io);

describe("a CI verdict in the run log", () => {
  it("hands over a green run once: the branch, commit, tier, verdict and rerun, no topic", async () => {
    const w = world("slice/garden/2", [verdictOf("green")]);
    expect(await request(w, "slice/garden/2")).toBe(EXIT.green);
    expect(w.events).toEqual([
      {
        kind: "ci-verdict",
        fields: {
          branch: "slice/garden/2",
          sha: SHA,
          tier: "unit",
          verdict: "green",
          reran: false,
        },
      },
    ]);
  });

  it("records an infra run rerun once and then failing as one event, reran", async () => {
    const w = world("slice/garden/2", [verdictOf("infra"), verdictOf("file")]);
    expect(await request(w, "slice/garden/2")).toBe(EXIT.file);
    expect(w.events).toHaveLength(1);
    expect(w.events[0].fields).toMatchObject({ verdict: "file", reran: true });
  });

  it("records a narrowed run under its source branch", async () => {
    const branch = "slice/garden/2-narrowed-0123abcd";
    const w = world(branch, [verdictOf("green")]);
    await request(w, branch);
    expect(w.events.map((e) => e.fields)).toMatchObject([{ branch: "slice/garden/2" }]);
  });

  it("records nothing for a forced-flake proof run or a run with no verdict", async () => {
    const forced = "slice/garden/2-forced-0123abcd";
    const proof = world(forced, [verdictOf("flake")]);
    expect(await request(proof, forced)).toBe(EXIT.flake);
    const none = world("slice/garden/2", [null]);
    expect(await request(none, "slice/garden/2")).toBe(EXIT.unknown);
    expect([...proof.events, ...none.events]).toEqual([]);
  });

  it("works as before with an Io that has no recorder", async () => {
    const w = world("slice/garden/2", [verdictOf("green")], false);
    expect(await request(w, "slice/garden/2")).toBe(EXIT.green);
  });

  it("with no ports, the real Io has no board or recorder: a verdict is waited for and found, and nothing is written", async () => {
    const dir = tempDir("ci-no-ports-");
    const before = { ...process.env };
    process.env.RISA_NOTICES_DIR = join(dir, "notices");
    process.env.RISA_RUN_LOG = join(dir, "run-log.jsonl");
    try {
      const w = world("slice/garden/2", [verdictOf("green")], false);
      const { board, record, ...real } = realIo();
      expect([board, record]).toEqual([undefined, undefined]);
      // The status cache is the machine's: left out.
      const io = { ...real, cache: undefined, ...w.io };
      expect(await requestRun({ tier: "unit", branch: "slice/garden/2", sha: SHA, waitMin: 5 }, io)).toBe(
        EXIT.green,
      );
      expect(findVerdict({ sha: SHA }, w.io)).not.toBeNull();
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      process.env = before;
      removeTemp(dir);
    }
  });
});
