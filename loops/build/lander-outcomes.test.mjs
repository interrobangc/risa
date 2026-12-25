// The lander on landing's values against v0.48.1's lander on exits (RISA-5139): each outcome of the plan's
// table (a job's fact and the run log's lines, as land.sh and review.sh write them) goes through the
// seam's facts, `nextSteps` and `applyResult`, and the steps and the wave after them are what v0.48.1
// gave for the same wave, fact and log. Those are V048 below, one line a case, made by running that
// release's own modules on these cases. Two fields are new on a step and read only by `applyResult`:
// `busy` on a landing run again, `ended.off` on a review that is off. Nothing stored differs.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { readFileSync } from "node:fs";
import { git } from "./lander-hub-fixture.ts";
import { facts } from "./lander-land.ts";
import { applyResult, newWave, nextSteps } from "./lander-plan.ts";

const T0 = Date.parse("2026-12-24T15:00:00.000Z");
const MIN = 60_000;
const HEAD = "b7066b23dd6d0beb57921980ce7bb6ec80e4270d";
const OLD_HEAD = "e16313575e785c4315fca36614a88655240cbdbb";
const end = (exit, landed, rest = "") =>
  `{"time":"2026-12-24T15:02:00.000Z","kind":"land-end","topic":"crust","branch":"prd/crust","path":"pr","exit":${exit},"landed":${landed},"seconds":40,"reruns":0,"step":"${landed ? "report" : "gate"}"${rest}}`;
const refused = (exit, cause, why = "the gate said no") =>
  end(exit, false, `,"cause":"${cause}","why":"${why}"`);
const codex = (time, head, findings) =>
  `{"time":"${time}","kind":"codex","topic":"crust","pr":41,"head":"${head}","branch":"prd/crust","answer":"review","state":"findings","findings":${findings},"carried":""}`;
const ended = (exit) => ({ state: "ended", exit });
const AGAIN = ["stale-head", "drift", "tip-moved", "gh"];
const WAKE = [
  "ci",
  "brake",
  "time-gate",
  "fence",
  "usage",
  "codex",
  "code-review",
  "docs-budget",
  "precondition",
  "resume",
  "skeptic",
  "card",
  "tier",
  "queue",
  "other",
];

