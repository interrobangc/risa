// Churn per topic: how much of a topic's work went into fighting tests, from
// the logs Risa already keeps on this machine. Pure: churnByTopic over the run
// log's text (.run-log.jsonl) and the check log's text (.check-times.log) and
// a range of UTC days (since/until inclusive, as costPerItem reads them).
//
// Per topic:
//   checks:   runs, failures by kind (test, budget, silence, time, failureKind's),
//             flaky (a run that passed with flaky files; a topic's browser flake too)
//   landings: runs (land-end events), refused (not landed, exit not 0: several
//             exit-0 ends land nothing and refuse nothing), flakeReruns (land-end's
//             reruns; absent is 0)
//   ci:       runs (ci-verdict events), red (verdict not green), reruns (reran true)
//
// A check run's topic is its branch's (slice/<topic>/<n>, prd/<topic>); a run on
// no topic branch is dropped, never counted under its worktree's name. An
// event's topic is its topic field; an event with none is dropped.
import { failureKind, parseLog } from "./check-times.mjs";
import { parseRunLog } from "./metrics.mjs";
import { topicOfBranch } from "./run-log.mjs";

/** @typedef {{ checks: { runs: number, test: number, budget: number, silence: number, time: number, flaky: number },
 *   landings: { runs: number, refused: number, flakeReruns: number },
 *   ci: { runs: number, red: number, reruns: number } }} Churn */

/** @returns {Churn} */
const blank = () => ({
  checks: { runs: 0, test: 0, budget: 0, silence: 0, time: 0, flaky: 0 },
  landings: { runs: 0, refused: 0, flakeReruns: 0 },
  ci: { runs: 0, red: 0, reruns: 0 },
});

/** A time's UTC day, or null when it can't be read. @param {string} t */
const dayOf = (t) => {
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
};

/**
 * @param {{ runLog?: string, checkLog?: string, since?: string, until?: string }} opts
 *   the two logs' text (missing reads as empty) and the UTC days (YYYY-MM-DD, inclusive)
 * @returns {Record<string, Churn>}
 */
export function churnByTopic({ runLog = "", checkLog = "", since, until } = {}) {
  /** @type {Record<string, Churn>} */
  const out = {};
  const inRange = (/** @type {string} */ t) => {
    const day = dayOf(t);
    return day !== null && !(since && day < since) && !(until && day > until);
  };
  const row = (/** @type {string} */ topic) => (out[topic] ??= blank());

  for (const run of parseLog(checkLog ?? "").runs) {
    const topic = topicOfBranch(run.branch);
    if (!topic || !inRange(run.start)) continue;
    const c = row(topic).checks;
    c.runs++;
    const kind = failureKind(run);
    if (kind) c[kind]++;
    else if (run.flakyFiles.length) c.flaky++;
  }

  for (const e of /** @type {Record<string, any>[]} */ (parseRunLog(runLog ?? "").events)) {
    const topic = typeof e.topic === "string" ? e.topic : "";
    if (!topic || !inRange(e.time)) continue;
    if (e.kind === "land-end") {
      const l = row(topic).landings;
      l.runs++;
      if (e.landed !== true && Number(e.exit) !== 0) l.refused++;
      const reruns = Number(e.reruns);
      if (Number.isFinite(reruns) && reruns > 0) l.flakeReruns += reruns;
    } else if (e.kind === "ci-verdict") {
      const c = row(topic).ci;
      c.runs++;
      if (e.verdict !== "green") c.red++;
      if (e.reran === true) c.reruns++;
    } else if (e.kind === "browser" && String(e.result).toLowerCase() === "flaky") {
      row(topic).checks.flaky++;
    }
  }
  return out;
}
