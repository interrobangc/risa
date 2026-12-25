// The lander's start seam (fix-lander, PRD _The switch_): `risa lander start`, run by a topic's
// orchestrator once it has cut a wave and started its slices.
//
//   startProblems(facts)   the refusals, one line each naming what to change; none: [] (pure)
//   commands.start         lander.ts start <topic> --wave <n> --slices <n[:id],…> [-m <subject>]
//
// With no problem, under the topic's lock (the wave read again there: one running refuses) and
// in this order: the marker, the session record
// prd-<topic> marked `lander=running` (its `landerBack` cleared), the wave record on the hub.
// A wave write that fails takes the marker and the mark back and refuses. Then, for the
// project's first start here (no `lander` event in the run log), one coordinator note (its
// failure one line), and last `risa end prd-<topic>`.
//
// Effects come from DEPS (loops/build/lander.ts defaultDeps): `run` (this release's prd.sh), `hub`,
// `env`, `now`, `log`, `mainDir`, `project`, `machine`, and `dispatcher(deps)` ({ running, why }),
// which the lander's front hands in (no default here); tests may also pass
// `sliceSession(topic, n)` ({ live, headless }) and `markSession(fields)`.
import { isHeadless, readRecord, recordLive, sessionsDirFor, writeRecord } from "../sessions/door.ts";
import { HubDown } from "../store/hub-db.ts";
import { newWave } from "./lander-plan.ts";
import {
  LockBusy,
  clearMarker,
  readMarker,
  readWave,
  withLock,
  writeMarker,
  writeWave,
} from "./lander-store.ts";
import { HUB_VAR, hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import { readRunLog, runLogPath } from "../landing/door.ts";
import { readHandoff } from "./handoff.ts";
import { recordName } from "./slice-name.ts";
import { nameOf } from "../roles/door.ts";

export const steps = {};
export const jobSteps = {};

/**
 * Whether a dispatcher runs here, { running, why }: handed in by the lander's front
 * (loops/commands/lander-front.ts), never read here. None handed in throws.
 */
export function dispatcherOf(deps: any): { running: boolean; why: string } {
  if (typeof deps.dispatcher !== "function")
    throw new Error("the lander was handed no dispatcher fact (deps.dispatcher): its front hands it in");
  return deps.dispatcher(deps);
}

const USAGE = "usage: risa lander start <topic> --wave <n> --slices <n[:id],…> [-m <subject>]";

export type SliceFact = { n: number; live: boolean; final: boolean };
export type StartFacts = {
  topic: string;
  wave: number;
  row: { lander?: boolean } | null;
  session: { auto?: boolean } | null;
  dispatcher: { running: boolean; why: string };
  hub: { ok: boolean; why?: string };
  /** The machine config's fault; null: it loads. */
  machine: { error: string } | null;
  slices: SliceFact[];
  current: Record<string, any> | null;
  here: string;
};

/**
 * The PRD's refusals for FACTS, each one line naming what to change; [] when the start may go.
 */
export function startProblems(f: StartFacts): string[] {
  const t = f.topic;
  const out: string[] = [];
  if (!f.row) out.push(`the ${t} row can't be read: check \`risa backlog prd show ${t}\` and run again`);
  else if (!f.row.lander)
    out.push(
      `the ${t} row has no lander flag: \`risa backlog prd set ${t} flags+=lander\` (standing rows only)`,
    );
  if (!f.session) out.push(`prd-${t} has no session record: start the orchestrator run-through`);
  else if (f.session.auto !== true)
    out.push(`prd-${t} isn't run-through (auto: ${f.session.auto ?? "unset"}): start it run-through`);
  if (!f.dispatcher.running) out.push(`${f.dispatcher.why}: start the dispatcher here (\`risa dispatch\`)`);
  if (!f.hub.ok) out.push(`${f.hub.why}: the lander needs the hub`);
  if (f.machine) out.push(`the machine config can't be read (${f.machine.error})`);
  const idle = f.slices.filter((s) => !s.live && !s.final).map((s) => s.n);
  if (idle.length)
    out.push(
      `slice${idle.length > 1 ? "s" : ""} ${idle.join(", ")} of ${t} ha${idle.length > 1 ? "ve" : "s"} neither a live headless session nor a final hand-off: start or restart ${idle.length > 1 ? "them" : "it"} headless`,
    );
  const busy = waveBusy(t, f.current, f.here);
  if (busy) out.push(busy);
  return out;
}

/**
 * The refusal for a wave W of topic T still running or landing (HERE: this machine), or null.
 */
export function waveBusy(t: string, w: Record<string, any> | null, here: string) {
  if (!w || (w.state !== "running" && w.state !== "landing")) return null;
  return w.machine === here
    ? `${t} wave ${w.wave} is ${w.state} here: let it finish or \`risa lander back ${t} --why …\``
    : `${t} wave ${w.wave} is ${w.state} on ${w.machine}: let it finish there`;
}

// ---- the command ---------------------------------------------------------------------------

/** The arguments, or a usage line. */
export function parseStart(argv: string[]) {
  const [topic, ...rest] = argv;
  const a: {
    topic: string;
    wave: number;
    slices: { n: number; id: string | null }[];
    subject: string | null;
  } = { topic: topic ?? "", wave: NaN, slices: [], subject: null };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    const v = rest[i + 1];
    if (v === undefined) return { error: `${k} takes a value. ${USAGE}` };
    if (k === "--wave") a.wave = Number(v);
    else if (k === "--slices") {
      for (const part of v.split(",").filter(Boolean)) {
        const m = /^(\d+)(?::([A-Za-z]+-\d+))?$/.exec(part.trim());
        if (!m) return { error: `"${part}" isn't a slice (<n> or <n>:<id>). ${USAGE}` };
        a.slices.push({ n: Number(m[1]), id: m[2] ?? null });
      }
    } else if (k === "-m") a.subject = v;
    else return { error: `unknown option ${k}. ${USAGE}` };
    i++;
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(a.topic) || !Number.isInteger(a.wave) || a.wave < 1 || !a.slices.length)
    return { error: USAGE };
  return a;
}

