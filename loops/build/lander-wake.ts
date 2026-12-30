// The lander's wake (fix-lander, PRD _The wake_ and the hand-back of _The steps_): the seam
// loops/build/lander.ts runs. It decides nothing (loops/build/lander-plan.ts `nextSteps` does); it
// starts what a step says, and its commands build the `resolve` and `hand-back` steps.
//
//   steps.wake                 one `risa job agent --model <the wake's>` in the topic's worktree, under
//                              the machine's current account's folder, this release's bin first
//                              on its PATH, with wakePrompt's prompt; reports { agent }; a live
//                              wake the wave doesn't name is reported, not doubled (unnamedWake)
//   jobSteps["hand-back"]      parts: status (the wave's rows in the plan's _Status_), save
//                              (`risa backlog plans save`, or a commit for a repo topic), report
//   facts                      the answers of the asks an open exception waits on
//   commands.resolve           risa lander resolve <topic> <exception> --by pass|retry|drop
//                              | --by send-back --reason "<text>" | --by ask --ask <id>
//   commands.back              risa lander back <topic> --why "<text>" [--by <who>]
//   wakePrompt(topic, exception)   the wake's prompt: the case's brief, the one read, the endings
//
// Both commands wait a minute for the topic's lock and exit 75 when a live process keeps it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { accountEnv, currentAccountOf } from "../providers/door.ts";
import { recordName } from "./slice-name.ts";
import { configPath, loadConfig } from "../config/config.ts";
import { exceptionBrief } from "./lander-exceptions.ts";
import { applyResult, closeEntry, writeStatusRows } from "./lander-plan.ts";
import {
  LockBusy,
  OtherMachine,
  askBack,
  ownWave,
  readBack,
  readWave,
  withLock,
  writeWave,
} from "./lander-store.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { describe } from "../roles/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import "../config/config-or-exit.ts";
import { planAnswer, planFile, withCopies } from "../planning/door.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** This release's own bin folder and command: a wake runs the same code as the tick. */
export const BIN = join(HERE, "..", "..", "bin");
/** `job` is a front command: prd.sh refuses it, so the wake starts bin/risa itself. */
export const RISA = join(BIN, "risa");
/** A command's wait for the topic's lock. */
export const LOCK_MS = 60_000;
const FINAL = ["landed", "back"];
const WAYS = ["pass", "retry", "send-back", "drop", "ask"];

/**
 * The wake's prompt: the case's brief, the one read, what it may do and the five endings.
 */
export function wakePrompt(
  topic: string,
  exception: {
    id: string;
    case: string;
    slice?: number | null;
    answered?: string | null;
    answer?: string | null;
  },
) {
  const { id, slice, answered, answer } = exception;
  const values = new Map([
    ["topic", topic],
    ["id", id],
    ["case", exception.case],
    ["brief", exceptionBrief(exception.case)],
  ]);
  const on = new Set<string>();
  if (slice != null) {
    values.set("slice", String(slice));
    on.add("slice");
  }
  if (answered) {
    values.set("ask", answered);
    on.add("answered");
  }
  if (answer != null) {
    values.set("answer", answer);
    on.add("answer");
  }
  return fragmentText("wake", wordsAt(new URL("./words.md", import.meta.url)), { values, on });
}

/**
 * The wake's environment: on the machine's current account's folder (none
 * listed: the default, never the caller's), this release's bin first on PATH.
 */
export function wakeEnv(deps: any) {
  const account = deps.account
    ? deps.account()
    : currentAccountOf(loadMachineConfig({ env: deps.env }), deps.env);
  const env = { ...accountEnv(deps.env, account?.dir ?? null) };
  env.PATH = env.PATH ? `${BIN}${delimiter}${env.PATH}` : BIN;
  return env;
}

/**
 * The command that starts a wake's side session: this release's `bin/risa job agent`. Pure.
 */
export function agentCommand(a: { label: string; model: string; prompt: string }): [string, string[]] {
  return [RISA, ["job", "agent", "--label", a.label, "--model", a.model, "--", a.prompt]];
}

