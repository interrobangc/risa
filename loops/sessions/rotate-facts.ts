// rotate.sh's reads for one rotation of a topic, in one node start (RISA-3710: each was its own
// start, ~0.1-0.25 s apiece, ~2 s a rotation). Its own module, apart from rotate.ts: nothing it
// imports loads the namer (session-names.mjs; context.mjs, which rotate.ts imports, does), so a
// namer that fails as it loads costs only the name (RISA-1131), and the start stays light.
//
//   - heldSlices(planText): the slices whose _Status_ row reads `held`: handed off and merged
//     later on purpose (RISA-1711); rotate.ts re-exports it.
//   - rotationFacts(...): the facts, as rotate.sh reads them.
//
// CLI:
//   node rotate-facts.ts <topic> <plan file> <name> <project> <dir|-> [<n>...]
//     tab-separated `key\tvalue` lines (rotationFacts'), then `shown`
import { spawnSync } from "node:child_process";
import { readFileSync, writeSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { sliceStates } from "../landing/landed.mjs";
import { runThrough } from "./open-session.ts";
import { defaultDir, isHeadless, liveState, readRecord, recordLive } from "./sessions.mjs";

/** The slices whose _Status_ row reads `held` (RISA-1711). */
export const heldSlices = (planText: string) =>
  (sliceStates(planText) ?? []).filter((r) => /^held\b/i.test(r.state)).map((r) => r.slice);

/**
 * What rotate.sh reads for one rotation of TOPIC, gathered in one node start (RISA-3710: each
 * was its own start, ~0.1-0.25 s apiece). Tab-separated `key\tvalue` lines, each read best effort:
 *   - `outstanding` (only given DIR, not "-": a mid-wave rotation skips it): ci/outstanding.mjs's
 *     exit code for TOPIC's runs from DIR (0 none, 10 some, 5 GitHub can't be read), and
 *     `outstanding-runs`: those runs, ", "-joined;
 *   - `held`: the plan's held slices (heldSlices); `headless`: of the slice numbers given, those
 *     whose slice-<topic>-<n> record is live and headless (slice-session.ts live's rule);
 *   - `pid`: NAME's live pid (sessions.mjs live), empty when none; `auto`: its record's auto;
 *   - `run-through`: 1 when the plan's _Status_ records the run-through mode;
 * shownFact gives the last line, `shown`.
 */
export async function rotationFacts({
  topic,
  plan,
  name,
  dir,
  slices,
}: {
  topic: string;
  plan: string;
  name: string;
  dir: string | null;
  slices: string[];
}) {
  const lines: [string, string][] = [];
  const guard = <T>(f: () => T, fallback: T) => {
    try {
      return f();
    } catch {
      // fallback: a fact that can't be read reads as rotate.sh's old call's failure did
      return fallback;
    }
  };
  if (dir) {
    let code = 5;
    let runs = "";
    try {
      const { describeRun, isTopicRun, outstandingRuns } = await import("../../ci/outstanding.mjs");
      const { gh } = await import("../config/host.mjs");
      const all = outstandingRuns({
        git: (a: string[]) => {
          const r = spawnSync("git", a, {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 15_000,
            cwd: dir,
          });
          return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
        },
        gh: (a: string[]) => gh(a, { cwd: dir, timeout: 15_000 }),
      });
      if (all) {
        const ours = all.filter((r) => isTopicRun(r.name, topic));
        code = ours.length ? 10 : 0;
        runs = ours.map((r) => describeRun(r).replace(/\n/g, ", ")).join(", ");
      }
    } catch {
      // fallback: unreadable reads as GitHub unreadable: rotate.sh refuses, as before
    }
    lines.push(["outstanding", String(code)], ["outstanding-runs", runs]);
  }
  const planText = guard(() => readFileSync(plan, "utf8"), "");
  lines.push(["held", guard(() => heldSlices(planText).join(" "), "")]);
  const sessions = guard(() => defaultDir(), "");
  lines.push([
    "headless",
    slices
      .filter((n) =>
        guard(() => {
          const r = readRecord(sessions, `slice-${topic}-${n}`);
          return !!r && isHeadless(r) && recordLive(r);
        }, false),
      )
      .join(" "),
  ]);
  const record = guard(() => readRecord(sessions, name), null);
  const live = guard(() => (record ? liveState(record) : null), null);
  lines.push(["pid", live?.state === "live" ? String(live.pid) : ""]);
  lines.push(["auto", String((record as Record<string, unknown> | null)?.auto ?? "")]);
  lines.push(["run-through", guard(() => runThrough(planText), false) ? "1" : "0"]);
  return lines.map(([k, v]) => `${k}\t${v.replace(/[\t\n]/g, " ")}`).join("\n");
}

/**
 * rotationFacts' last line, `shown`: the display name NAME (a prd session, as its own Remote
 * Control name) wears in PROJECT (session-names.mjs display), empty without a project or on a
 * failure. Loaded only here and last: a namer that fails as it loads (even
 * exiting) costs the name alone, never the facts already written (RISA-1131).
 */
async function shownFact(name: string, project: string) {
  let shown = "";
  if (project)
    try {
      const { startNamed } = await import("./session-names.mjs");
      shown = String(startNamed({ name, kind: "prd", remote: name, project, role: "" }).display);
    } catch {
      // fallback: no name; the lines keep their old wording
    }
  return `shown\t${shown.includes("\n") ? "" : shown.replace(/\t/g, " ")}`;
}

if (isMain(import.meta.url)) {
  const [topic = "", plan = "", name = "", project = "", dir = "-", ...slices] = process.argv.slice(2);
  // Written as each is known, synchronously: the namer's load may end the process.
  rotationFacts({ topic, plan, name, dir: dir === "-" ? null : dir, slices })
    .then((out) => writeSync(1, `${out}\n`))
    .then(() => shownFact(name, project))
    .then((line) => writeSync(1, `${line}\n`));
}
