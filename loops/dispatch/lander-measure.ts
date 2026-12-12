// The measure at the project's tenth lander wave (fix-lander slice 10, PRD _The measure_ in
// _Notes_). When the run log holds ten or more `lander` events and no `lander-measure`, code
// files one report (`risa ask --report`): for each topic with lander waves, its orchestration
// messages since its first lander wave (`risa cost <topic> --json --since <day>`) over its
// waves, its wakes per wave from the events, the two targets and the checkpoint line; then
// one `lander-measure` event, written `once`, keeps it to one report. Before filing, a
// project-wide claim (one atomic create beside the run log) keeps two topics' after-land jobs
// due at once to one report: the loser files none and says so.
//
//   measureDue(events)   true at ten or more `lander` events and no `lander-measure`
//   fileMeasure(deps)    the report and the event (nothing when not due)
//
// loops/dispatch/lander-land.ts runs both as an after-land part, after the `lander` event. Effects
// come from DEPS: `run` is this release's own bin/risa (tests pass a fake); `appendEvent` may
// be replaced. A cost command that fails puts the command in the report where its number
// would be.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readRunLog } from "../asks/report.mjs";
import { appendEvent, runLogPath } from "../landing/run-log.mjs";

/** The lander events that make the measure due. */
export const MEASURE_AT = 10;
/** The provisional targets (PRD _Decisions_): orchestrator messages per wave, and per wake. */
export const TARGET_WAVE = 15;
export const TARGET_WAKE = 8;
export const CHECKPOINT_LINE = "fix-lander-2's checkpoint reads these numbers";

/** Whether EVENTS (the run log, oldest first) call for the measure. */
export function measureDue(events: any[]) {
  let landers = 0;
  for (const e of events) {
    if (e?.kind === "lander-measure") return false;
    if (e?.kind === "lander") landers++;
  }
  return landers >= MEASURE_AT;
}

/**
 * The UTC day (YYYY-MM-DD) event E's wave started: its `startedAt`, else its own `time`.
 */
function startDay(e: any) {
  const at = Date.parse(String(e.startedAt ?? ""));
  if (Number.isFinite(at)) return new Date(at).toISOString().slice(0, 10);
  return String(e.time ?? "").slice(0, 10);
}

/**
 * The topics of EVENTS' `lander` events, in order of their first: each with the day its
 * earliest wave started (YYYY-MM-DD; an event without `startedAt` counts its own time, so a
 * wave crossing midnight keeps its earlier messages), its waves and its wakes.
 */
export function landerTopics(
  events: any[],
): { topic: string; since: string; waves: number; wakes: number }[] {
  const by = new Map<string, { topic: string; since: string; waves: number; wakes: number }>();
  for (const e of events) {
    if (e?.kind !== "lander" || !e.topic) continue;
    const day = startDay(e);
    let t = by.get(e.topic);
    if (!t) by.set(e.topic, (t = { topic: e.topic, since: day, waves: 0, wakes: 0 }));
    else if (day && (!t.since || day < t.since)) t.since = day;
    t.waves++;
    t.wakes += Number(e.wakes) || 0;
  }
  return [...by.values()];
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * The orchestration line's messages in `risa cost --json` output OUT, or null when it isn't
 * that shape (no orchestration line is 0).
 */
export function orchestrationMessages(out: string) {
  let data;
  try {
    data = JSON.parse(out);
  } catch (e) {
    console.error(`lander-measure: the cost output unreadable: ${(e as Error).message}`);
    return null;
  }
  if (!data || !Array.isArray(data.lines)) return null;
  const line = data.lines.find((l: any) => l?.line === "orchestration");
  return line ? Number(line.messages) || 0 : 0;
}

/**
 * The report's text for TOPICS, each with its orchestration messages (or the command that
 * failed in their place).
 */
export function measureText(
  topics: {
    topic: string;
    since: string;
    waves: number;
    wakes: number;
    messages: number | null;
    cmd: string;
  }[],
) {
  const waves = topics.reduce((n, t) => n + t.waves, 0);
  const lines = topics.map((t) => {
    const per =
      t.messages == null
        ? `messages per wave unknown (\`${t.cmd}\` failed)`
        : `${round(t.messages / t.waves)} orchestrator messages per wave (${t.messages} over ${t.waves})`;
    return `- ${t.topic}: ${per}; ${round(t.wakes / t.waves)} wakes per wave; since ${t.since}.`;
  });
  return [
    `Lander measure: ${waves} lander waves landed.`,
    ...lines,
    `Targets: ${TARGET_WAVE} orchestrator messages or fewer for a wave with no exception, ${TARGET_WAKE} or fewer per wake.`,
    `${CHECKPOINT_LINE}.`,
  ].join("\n");
}

/**
 * Claim the project's one measure for TOPIC: one atomic create of a file beside the run log
 * LOG, holding the claiming topic. Returns the topic holding the claim, TOPIC when it won (or
 * held it already: its own job run again after a kill files the report it claimed).
 */
export function claimMeasure(log: string, topic: string) {
  const file = `${log}.measure-claim`;
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, topic, { flag: "wx" });
    return topic;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return readFileSync(file, "utf8").trim() || "?";
}

/**
 * File the measure when due: one report and one `lander-measure` event. TOPIC is the topic
 * the report is filed under (the wave that made it due). Returns what it did, in a few words.
 */
export function fileMeasure(deps: {
  run: (args: string[]) => { status: number | null; stdout: string; stderr: string };
  env: NodeJS.ProcessEnv;
  mainDir?: string;
  topic: string;
  appendEvent?: typeof appendEvent;
}) {
  const log = runLogPath(deps.env, deps.mainDir);
  const events = readRunLog(log);
  if (!measureDue(events)) return { filed: false, said: "no measure due" };
  const holder = claimMeasure(log, deps.topic);
  if (holder !== deps.topic) return { filed: false, said: `measure already claimed by ${holder}` };
  const topics = landerTopics(events).map((t) => {
    const args = ["cost", t.topic, "--json", "--since", t.since];
    const cmd = `risa ${args.join(" ")}`;
    let messages: number | null = null;
    try {
      const r = deps.run(args);
      if (r.status === 0) messages = orchestrationMessages(r.stdout);
    } catch (e) {
      // the command in place of the number
      console.error(`lander-measure: ${cmd} failed: ${(e as Error).message}`);
    }
    return { ...t, messages, cmd };
  });
  const r = deps.run(["ask", "--topic", deps.topic, "--report", measureText(topics)]);
  if (r.status !== 0)
    throw new Error(`risa ask --report exited ${r.status}: ${String(r.stderr ?? "").trim()}`);
  const id =
    String(r.stdout ?? "")
      .trim()
      .split("\n")[0]
      ?.trim() || "?";
  const append = deps.appendEvent ?? appendEvent;
  append(
    log,
    "lander-measure",
    { topic: deps.topic, report: id, waves: topics.reduce((n, t) => n + t.waves, 0) },
    {
      once: ["kind"],
    },
  );
  return { filed: true, said: `measure report ${id}` };
}