/** Start a side session with this release's `risa job agent`; returns its job id. */
function startAgent(a: {
  label: string;
  model: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
}) {
  const [cmd, args] = agentCommand(a);
  const r = spawnSync(cmd, args, {
    cwd: a.cwd,
    env: a.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status !== 0) throw new Error(`risa job agent exited ${r.status}: ${String(r.stderr ?? "").trim()}`);
  return String(r.stdout).trim().split(/\s+/).pop();
}

/**
 * A live wake for TOPIC's EXCEPTION no exception of WAVE names: a job record labelled
 * `wake-<topic>-<exception>`, not ended, left by a tick killed between the start and its save
 * (RISA-3876). Its id, or null. A failed listing throws (read as none, a second wake would start).
 */
export function unnamedWake(deps: any, topic: string, exception: string, wave: any) {
  const r = deps.run(["job", "list", "--json"]);
  if (r.status !== 0)
    throw new Error(
      `risa job list failed (exit ${r.status}): ${String(r.stderr ?? "").trim() || "no output"}`,
    );
  const named = new Set((wave?.exceptions ?? []).flatMap((e: any) => e.wakes ?? []));
  const label = `wake-${topic}-${exception}`;
  const rec = (JSON.parse(r.stdout || "[]") as any[]).find(
    (j) => j?.label === label && (j.state === "waiting" || j.state === "running") && !named.has(j.id),
  );
  return rec?.id ?? null;
}

export const steps = {
  wake(step: any, { topic, deps, wave }: { topic: string; deps: any; wave?: any }) {
    const orphan = unnamedWake(deps, topic, step.exception, wave);
    if (orphan) return { agent: orphan };
    const prompt = wakePrompt(topic, { id: step.exception, ...step });
    const agent = (deps.agent ?? startAgent)({
      label: `wake-${topic}-${step.exception}`,
      model: describe("wake", { when: "job" }).model.claude ?? "",
      cwd: deps.topicDir(topic),
      env: wakeEnv(deps),
      prompt,
    });
    return { agent };
  },
};

// ---- the hand-back's job ------------------------------------------------------------------

/** The topic's plan file in its worktree, by the worktree's own config. */
function planIn(topic: string, deps: any) {
  const dir = deps.topicDir(topic);
  const { config } = loadConfig({ path: configPath(deps.env, dir), env: deps.env });
  return join(dir, planFile(config, topic, "plan"));
}

const idsOf = (wave: any) => wave.slices.map((s: any) => s.id).filter(Boolean);

/** The hand-back's report text. */
function backReport(wave: any) {
  const slices = wave.slices
    .map(
      (s: any) =>
        `${s.n}${s.id ? ` ${s.id}` : ""} ${s.state}${s.mergeSha ? ` ${String(s.mergeSha).slice(0, 7)}` : ""}`,
    )
    .join("; ");
  const open = wave.exceptions
    .filter((e: any) => e.state === "open")
    .map((e: any) => `${e.id} ${e.case}${e.slice != null ? ` (slice ${e.slice})` : ""}`);
  return [
    `${wave.topic} wave ${wave.wave} handed back by the lander: ${wave.backAsked?.why ?? "asked for"}.`,
    `Slices: ${slices}.`,
    `Open exceptions: ${open.length ? open.join(", ") : "none"}; wakes: ${wave.wakes}.`,
    "A standing orchestrator finishes the wave as today (risa lander state for the record).",
  ].join(" ");
}

export const jobSteps = {
  "hand-back": [
    {
      name: "status",
      run({ wave, topic, deps }: { wave: any; topic: string; deps: any }) {
        const file = planIn(topic, deps);
        if (!existsSync(file)) return { said: `no plan at ${file}: Status not written` };
        withCopies(dirname(file), topic, () => {
          const text = readFileSync(file, "utf8");
          const next = writeStatusRows(text, { ...wave, state: "back" });
          if (next !== text) writeFileSync(file, next);
        });
        return { said: "Status rows written" };
      },
    },
    {
      name: "save",
      run({ wave, topic, deps }: { wave: any; topic: string; deps: any }) {
        const dir = deps.topicDir(topic);
        const file = planIn(topic, deps);
        if (!existsSync(file)) return { said: "nothing to save" };
        const ids = idsOf(wave);
        const message = `docs(${topic}): wave ${wave.wave} handed back${ids.length ? ` (${ids.join(", ")})` : ""}`;
        const st = deps.run(["backlog", "plans", "status", topic, "--dir", dir], { cwd: dir });
        // Only a recognised answer picks a path: a failed status throws (RISA-3911).
        const home = planAnswer(`${st.stdout}`);
        if (!home)
          throw new Error(
            `risa backlog plans status ${topic} exited ${st.status}: ${String(st.stderr ?? "").trim()}`,
          );
        if (home === "store") {
          const r = deps.run(["backlog", "plans", "save", topic, "-m", message, "--dir", dir], { cwd: dir });
          if (r.status !== 0) throw new Error(`risa backlog plans save ${topic} exited ${r.status}`);
          return { said: "plan saved to the store" };
        }
        const rel = relative(dir, file);
        // A save already made (a job killed before its line) leaves nothing changed: no commit.
        if (!String(deps.git(["status", "--porcelain", "--", rel], dir).stdout).trim())
          return { said: "nothing to save" };
        if (deps.git(["add", "--", rel], dir).status !== 0) throw new Error(`git add ${rel} failed`);
        const c = deps.git(["commit", "-q", "-m", message, "--", rel], dir);
        if (c.status !== 0) throw new Error(`git commit failed: ${String(c.stderr).trim()}`);
        return { said: "plan committed" };
      },
    },
    {
      name: "report",
      run({ wave, topic, deps }: { wave: any; topic: string; deps: any }) {
        const r = deps.run(["ask", "--topic", topic, "--report", backReport(wave)]);
        if (r.status !== 0) throw new Error(`risa ask --report exited ${r.status}`);
        return { said: "report filed" };
      },
    },
  ],
};

// ---- the facts ------------------------------------------------------------------------------

/**
 * The asks an open exception waits on, read from the asks store, for those the caller's
 * facts don't hold: `{ open, answer }`; one that can't be read is left out (it waits).
 */
export async function facts(wave: any, facts: any, deps: any) {
  const want = wave.exceptions
    .filter((e: any) => e.state === "open" && e.ask && !(e.ask in (facts.asks ?? {})))
    .map((e: any) => e.ask);
  if (!want.length) return {};
  const { asksDirOf, getAsk } = await import("../attention/door.ts");
  const dir = asksDirOf(deps.mainDir, deps.env);
  const asks: Record<string, any> = { ...facts.asks };
  for (const id of want)
    try {
      const a = getAsk(dir, id) as any;
      if (a) asks[id] = a.answeredAt ? { open: false, answer: a.answer ?? null } : { open: true };
    } catch (e) {
      // unread: it waits
      deps.log(`lander-wake: ask ${id} unreadable: ${(e as Error).message}`);
    }
  return { asks };
}

// ---- the commands ---------------------------------------------------------------------------

/** --name value pairs and positionals of ARGS. */
function parse(args: string[]) {
  const opts: Record<string, string> = {};
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) opts[a.slice(2)] = args[++i] ?? "";
    else pos.push(a);
  }
  return { opts, pos };
}

