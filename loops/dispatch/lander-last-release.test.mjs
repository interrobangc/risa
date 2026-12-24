// A wave in flight when the release changes (RISA-5139): what v0.48.1's lander left in its store is
// read and stepped by this one. The wave record, the hand-back request, the marker and the named-jobs
// file below are that release's own (its newWave and applyResult, its askBack, writeMarker and nameJobs),
// written out as it writes them; nothing here is made by this release's code. A tick in which nothing
// happened leaves each as it was; once the review's job ends, the wave goes on to its landing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { putHubRecord } from "../store/hub-kinds.ts";
import { listMarkers, namedJobs, readBack, readWave } from "./lander-store.ts";
import { defaultDeps, tickAll } from "./lander.ts";

const NOW = Date.parse("2026-12-24T15:20:00.000Z");

/** The wave as v0.48.1 stored it: slice 7 merged and done, slice 8 dropped by a wake, the PR open, Codex's review running. */
const WAVE = String.raw`{"v":1,"project":"bakery","topic":"crust","wave":3,"startedAt":"2026-12-24T15:00:00.000Z","machine":"oven-a","subject":"fix(crust): wave 3 (BAKE-7, BAKE-8)","state":"landing","slices":[{"n":7,"id":"BAKE-7","title":"loaf 7","state":"done","head":"a7a7a7a","mergeSha":"7e7e7e7","restartAt":null,"deadRestartAt":null,"limited":false,"limitedRestarted":false,"passed":{"check":"a7a7a7a"},"reviewAgent":null,"reviewEnds":0,"reviewSince":null,"reason":null},{"n":8,"id":"BAKE-8","title":"loaf 8","state":"dropped","head":null,"mergeSha":null,"restartAt":null,"deadRestartAt":null,"limited":false,"limitedRestarted":false,"passed":{},"reviewAgent":null,"reviewEnds":0,"reviewSince":null,"reason":null}],"exceptions":[{"id":"e1","case":"red-check","slice":8,"evidence":{"exit":1,"head":"b8b8b8b"},"key":null,"head":null,"at":"2026-12-24T15:05:00.000Z","state":"closed","wakes":["crust-20261224-150500-w1"],"tries":1,"ask":null,"by":"drop","closedAt":"2026-12-24T15:09:00.000Z"}],"nextException":2,"landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"codex":{"id":"crust-20261224-151200-cx","lost":0}},"wakes":1,"backAsked":null,"stopped":[],"lines":[{"at":"2026-12-24T15:01:00.000Z","slice":7,"step":"check","result":"job crust-20261224-150100-c7","job":"crust-20261224-150100-c7"},{"at":"2026-12-24T15:02:00.000Z","slice":7,"step":"check","result":"passed","job":null},{"at":"2026-12-24T15:03:00.000Z","slice":7,"step":"merge","result":"begun","job":null,"merge":"m3-x"},{"at":"2026-12-24T15:03:00.000Z","slice":7,"step":"merge","result":"merged 7e7e7e7","job":null,"merge":"m3-x"},{"at":"2026-12-24T15:04:00.000Z","slice":7,"step":"done","result":"done","job":null},{"at":"2026-12-24T15:05:00.000Z","slice":8,"step":"raise","result":"red-check e1","job":null},{"at":"2026-12-24T15:05:00.000Z","slice":8,"step":"wake","result":"wake crust-20261224-150500-w1 for e1","job":null},{"at":"2026-12-24T15:09:00.000Z","slice":8,"step":"resolve","result":"e1 resolved: drop (not this wave)","job":null},{"at":"2026-12-24T15:10:00.000Z","slice":null,"step":"pr","result":"job crust-20261224-151000-pr","job":"crust-20261224-151000-pr"},{"at":"2026-12-24T15:11:00.000Z","slice":null,"step":"pr","result":"done","job":null},{"at":"2026-12-24T15:12:00.000Z","slice":null,"step":"codex","result":"job crust-20261224-151200-cx","job":"crust-20261224-151200-cx"}],"lastStepAt":"2026-12-24T15:12:00.000Z"}`;
/** A hand-back request of the wave before it, never taken: it names another wave. */
const BACK = String.raw`{"wave":2,"startedAt":"2026-12-23T09:00:00.000Z","why":"the user asked","by":"user","at":"2026-12-23T09:30:00.000Z"}`;
/** The marker (writeMarker) and the jobs the wave names (nameJobs), byte for byte. */
const MARKER = '{"topic":"crust","wave":3,"startedAt":"2026-12-24T15:00:00.000Z"}\n';
const JOBS = "crust-20261224-151200-cx\ncrust-20261224-150500-w1\n";
const CODEX = "crust-20261224-151200-cx";