const sessionsDir = (deps: any) => sessionsDirFor(deps.mainDir, deps.env);

/** The topic's row as lander.ts reads it (`risa backlog prd show --json`), or null. */
function readRow(deps: any, topic: string) {
  const r = deps.run(["backlog", "prd", "show", topic, "--json"]);
  if (r.status !== 0) return null;
  try {
    const row = JSON.parse(r.stdout);
    const flags = Array.isArray(row.flags) ? row.flags : [];
    return { ...row, lander: flags.some((f: string) => /^lander\b/.test(String(f))) };
  } catch (e) {
    deps.log(`lander-start: ${topic}'s row unreadable: ${(e as Error).message}`);
    return null;
  }
}

/** Slice N's session: live and headless, from its record. */
function sliceSession(deps: any, topic: string, n: number) {
  if (deps.sliceSession) return deps.sliceSession(topic, n);
  const rec: any = readRecord(sessionsDir(deps), recordName(topic, n));
  if (!rec?.pid) return { live: false, headless: false };
  const now = deps.now();
  return { live: recordLive(rec, { now }), headless: isHeadless(rec) };
}

/** Whether slice N's hand-off is final. */
const finalHandoff = (deps: any, topic: string, n: number) =>
  readHandoff(deps.mainDir, topic, n)?.final === true;