/** FN under TOPIC's lock with a minute's wait; 75 and one line when a live process keeps it. */
async function locked(topic: string, deps: any, fn: () => any) {
  try {
    return await withLock(topic, fn, {
      waitMs: deps.lockMs ?? LOCK_MS,
      env: deps.env,
      cwd: deps.mainDir,
    });
  } catch (e) {
    if (e instanceof LockBusy) {
      deps.log(`${e.message}; nothing changed`);
      return 75;
    }
    throw e;
  }
}

/** Why WAVE takes no resolve (final, asked back, or a request naming it), or null. */
function closedWhy(wave: any, deps: any) {
  if (FINAL.includes(wave.state)) return `the ${wave.topic} wave is ${wave.state}`;
  if (wave.backAsked) return `the ${wave.topic} wave is asked back (${wave.backAsked.why})`;
  const req = readBack(wave.project, wave.topic, deps.hub);
  if (req && req.wave === wave.wave && req.startedAt === wave.startedAt)
    return `the ${wave.topic} wave is asked back (${req.why})`;
  return null;
}

const RESOLVE_USAGE =
  'usage: risa lander resolve <topic> <exception> --by pass|retry|drop | --by send-back --reason "<text>" | --by ask --ask <id>';

/**
 * `resolve <topic> <exception> --by <way> [--reason <text>] [--ask <id>]`: a wake's ending.
 */