const CASES = [
  { name: "landed", job: "land", fact: ended(0), lines: [end(0, true)] },
  { name: "landed, nothing merged (landed: false)", job: "land", fact: ended(0), lines: [end(0, false)] },
  { name: "landed, no land-end", job: "land", fact: ended(0), lines: [] },
  { name: "busy once", job: "land", fact: ended(75), lines: [refused(75, "queue", "the hub is down")] },
  {
    name: "busy a third time",
    job: "land",
    fact: ended(75),
    lines: [refused(75, "queue")],
    landing: { busyRuns: 2 },
  },
  {
    name: "busy a fourth time",
    job: "land",
    fact: ended(75),
    lines: [refused(75, "queue")],
    landing: { busyRuns: 3 },
  },
  { name: "busy with no land-end", job: "land", fact: ended(75), lines: [] },
  ...AGAIN.map((c) => ({ name: `refused once: ${c}`, job: "land", fact: ended(1), lines: [refused(1, c)] })),
  ...AGAIN.map((c) => ({
    name: `refused twice: ${c}`,
    job: "land",
    fact: ended(1),
    lines: [refused(1, c)],
    landing: { refusals: 1 },
  })),
  ...WAKE.map((c) => ({ name: `refused: ${c}`, job: "land", fact: ended(1), lines: [refused(1, c)] })),
  { name: "refused by a red gate's exit 4", job: "land", fact: ended(4), lines: [refused(4, "ci")] },
  { name: "refused by a red gate's exit 2", job: "land", fact: ended(2), lines: [refused(2, "ci")] },
  { name: "ended by a TERM (143)", job: "land", fact: ended(143), lines: [refused(143, "other")] },
  { name: "merged, then ended 3", job: "land", fact: ended(3), lines: [end(3, true)] },
  { name: "merged, then ended 5", job: "land", fact: ended(5), lines: [end(5, true)] },
  { name: "refused, no land-end", job: "land", fact: ended(2), lines: [] },
  { name: "a land job lost once", job: "land", fact: { state: "lost" }, lines: [] },
  { name: "a land job lost twice", job: "land", fact: { state: "lost" }, lines: [], lost: 1 },
  { name: "a land job live", job: "land", fact: { state: "live" }, lines: [] },
  { name: "Codex clean", job: "codex", fact: ended(0), lines: [] },
  {
    name: "Codex findings, its event since the start",
    job: "codex",
    fact: ended(1),
    lines: [codex("2026-12-24T15:02:00.000Z", HEAD, 2)],
  },
  {
    name: "Codex findings, an earlier event on the same PR and head",
    job: "codex",
    fact: ended(1),
    lines: [codex("2026-12-24T14:00:00.000Z", HEAD, 3)],
  },
  {
    name: "Codex findings, an earlier event on another head",
    job: "codex",
    fact: ended(1),
    lines: [codex("2026-12-24T14:00:00.000Z", OLD_HEAD, 5)],
  },
  { name: "Codex findings, no event", job: "codex", fact: ended(1), lines: [] },
  { name: "Codex off", job: "codex", fact: ended(4), lines: [] },
  { name: "Codex waiting once (2)", job: "codex", fact: ended(2), lines: [] },
  { name: "Codex waiting once (75)", job: "codex", fact: ended(75), lines: [] },
  { name: "Codex waiting a fourth time", job: "codex", fact: ended(2), lines: [], landing: { codexRuns: 2 } },
  { name: "Codex failed (3)", job: "codex", fact: ended(3), lines: [] },
  { name: "Codex failed (5)", job: "codex", fact: ended(5), lines: [] },
  { name: "a Codex job lost once", job: "codex", fact: { state: "lost" }, lines: [] },
  { name: "a Codex job lost twice", job: "codex", fact: { state: "lost" }, lines: [], lost: 1 },
  { name: "a Codex job live", job: "codex", fact: { state: "live" }, lines: [] },
];