/** The machine config's fault, null when it loads (RISA-4114: which kinds run in the background isn't the start's to ask). */
function machineFact(deps: any): { error: string } | null {
  try {
    loadMachineConfig({ env: deps.env });
    return null;
  } catch (e) {
    return { error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
  }
}

/** The hub: configured (an injected call, or a URL) and answering (the wave read). */
function hubFact(deps: any, topic: string) {
  let url = deps.hub?.hub ? "injected" : null;
  if (!url) {
    try {
      url = hubUrlOf(loadMachineConfig({ env: deps.env }), deps.env);
    } catch (e) {
      deps.log(`lander-start: the hub URL read failed: ${(e as Error).message}`);
      url = deps.env[HUB_VAR] || null;
    }
  }
  if (!url) return { hub: { ok: false, why: "no hub is configured on this machine" }, current: null };
  try {
    return { hub: { ok: true }, current: readWave(deps.project, topic, deps.hub) };
  } catch (e) {
    if (e instanceof HubDown) return { hub: { ok: false, why: "the hub is down" }, current: null };
    throw e;
  }
}

/** Whether the run log holds a `lander` event. */
const landerLogged = (deps: any) =>
  readRunLog(runLogPath(deps.env, deps.mainDir)).some((e) => e?.kind === "lander");

/** The items' titles by id (`risa backlog list --prd <topic> --json`); none when it fails. */
function titles(deps: any, topic: string) {
  const r = deps.run(["backlog", "list", "--prd", topic, "--json"]);
  const by: Record<string, string> = {};
  if (r.status !== 0) return by;
  try {
    for (const i of JSON.parse(r.stdout)) if (i?.id && i?.title) by[i.id] = i.title;
  } catch (e) {
    deps.log(`lander-start: ${topic}'s item titles unreadable: ${(e as Error).message}`);
  }
  return by;
}

/** A start's arguments, read. */
type StartArgs = Exclude<ReturnType<typeof parseStart>, { error: string }>;

/** What refuses a start, from the row, the sessions, the dispatcher, the hub and the machine: none when it may start. */
function gatherProblems(a: StartArgs, deps: any): string[] {
  const { topic, wave: n } = a;
  const dir = sessionsDir(deps);
  const name = nameOf("prd", topic);
  const here = deps.machine;
  const { hub, current } = hubFact(deps, topic);
  return startProblems({
    topic,
    wave: n,
    row: readRow(deps, topic),
    session: readRecord(dir, name),
    dispatcher: dispatcherOf(deps),
    hub,
    machine: machineFact(deps),
    slices: a.slices.map((s) => {
      const ss = sliceSession(deps, topic, s.n);
      return { n: s.n, live: ss.live && ss.headless, final: finalHandoff(deps, topic, s.n) };
    }),
    current,
    here,
  });
}

/**
 * The wave written under the topic's lock, with its marker and the session's mark: null written, a
 * refusal's words (nothing changed), or 75 with the lock busy.
 */
function writeStart(a: StartArgs, record: Record<string, any>, now: number, deps: any): string | null | 75 {
  const { topic, wave: n } = a;
  const dir = sessionsDir(deps);
  const name = nameOf("prd", topic);
  const here = deps.machine;
  const at = { env: deps.env, cwd: deps.mainDir };
  const mark = (fields: Record<string, unknown>) =>
    deps.markSession ? deps.markSession(fields) : writeRecord(dir, name, fields);
  let refused: string | null = null;
  try {
    withLock(
      topic,
      () => {
        // The wave read before the lock may be stale: a start racing this one may have written
        // its wave since. Read again under the lock, and refuse over a running one.
        let latest;
        try {
          latest = readWave(deps.project, topic, deps.hub);
        } catch (e) {
          if (!(e instanceof HubDown)) throw e;
          refused = "the hub is down: the wave wasn't written; nothing changed";
          return;
        }
        const busy = waveBusy(topic, latest, here);
        if (busy) {
          refused = busy;
          return;
        }
        const before: any = readRecord(dir, name) ?? {};
        const hadMarker = readMarker(topic, at);
        writeMarker(topic, { wave: n, startedAt: record.startedAt }, at);
        mark({ lander: "running", landerBack: undefined });
        try {
          writeWave(record, { ...deps.hub, now });
        } catch (e) {
          if (hadMarker) writeMarker(topic, hadMarker, at);
          else clearMarker(topic, at);
          writeRecord(dir, name, { lander: before.lander, landerBack: before.landerBack });
          refused =
            e instanceof HubDown
              ? "the hub is down: the wave wasn't written; nothing changed"
              : `the wave wasn't written (${e instanceof Error ? e.message : e}); nothing changed`;
        }
      },
      at,
    );
  } catch (e) {
    if (e instanceof LockBusy) {
      deps.log(`lander start: ${e.message}`);
      return 75;
    }
    throw e;
  }
  return refused;
}

/**
 * `risa lander start <topic> --wave <n> --slices <n[:id],…> [-m <subject>]`: exit 0 started,
 * 1 refused, 2 usage, 75 the lock busy.
 */
async function start(argv: string[], deps: any) {
  const a = parseStart(argv);
  if ("error" in a) {
    deps.log(`lander start: ${a.error}`);
    return 2;
  }
  const { topic, wave: n } = a;
  const name = nameOf("prd", topic);
  const here = deps.machine;
  const problems = gatherProblems(a, deps);
  if (problems.length) {
    for (const p of problems) deps.log(`lander start: refused: ${p}`);
    return 1;
  }
  const byId = titles(deps, topic);
  const now = deps.now();
  const record = newWave({
    project: deps.project,
    topic,
    wave: n,
    slices: a.slices.map((s) => ({
      n: s.n,
      id: s.id ?? undefined,
      title: (s.id && byId[s.id]) || undefined,
    })),
    subject: a.subject ?? undefined,
    machine: here,
    now,
  });
  const refused = writeStart(a, record, now, deps);
  if (refused === 75) return 75;
  if (refused) {
    deps.log(`lander start: refused: ${refused}`);
    return 1;
  }
  deps.log(
    `lander start: ${topic} wave ${n} runs by code (slices ${record.slices.map((s: { n: number }) => s.n).join(", ")})`,
  );
  if (!landerLogged(deps)) {
    const r = deps.run([
      "coordinator",
      "note",
      `first lander wave: ${topic} wave ${n}; watch risa lander state ${topic}`,
    ]);
    if (r.status !== 0)
      deps.log(
        `lander start: the coordinator note failed (exit ${r.status}): ${String(r.stderr).trim().split("\n")[0]}`,
      );
  }
  const end = deps.run(["end", name]);
  if (end.status !== 0)
    deps.log(`lander start: risa end ${name} exited ${end.status}; end the session by hand`);
  return 0;
}

export const commands = { start };
