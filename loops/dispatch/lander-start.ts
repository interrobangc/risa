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
// Effects come from DEPS (loops/dispatch/lander.ts defaultDeps): `run` (this release's prd.sh), `hub`,
// `env`, `now`, `log`, `mainDir`, `project`, `machine`; tests may also pass `dispatcher()`
// ({ running, why }), `tabs()` (host.ts tabsHost's { kind, where }), `sliceSession(topic, n)` ({ live, headless }) and `markSession(fields)`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tabsHost } from "../config/host.ts";
import { headlessHere } from "../sessions/agent-cli.ts";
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
import { dispatcherRunning } from "./lander.ts";
import { HUB_VAR, hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import { runLogPath } from "../landing/run-log.ts";
import { readHandoff } from "../sessions/slice-handoff.ts";
import { isHeadless } from "../sessions/slice-session.ts";
import { readRecord, recordLive, writeRecord } from "../sessions/sessions.ts";

export const steps = {};
export const jobSteps = {};

const USAGE = "usage: risa lander start <topic> --wave <n> --slices <n[:id],…> [-m <subject>]";

export type SliceFact = { n: number; live: boolean; final: boolean };
export type StartFacts = {
  topic: string;
  wave: number;
  row: { lander?: boolean } | null;
  session: { auto?: boolean } | null;
  dispatcher: { running: boolean; why: string };
  hub: { ok: boolean; why?: string };
  machine: { headless: string[] } | { error: string };
  tabs: { kind: string | null; where: string };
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
  const m = f.machine;
  if ("error" in m) out.push(`the machine config can't be read (${m.error})`);
  else {
    const lacking = ["slice", "side"].filter((k) => !m.headless.includes(k));
    if (lacking.length)
      out.push(
        `the machine config's headless lacks ${lacking.join(" and ")}: add ${lacking.map((k) => `"${k}"`).join(" and ")} to headless`,
      );
  }
  // Wakes and review agents start through `risa job agent`, which opens a terminal tab: a
  // machine with none can't wake or review, so the wave would stand (RISA-2065).
  if (!f.tabs.kind)
    out.push(
      `no terminal tab can open here for the lander's wakes and review agents (iTerm2, else tmux; ${f.tabs.where}): run the lander where one can, or the wave by hand`,
    );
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

const sessionsDir = (deps: any) => deps.env.RISA_SESSIONS_DIR || join(deps.mainDir, ".loops", ".sessions");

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
  const rec: any = readRecord(sessionsDir(deps), `slice-${topic}-${n}`);
  if (!rec?.pid) return { live: false, headless: false };
  const now = deps.now();
  return { live: recordLive(rec, { now }), headless: isHeadless(rec) };
}

/** Whether slice N's hand-off is final. */
const finalHandoff = (deps: any, topic: string, n: number) =>
  readHandoff(deps.mainDir, topic, n)?.final === true;

/** The machine config's headless kinds, or its error. */
function machineFact(deps: any) {
  try {
    return { headless: headlessHere(loadMachineConfig({ env: deps.env })) };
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
function landerLogged(deps: any) {
  let text;
  try {
    text = readFileSync(runLogPath(deps.env, deps.mainDir), "utf8");
  } catch (e) {
    // fallback: no run log yet, no lander event
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      deps.log(`lander-start: the run log unreadable: ${(e as Error).message}`);
    return false;
  }
  return text.split("\n").some((l: string) => {
    try {
      return JSON.parse(l)?.kind === "lander";
    } catch {
      // fallback: a torn line
      return false;
    }
  });
}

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
  const dir = sessionsDir(deps);
  const name = `prd-${topic}`;
  const here = deps.machine;
  const { hub, current } = hubFact(deps, topic);
  const problems = startProblems({
    topic,
    wave: n,
    row: readRow(deps, topic),
    session: readRecord(dir, name),
    dispatcher: deps.dispatcher ? deps.dispatcher() : dispatcherRunning(deps.env, deps.now()),
    hub,
    machine: machineFact(deps),
    tabs: deps.tabs ? deps.tabs() : tabsHost(deps.env),
    slices: a.slices.map((s) => {
      const ss = sliceSession(deps, topic, s.n);
      return { n: s.n, live: ss.live && ss.headless, final: finalHandoff(deps, topic, s.n) };
    }),
    current,
    here,
  });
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