/** What v0.48.1 gives for each case: its steps, and the wave after each (state, landing, jobs, exceptions, the line's result). */
const V048 = new Map(
  String.raw`
{"name":"landed","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","record":true,"ended":{"exit":0}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":true,"pushCheck":false},"jobs":{},"exceptions":[],"said":"landed"}]}
{"name":"landed, nothing merged (landed: false)","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","record":true,"ended":{"exit":0}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":true,"pushCheck":false},"jobs":{},"exceptions":[],"said":"landed"}]}
{"name":"landed, no land-end","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","record":true,"ended":{"exit":0}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":true,"pushCheck":false},"jobs":{},"exceptions":[],"said":"landed"}]}
{"name":"busy once","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","again":true,"refusal":{"cause":"queue","exit":75,"why":"the hub is down"}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":1,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":0}},"exceptions":[],"said":"refused (queue): again, job j2"}]}
{"name":"busy a third time","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","again":true,"refusal":{"cause":"queue","exit":75,"why":"the gate said no"}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":3,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":0}},"exceptions":[],"said":"refused (queue): again, job j2"}]}
{"name":"busy a fourth time","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"queue","exit":75,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":3,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"queue","exit":75,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"busy with no land-end","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","again":true,"refusal":{"cause":null,"exit":75,"why":"exit 75 with no land-end event in the run log"}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":1,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":0}},"exceptions":[],"said":"refused (exit 75): again, job j2"}]}
{"name":"refused once: stale-head","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","again":true,"refusal":{"cause":"stale-head","exit":1,"why":"the gate said no"}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":0}},"exceptions":[],"said":"refused (stale-head): again, job j2"}]}
{"name":"refused once: drift","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","again":true,"refusal":{"cause":"drift","exit":1,"why":"the gate said no"}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":0}},"exceptions":[],"said":"refused (drift): again, job j2"}]}
{"name":"refused once: tip-moved","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","again":true,"refusal":{"cause":"tip-moved","exit":1,"why":"the gate said no"}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":0}},"exceptions":[],"said":"refused (tip-moved): again, job j2"}]}
{"name":"refused once: gh","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","again":true,"refusal":{"cause":"gh","exit":1,"why":"the gate said no"}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":0}},"exceptions":[],"said":"refused (gh): again, job j2"}]}
{"name":"refused twice: stale-head","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"stale-head","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"stale-head","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused twice: drift","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"drift","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"drift","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused twice: tip-moved","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"tip-moved","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"tip-moved","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused twice: gh","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"gh","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":1,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"gh","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: ci","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"ci","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"ci","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: brake","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"brake","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"brake","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: time-gate","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"time-gate","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"time-gate","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: fence","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"fence","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"fence","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: usage","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"usage","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"usage","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: codex","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"codex","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"codex","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: code-review","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"code-review","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"code-review","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: docs-budget","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"docs-budget","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"docs-budget","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: precondition","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"precondition","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"precondition","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: resume","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"resume","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"resume","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: skeptic","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"skeptic","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"skeptic","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: card","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"card","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"card","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: tier","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"tier","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"tier","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: queue","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"queue","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"queue","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused: other","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"other","exit":1,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"other","exit":1,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused by a red gate's exit 4","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"ci","exit":4,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"ci","exit":4,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused by a red gate's exit 2","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"ci","exit":2,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"ci","exit":2,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"ended by a TERM (143)","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":"other","exit":143,"why":"the gate said no"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":"other","exit":143,"why":"the gate said no"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"merged, then ended 3","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":null,"exit":3,"why":null},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":null,"exit":3,"why":null},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"merged, then ended 5","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":null,"exit":5,"why":null},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":null,"exit":5,"why":null},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"refused, no land-end","steps":[{"kind":"raise","case":"land-refused","slice":null,"evidence":{"cause":null,"exit":2,"why":"exit 2 with no land-end event in the run log"},"jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"land-refused","slice":null,"evidence":{"cause":null,"exit":2,"why":"exit 2 with no land-end event in the run log"},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"land-refused e1"}]}
{"name":"a land job lost once","steps":[{"kind":"land","slice":null,"subject":"fix(crust): wave 1 (BAKE-1)","noReview":false,"key":"land","lost":true}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"land":{"id":"j2","lost":1}},"exceptions":[],"said":"job j2"}]}
{"name":"a land job lost twice","steps":[{"kind":"raise","case":"unrecognised","slice":null,"evidence":"the land job was lost twice","jobKey":"land"}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":0,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"unrecognised","slice":null,"evidence":"the land job was lost twice","key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"unrecognised e1"}]}
{"name":"a land job live","steps":[],"after":[]}
{"name":"Codex clean","steps":[{"kind":"codex","slice":null,"key":"codex","record":true,"ended":{"exit":0}}],"after":[{"state":"landing","landing":{"pr":true,"codex":"clean","codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[],"said":"clean"}]}
{"name":"Codex findings, its event since the start","steps":[{"kind":"raise","case":"review-finding","slice":null,"evidence":{"why":"2 findings on b7066b23dd6d0beb57921980ce7bb6ec80e4270d (PR 41)"},"jobKey":"codex","head":"b7066b23dd6d0beb57921980ce7bb6ec80e4270d"}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"review-finding","slice":null,"evidence":{"why":"2 findings on b7066b23dd6d0beb57921980ce7bb6ec80e4270d (PR 41)"},"key":null,"head":"b7066b23dd6d0beb57921980ce7bb6ec80e4270d","at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"review-finding e1"}]}
{"name":"Codex findings, an earlier event on the same PR and head","steps":[{"kind":"raise","case":"review-finding","slice":null,"evidence":{"why":"3 findings on b7066b23dd6d0beb57921980ce7bb6ec80e4270d (PR 41)"},"jobKey":"codex","head":"b7066b23dd6d0beb57921980ce7bb6ec80e4270d"}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"review-finding","slice":null,"evidence":{"why":"3 findings on b7066b23dd6d0beb57921980ce7bb6ec80e4270d (PR 41)"},"key":null,"head":"b7066b23dd6d0beb57921980ce7bb6ec80e4270d","at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"review-finding e1"}]}
{"name":"Codex findings, an earlier event on another head","steps":[{"kind":"raise","case":"review-finding","slice":null,"evidence":{"why":null},"jobKey":"codex","head":null}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"review-finding","slice":null,"evidence":{"why":null},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"review-finding e1"}]}
{"name":"Codex findings, no event","steps":[{"kind":"raise","case":"review-finding","slice":null,"evidence":{"why":null},"jobKey":"codex","head":null}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"review-finding","slice":null,"evidence":{"why":null},"key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"review-finding e1"}]}
{"name":"Codex off","steps":[{"kind":"codex","slice":null,"key":"codex","record":true,"ended":{"exit":4}}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":true,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[],"said":"out of credits: the diff review, then --no-review"}]}
{"name":"Codex waiting once (2)","steps":[{"kind":"codex","slice":null,"key":"codex","again":true}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":2,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"codex":{"id":"j2","lost":0}},"exceptions":[],"said":"job j2"}]}
{"name":"Codex waiting once (75)","steps":[{"kind":"codex","slice":null,"key":"codex","again":true}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":2,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"codex":{"id":"j2","lost":0}},"exceptions":[],"said":"job j2"}]}
{"name":"Codex waiting a fourth time","steps":[{"kind":"raise","case":"unrecognised","slice":null,"evidence":"Codex gave no verdict after 3 waits","jobKey":"codex"}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":3,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"unrecognised","slice":null,"evidence":"Codex gave no verdict after 3 waits","key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"unrecognised e1"}]}
{"name":"Codex failed (3)","steps":[{"kind":"raise","case":"unrecognised","slice":null,"evidence":"risa review ended with exit 3","jobKey":"codex"}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"unrecognised","slice":null,"evidence":"risa review ended with exit 3","key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"unrecognised e1"}]}
{"name":"Codex failed (5)","steps":[{"kind":"raise","case":"unrecognised","slice":null,"evidence":"risa review ended with exit 5","jobKey":"codex"}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"unrecognised","slice":null,"evidence":"risa review ended with exit 5","key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"unrecognised e1"}]}
{"name":"a Codex job lost once","steps":[{"kind":"codex","slice":null,"key":"codex","lost":true}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":2,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{"codex":{"id":"j2","lost":1}},"exceptions":[],"said":"job j2"}]}
{"name":"a Codex job lost twice","steps":[{"kind":"raise","case":"unrecognised","slice":null,"evidence":"the codex job was lost twice","jobKey":"codex"}],"after":[{"state":"landing","landing":{"pr":true,"codex":null,"codexRuns":1,"noReview":false,"codexRecheck":null,"refusals":0,"busyRuns":0,"landed":null,"pushCheck":false},"jobs":{},"exceptions":[{"id":"e1","case":"unrecognised","slice":null,"evidence":"the codex job was lost twice","key":null,"head":null,"at":"2026-12-24T15:03:00.000Z","state":"open","wakes":[],"tries":0,"ask":null,"by":null}],"said":"unrecognised e1"}]}
{"name":"a Codex job live","steps":[],"after":[]}
`
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map((c) => [c.name, c]),
);