async function resolveCmd(args: string[], deps: any): Promise<number> {
  const { opts, pos } = parse(args);
  const [topic, exId] = pos;
  const by = opts.by;
  if (!topic || !exId || !WAYS.includes(by)) return refuse(deps, RESOLVE_USAGE, 2);
  if (by === "send-back" && !opts.reason) return refuse(deps, "resolve --by send-back takes --reason", 2);
  if (by === "ask" && !opts.ask) return refuse(deps, "resolve --by ask takes --ask <id>", 2);
  return locked(topic, deps, () => {
    const wave = readWave(deps.project, topic, deps.hub);
    if (!wave) return refuse(deps, `no ${topic} wave on the hub; nothing changed`);
    try {
      ownWave(wave, deps.machine);
    } catch (e) {
      if (e instanceof OtherMachine) return refuse(deps, `${e.message}; nothing changed`);
      throw e;
    }
    // A wave handed back or landed by hand may still hold an open entry: a pass closes it, and
    // nothing runs (RISA-2563). An asked-back wave keeps its refusal.
    if (FINAL.includes(wave.state) && !wave.backAsked) {
      const open = wave.exceptions.find((e: any) => e.id === exId && e.state === "open");
      if (by !== "pass" || !open)
        return refuse(
          deps,
          `${closedWhy(wave, deps)}: resolve is refused${open ? "; --by pass closes the entry" : ""}; nothing changed`,
        );
      const now = deps.now();
      writeWave(closeEntry(wave, exId, new Date(now).toISOString()), { ...deps.hub, now });
      deps.log(`lander ${topic}: ${exId} closed on a ${wave.state} wave; nothing re-run`);
      return 0;
    }
    const closed = closedWhy(wave, deps);
    if (closed) return refuse(deps, `${closed}: resolve is refused; nothing changed`);
    const ex = wave.exceptions.find((e: any) => e.id === exId);
    if (!ex || ex.state !== "open")
      return refuse(deps, `no open exception ${exId} in the ${topic} wave; nothing changed`);
    // A pass on Codex's findings stands only on the head Codex reviewed: a fix after it is
    // reviewed again through retry (RISA-2234).
    if (by === "pass" && ex.case === "review-finding") {
      const r = deps.git(["rev-parse", "--verify", "--quiet", "HEAD"], deps.topicDir(topic));
      const now = r.status === 0 ? String(r.stdout).trim() : null;
      if (!ex.head || ex.head !== now)
        return refuse(
          deps,
          `the topic branch moved past ${ex.head ? ex.head.slice(0, 7) : "the head"} Codex reviewed: \`--by retry\` so Codex reviews the fix; nothing changed`,
        );
    }
    const slice = ex.slice == null ? null : wave.slices.find((s: any) => s.n === ex.slice);
    // A drop with no slice would leave the wave as it was (RISA-2556).
    if (by === "drop" && !slice)
      return refuse(deps, `${exId} names no slice: nothing to drop; nothing changed`);
    if (by === "send-back" && slice) {
      const briefs = join(deps.mainDir, ".loops", ".briefs");
      mkdirSync(briefs, { recursive: true });
      writeFileSync(
        join(briefs, `${recordName(topic, slice.n)}.md`),
        `# Sent back by the ${topic} lander (${ex.id}, ${ex.case})\n\n${opts.reason}\n`,
      );
      const r = deps.run(["slice", topic, String(slice.n), "--restart"]);
      if (r.status !== 0)
        return refuse(deps, `risa slice ${topic} ${slice.n} --restart exited ${r.status}; nothing changed`);
    }
    if (by === "drop" && slice?.id) {
      const r = deps.run(["backlog", "release", slice.id]);
      if (r.status !== 0)
        return refuse(deps, `risa backlog release ${slice.id} exited ${r.status}; nothing changed`);
    }
    const step = {
      kind: "resolve",
      slice: ex.slice,
      exception: ex.id,
      by,
      ...(opts.reason ? { reason: opts.reason } : {}),
      ...(opts.ask ? { ask: opts.ask } : {}),
    };
    const next = applyResult(wave, step, {}, deps.now());
    writeWave(next, { ...deps.hub, now: deps.now() });
    deps.log(`lander ${topic}: ${next.lines[next.lines.length - 1].result}`);
    return 0;
  });
}

/**
 * `back <topic> --why "<text>" [--by <who>]`: ask for the wave's hand-back. On the wave's
 * machine it is set under the lock (the next tick stops and hands back); on another the
 * request is written for the wave's machine to apply.
 */
async function backCmd(args: string[], deps: any): Promise<number> {
  const { opts, pos } = parse(args);
  const [topic] = pos;
  if (!topic || !opts.why) return refuse(deps, 'usage: risa lander back <topic> --why "<text>"', 2);
  const by = opts.by || deps.env.RISA_SESSION_NAME || "user";
  const first = readWave(deps.project, topic, deps.hub);
  if (!first) return refuse(deps, `no ${topic} wave on the hub; nothing changed`);
  if (FINAL.includes(first.state))
    return refuse(deps, `the ${topic} wave is ${first.state}: there is nothing to hand back`);
  if (first.machine !== deps.machine) {
    askBack({
      project: first.project,
      topic,
      wave: first.wave,
      startedAt: first.startedAt,
      why: opts.why,
      by,
      now: deps.now(),
      ...deps.hub,
    });
    deps.log(`lander ${topic}: the hand-back is asked for; ${first.machine} applies it on its next tick`);
    return 0;
  }
  return locked(topic, deps, () => {
    const wave = readWave(deps.project, topic, deps.hub);
    if (!wave) return refuse(deps, `no ${topic} wave on the hub; nothing changed`);
    if (FINAL.includes(wave.state))
      return refuse(deps, `the ${topic} wave is ${wave.state}: there is nothing to hand back`);
    if (wave.backAsked) {
      deps.log(`lander ${topic}: already asked back (${wave.backAsked.why})`);
      return 0;
    }
    const next = applyResult(wave, { kind: "hand-back", record: true, ask: opts.why, by }, {}, deps.now());
    writeWave(next, { ...deps.hub, now: deps.now() });
    deps.log(
      `lander ${topic}: the hand-back is asked for; the next tick stops the wave's work and hands it back`,
    );
    return 0;
  });
}

/** One line, the exit. */
function refuse(deps: any, line: string, code = 1) {
  deps.log(line);
  return code;
}

export const commands = { resolve: resolveCmd, back: backCmd };