/** @type {string} */ let root;
/** @type {Record<string, any>} */ let hub;
let dropHub = async () => {};
/** @type {Record<string, { id: string, state: string, exit?: number }>} */
const jobs = { [CODEX]: { id: CODEX, state: "running" } };
/** @type {string[]} */
const said = [];
/** @type {string[][]} */
const started = [];

beforeAll(async () => {
  root = tempDir("lander-last-release-");
  const made = await freshHub(join(root, "hub"));
  dropHub = made.drop;
  const env = {
    ...process.env,
    RISA_HUB_URL: made.url,
    RISA_MACHINE_CONFIG: "",
    RISA_MACHINE_NAME: "oven-a",
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
  };
  hub = { env, dir: join(root, "hub-cache"), log: () => {} };
  for (const [key, text] of [
    ["bakery/crust", WAVE],
    ["bakery/crust/back", BACK],
  ])
    putHubRecord({ kind: "lander", key, record: JSON.parse(text), at: "2026-12-24T15:12:00.000Z", ...hub });
  mkdirSync(env.RISA_LANDER_DIR);
  writeFileSync(join(env.RISA_LANDER_DIR, "crust.json"), MARKER);
  writeFileSync(join(env.RISA_LANDER_DIR, "crust.jobs"), JOBS);
}, scaledWait(120_000));
afterAll(async () => {
  await dropHub();
  removeTemp(root);
});

/** The lander's real effects over a fake `risa` (the row, the job list, a job's start) and a git that finds nothing. */
const deps = () =>
  defaultDeps({
    env: hub.env,
    mainDir: join(root, "bakery"),
    project: "bakery",
    machine: "oven-a",
    config: JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
    now: () => NOW,
    log: (line) => void said.push(line),
    hub,
    run: (args) => {
      const out = (/** @type {string} */ stdout) => ({ status: 0, stdout, stderr: "" });
      if (args[0] === "backlog" && args[1] === "prd")
        return out(JSON.stringify({ topic: "crust", flags: ["standing", "lander"] }));
      if (args[0] === "job" && args[1] === "list")
        return out(JSON.stringify(args.flatMap((a) => (jobs[a] ? [jobs[a]] : []))));
      if (args[0] === "job" && args[1] === "start") {
        started.push(args.slice(args.indexOf("--") + 1));
        return out(`started crust-20261224-152000-j${started.length}\n`);
      }
      return out("");
    },
    git: () => ({ status: 1, stdout: "", stderr: "" }),
    watch: () => ({}),
    dispatcher: () => ({ running: true, why: "the dispatcher runs (pid 1)" }),
    asks: () => ({}),
    sideLive: () => false,
  });
const files = () =>
  ["crust.json", "crust.jobs"].map((f) => readFileSync(join(hub.env.RISA_LANDER_DIR, f), "utf8"));

describe("a wave v0.48.1 left in flight", () => {
  it(
    "is read as it stands: the wave, the request, the marker and the jobs it names",
    () => {
      expect(readWave("bakery", "crust", hub)).toEqual(JSON.parse(WAVE));
      expect(readBack("bakery", "crust", hub)).toEqual(JSON.parse(BACK));
      expect(listMarkers({ env: hub.env })).toEqual([JSON.parse(MARKER)]);
      expect(namedJobs({ env: hub.env })).toEqual(JOBS.trim().split("\n"));
    },
    scaledWait(60_000),
  );

  it(
    "is stepped with nothing to do while the review runs, and every record is as it was",
    async () => {
      expect(await tickAll(deps())).toBe(0);
      expect(said).toEqual([]);
      expect(started).toEqual([]);
      expect(readWave("bakery", "crust", hub)).toEqual(JSON.parse(WAVE));
      expect(readBack("bakery", "crust", hub)).toEqual(JSON.parse(BACK));
      expect(files()).toEqual([MARKER, JOBS]);
    },
    scaledWait(60_000),
  );

  it(
    "goes on once the review's job ends clean: the landing's job starts, on the same record",
    async () => {
      jobs[CODEX] = { id: CODEX, state: "done", exit: 0 };
      expect(await tickAll(deps())).toBe(0);
      const wave = readWave("bakery", "crust", hub);
      const before = JSON.parse(WAVE);
      expect(wave.landing).toEqual({ ...before.landing, codex: "clean" });
      expect(wave.jobs).toEqual({ land: { id: "crust-20261224-152000-j1", lost: 0 } });
      expect(wave.lines.slice(0, before.lines.length)).toEqual(before.lines);
      expect(started.map((cmd) => cmd.slice(-4))).toEqual([["land", "crust", "-m", before.subject]]);
      expect(files()[0]).toBe(MARKER);
    },
    scaledWait(60_000),
  );
});