/** @type {string} */ let root;
/** @type {string} */ let log;

beforeAll(() => {
  root = tempDir("lander-outcomes-");
  log = join(root, "run-log.jsonl");
  // A repo with the trunk and the topic's branch, nothing landed: a landing's commit is read there.
  const repo = join(root, "bakery");
  git(root, ["init", "-q", "-b", "dev", repo]);
  git(repo, ["commit", "-q", "--allow-empty", "-m", "init"]);
  git(repo, ["branch", "prd/crust"]);
});
afterAll(() => removeTemp(root));

/** The wave at its landing with CASE's job started, and the facts once the job stands as the case says. */
async function standing(/** @type {Record<string, any>} */ c) {
  writeFileSync(log, c.lines.map((/** @type {string} */ l) => `${l}\n`).join(""));
  const repo = join(root, "bakery");
  const deps = {
    env: { RISA_RUN_LOG: log },
    mainDir: repo,
    config: JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
    topicDir: () => repo,
    // The topic branch's head, for a review's earlier event; every other git call fails.
    git: (/** @type {string[]} */ args) =>
      args[0] === "rev-parse"
        ? { status: 0, stdout: `${HEAD}\n`, stderr: "" }
        : { status: 1, stdout: "", stderr: "" },
    log: () => {},
  };
  let w = newWave({
    project: "bakery",
    topic: "crust",
    wave: 1,
    slices: [{ n: 1, id: "BAKE-1", title: "loaf 1" }],
    machine: "oven-a",
    now: T0,
  });
  Object.assign(w.slices[0], { state: "done", head: "a1", mergeSha: "m1" });
  Object.assign(w.landing, { pr: true, codex: c.job === "land" ? "clean" : null }, c.landing ?? {});
  w.state = "landing";
  w.lines.push({
    at: new Date(T0).toISOString(),
    slice: null,
    job: null,
    step: "pr",
    key: "pr",
    part: "pr",
    result: "opened PR #41 https://git.example.test/bakery/pull/41",
  });
  const start =
    c.job === "land"
      ? { kind: "land", slice: null, subject: w.subject, noReview: false, key: "land" }
      : { kind: "codex", slice: null, key: "codex" };
  w = applyResult(w, start, { job: "j1" }, T0 + MIN);
  if (c.lost) w.jobs[c.job].lost = c.lost;
  const f0 = {
    now: T0 + 3 * MIN,
    row: { lander: true },
    jobs: { j1: c.fact },
    agents: {},
    asks: {},
    slices: {},
  };
  return { w, f: { ...f0, ...(await facts(w, f0, deps)) } };
}

/** STEP as v0.48.1 shaped it: without the two fields `applyResult` now reads. */
function asBefore(/** @type {Record<string, any>} */ step) {
  const { busy: _, ...rest } = step;
  if (!rest.ended) return rest;
  const { off: __, ...ended } = rest.ended;
  return { ...rest, ended };
}

describe("each outcome, old against new", () => {
  it("covers every case v0.48.1 was run on", () => {
    expect(CASES.map((c) => c.name)).toEqual([...V048.keys()]);
  });

  it.each(CASES)("$name", async (c) => {
    const { w, f } = await standing(c);
    const steps = nextSteps(w, f);
    const before = V048.get(c.name);
    expect(steps.map(asBefore)).toEqual(before.steps);
    const after = steps.map((s) => {
      const a = applyResult(w, s, s.record || s.kind === "raise" ? {} : { job: "j2" }, T0 + 3 * MIN);
      return {
        state: a.state,
        landing: a.landing,
        jobs: a.jobs,
        exceptions: a.exceptions,
        said: a.lines.at(-1).result,
      };
    });
    expect(after).toEqual(before.after);
    // The two new fields say what the value said, and stand nowhere else.
    const state = f.jobs.j1.outcome?.state ?? null;
    for (const s of steps) {
      expect("busy" in s).toBe(s.kind === "land" && s.again === true);
      if ("busy" in s) expect(s.busy).toBe(state === "busy");
      expect(s.ended?.off ?? false).toBe(s.kind === "codex" && state === "off");
    }
  });

  it("a job that is live or lost has no outcome: the gate reads the job, never a value", async () => {
    for (const c of CASES.filter((c) => c.fact.state !== "ended"))
      expect((await standing(c)).f.jobs.j1, c.name).toEqual(c.fact);
  });

  it("an ended landing or review with no outcome throws: no exit is read in its place", async () => {
    for (const name of ["landed", "Codex clean"]) {
      const { w, f } = await standing(CASES.find((c) => c.name === name));
      const { outcome: _, ...bare } = f.jobs.j1;
      expect(() => nextSteps(w, { ...f, jobs: { j1: bare } }), name).toThrow(/has no outcome/);
    }
  });
});
