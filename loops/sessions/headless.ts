#!/usr/bin/env node
// Headless sessions (RISA-438): a session run in the background by its program's own service or driver,
// with no terminal tab. This file is the policy: what a launch is given (launch-facts.ts), the refusals and
// the record's fields. The program's adapter (loops/providers/) builds and runs its commands; every other
// file calls this CLI or liveness.ts's liveState.
//
// CLI (RISA_SESSIONS_DIR: the records' folder, as sessions.ts; RISA_HEADLESS_WAIT: the seconds a launch
// waits for its session to show, default 30). A launch prints the record's fields, key=value lines, for
// session.sh to write; exit 1 with one line on stderr, and nothing left running, when it fails:
//   node headless.ts launch <name> <kind> --display <d> [--role <r>] [--interactive true|false] [--builder true] [--cli <program>] -- <words…>
//       a fresh session. The words are session.sh's (its program reads them). It makes the launch's own id (launchId,
//       the session's RISA_SESSION_ID, which the heartbeat keys on, RISA-2577); the program picks the session's
//       (sessionId, bgId). The files a launch writes go in <sessions dir>/.headless: not beside the records,
//       which every *.json there is taken for.
//   node headless.ts launch <name> --resume [--builder true] -- "<prompt>"
//       a dead headless record woken on its conversation, under its own account; its launchId, account and
//       settings file are kept. Refused for a record that isn't headless. A live one takes the prompt as input
//       where its program can (`can.liveInput`), and is refused elsewhere: that prints the record's own
//       reopened and command too, which session.sh would otherwise overwrite, as an input is no reopen.
//   node headless.ts stop <name> [--if-live] [<process> [<pid> [--judged]]]
//       (exit 3, with nothing stopped, when NAME's record is another process's than PROCESS, chat-run.ts processIdOf, or it
//       runs under another pid than PID, its program's service having started it again; exit 5, with nothing stopped,
//       when it fails before the program's own stop was asked, whatever the cause) the program's own stop (failing, under each of the machine's account folders and the default:
//       stopDirs, RISA-4382), then the record's `ended`; when the stop fails and the record's own process still
//       runs (one its service dropped, RISA-3458), SIGTERM to it and its descendants first (exit 1 when that fails)
//       With --if-live (`end`'s): exit 4 when it is dead, its end recorded, and 5 when that can't be told; else it says first that it ends it, as stopping the
//       caller's own session may take this output with it. In one start with the stop (RISA-5225).
//       With --judged (a removal's, of a session judged idle): the process is looked for again before each stop asked, as
//       the program takes a job's id alone, and no end is recorded: the removal does once it isn't back (removal-hold.ts).
//   node headless.ts stop <name> --as <record>
//       the same for a session whose record is gone, by RECORD, its JSON as `sessions.ts get` printed it (RISA-5723)
//   node headless.ts attach-line <name>
//       the shell line a tab runs to attach
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { toolCmd } from "../config/config.ts";
import { accountsOf, headlessKinds, loadMachineConfig } from "../config/machine.ts";
import { mainOf } from "../config/host.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import {
  defaultDir,
  launchFolder,
  liveDirRefusal,
  readRecord,
  readRecordStrict,
  writeRecord,
  sameProcess,
} from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { isLive, liveState } from "./liveness.ts";
import type { LiveState } from "./liveness.ts";
import { OPEN_LAUNCH_VAR } from "../store/seat-launch.ts";
import { isSessionName } from "../shared/session-name.ts";
import { Refusal, accountsProgram, adapterFor } from "../providers/door.ts";
import type { RunnerRecord, RunnerState, Stopped } from "../providers/door.ts";
import { companionOf, launchOf } from "./launch-facts.ts";
import { keepInboxJob } from "./ended-jobs.ts";
import { dropRun, processIdOf, reserveRun } from "./chat-run.ts";
import { takesPosts } from "./posts.ts";
import { promptMark } from "./prompt-mark.ts";
import { whileLaunching } from "./removal-hold.ts";
import { START_ROUNDING_MS, processProbe, sleep, terminateTree } from "../shared/processes.ts";

/** The kinds that run headless: every kind Risa opens. */
export const HEADLESS_KINDS: readonly string[] = headlessKinds();

/** The kinds as words: `backlog, inbox, … and helper` (all of them). */
export const kindsWords = (kinds: readonly string[] = HEADLESS_KINDS): string =>
  kinds.length < 2 ? kinds.join("") : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;

/** A headless slice's restart command: `<tool> slice <topic> <n> --restart`. Pure. */
export const restartLine = (topic: string, n: string | number, tool: string = toolCmd.prd): string =>
  `${tool} slice ${topic} ${n} --restart`;

/** A fresh background session: its launch gathered, started by its program, and the record's fields. */
function launch(
  name: string,
  kind: string,
  {
    display,
    role,
    interactive,
    builder,
    cli,
  }: { display: string; role?: string; interactive?: boolean; builder?: boolean; cli?: string },
  words: string[],
) {
  if (!HEADLESS_KINDS.includes(kind))
    throw new Refusal(`only ${kindsWords()} sessions run headless, not ${kind}`);
  const dir = defaultDir();
  // The launch's own id, the env's RISA_SESSION_ID (RISA-2577; heartbeat.ts sessionPidFor): the program picks the session's (RISA-3012).
  // One that sits in a seat was given it before, as it took the seat (session-start.ts).
  const launchId = process.env[OPEN_LAUNCH_VAR] || randomUUID();
  const cwd = process.cwd();
  const main = mainOf(cwd);
  const program = adapterFor(cli);
  const asked = launchOf({
    name,
    kind,
    role,
    interactive,
    builder,
    cli,
    background: true,
    words: program.words(words),
    display,
    launchId,
    sessions: dir,
    main,
    cwd,
    env: process.env,
  });
  // A program that writes no settings file clears the one a former record of the name has.
  const other = program.id === DEFAULT_PROGRAM ? {} : { cli: program.id };
  // Its first hook event can come before its record is written: the reserved run file is what knows it then,
  // and which program's it is once another launch has the record.
  const run = { sessions: dir, name, launch: launchId };
  if (program.can.posts || program.can.companion) reserveRun(run, { program: program.id });
  try {
    const { guessed, ...said } = program.launch(asked);
    const openedWith = promptMark(asked.prompt);
    const fields = { settingsFile: "", chat: "", ...said, ...other, launchId, openedWith };
    if (kind === "inbox" && program.can.hosted) keepInboxJob(dir, name, fields, guessed);
    return fields;
  } catch (e) {
    dropRun(run);
    throw e;
  }
}

/** RECORD with what a stop, a send and a resume of NAME ask for: its name, and the folder its launch kept its files in. */
const asLaunched = (name: string, record: Record<string, any>) => ({
  ...record,
  name,
  files: launchFolder(defaultDir()),
});

/** A headless record woken on its conversation with one prompt, or, live, sent it where its program takes one. */
function resume(name: string, words: string[], builder = false) {
  const [prompt] = words;
  if (words.length !== 1 || !prompt) throw new Refusal(`launch ${name} --resume: one claude arg, the prompt`);
  const record = readRecord(defaultDir(), name) as Record<string, any> | null;
  if (!record?.headless || !record.sessionId) throw new Refusal(`${name} has no headless record to resume`);
  const program = adapterFor(record);
  const cwd = process.cwd();
  const launched = {
    ...asLaunched(name, record),
    companion: companionOf(program.id),
    posts: takesPosts(),
    cwd,
    project: mainOf(cwd) || process.env.RISA_MAIN,
  };
  // Its program's own ids where it says them (RISA-3012), else the record's.
  const kept = (fields: { pid: number; started: string } & Record<string, unknown>) => ({
    pid: fields.pid,
    started: fields.started,
    sessionId: fields.sessionId ?? record.sessionId,
    // The env's id: a record from before launchId's had its launch's id as sessionId.
    launchId: record.launchId ?? record.sessionId,
    bgId: fields.bgId ?? record.bgId,
    configDir: record.configDir ?? fields.configDir,
    settingsFile: record.settingsFile,
    // Unsaid (a live session's input, a program with none), the record's stays.
    chat: fields.chat,
    openedWith: promptMark(prompt),
  });
  // Live by its pid, or under the one its program's service moved it to (RISA-3329).
  const now = liveState(record);
  if (now.state === "live") {
    if (!program.can.liveInput) throw new Refusal(`${name} is live (pid ${now.pid}): attach`);
    // Said just before it has the prompt: whoever found it idle judged it before this, though this start dies here
    // (RISA-5882). A send that fails sooner gave it nothing, and it stays the session judged (RISA-5993).
    program.send(launched, prompt, () => {
      if (
        !writeRecord(
          defaultDir(),
          name,
          { opened: true, openedWith: promptMark(prompt) },
          { ifPid: record.pid },
        )
      )
        throw new Refusal(`${name}'s record is another session's by now`);
    });
    // Input only: no reopen, and the command it runs is the record's (session.sh writes these first).
    // Its marks too: session.sh clears rotating, lander, removing and bye before these, and the
    // flows that set them still run on this session (RISA-4157).
    return {
      ...kept({ pid: record.pid, started: String(record.started ?? "") }),
      reopened: record.reopened ?? "",
      command: record.command ?? "",
      rotating: record.rotating ?? "",
      // The old stamp, so a reopen never renews the rotation's grace (RISA-4271).
      rotatingAt: record.rotatingAt ?? "",
      lander: record.lander ?? "",
      removing: record.removing ?? "",
      bye: record.bye ?? "",
    };
  }
  // With no service to refuse it, a second process on one conversation is worse than none started.
  if (now.state === "unknown" && !program.can.hosted)
    throw new Refusal(`${name}: can't tell whether it is live: ${now.cause}`);
  // What it may do and runs with is worked out anew, as at a launch: its last may be an older release's (RISA-6394).
  // A program with a service of its own keeps its sessions' options there.
  const anew = program.can.hosted
    ? undefined
    : launchOf({
        name,
        kind: String(record.kind ?? ""),
        role: record.role,
        interactive: record.interactive === true || record.interactive === "true",
        builder,
        cli: program.id,
        background: true,
        words: program.words([prompt]),
        display: name,
        launchId: String(record.launchId ?? record.sessionId),
        sessions: defaultDir(),
        main: mainOf(cwd),
        cwd,
        env: process.env,
        goesOn: true,
      });
  const fields = program.resume(launched, prompt, anew);
  // The one it had may have gone with its former process.
  if (fields.chat)
    try {
      reserveRun(
        { sessions: defaultDir(), name, launch: record.launchId ?? record.sessionId },
        { program: program.id },
      );
    } catch (e) {
      // fallback: the session runs by now and must have its record; its own first event makes the file (bindRun)
      console.error(`${name}'s chat isn't made yet: ${e instanceof Error ? e.message : String(e)}`);
    }
  const woken = kept(fields);
  if (record.kind === "inbox" && program.can.hosted) keepInboxJob(defaultDir(), name, woken, fields.guessed);
  return woken;
}

/**
 * The config folders `claude stop <bgId>` tries for a Claude record (RISA-4382): the record's,
 * then each of the machine's accounts', then Claude Code's default; each once. A job runs under
 * one daemon, its config folder's: a record naming another (a session started under another
 * account, RISA-4379) failed its stop, and the signal after it had the job host resume the
 * conversation beside its successor. Pure.
 */
export function stopDirs(recordDir: string | undefined, accountDirs: string[], home: string): string[] {
  return [...new Set([recordDir || home, ...accountDirs, home].filter(Boolean))];
}

/** The folder of the account nothing names, of those a machine lists. */
export const defaultHome = () => accountsProgram().account.home({});

/** The machine config's account folders (`~/…` under HOME); none without a machine config (or one that doesn't read). */
export function accountDirs(): string[] {
  try {
    const home = dirname(defaultHome());
    return accountsOf(loadMachineConfig()).map((a) =>
      a.dir.startsWith("~/") ? join(home, a.dir.slice(2)) : a.dir,
    );
  } catch {
    return []; // fallback: the record's folder and the default are still tried
  }
}

/** STOP of RECORD's job by its own id under each of DIRS until one stops it: the first ok, else the record's folder's answer. */
export function stopAnywhere(
  record: RunnerRecord,
  stop: (record: RunnerRecord) => Stopped,
  dirs: string[],
): Stopped {
  let first: Stopped | null = null;
  for (const dir of dirs) {
    const r = stop({ ...record, configDir: dir });
    if (r.ok) return r;
    first ??= r;
  }
  return first ?? stop(record);
}

/** The record of a headless session NAME (by its service's id for it, else, with no service, its pid), or a refusal. */
function headlessRecord(name: string, seen = readRecord(defaultDir(), name)): Record<string, any> {
  const record = seen as Record<string, any> | null;
  if (!record?.headless || !(adapterFor(record).can.hosted ? record.bgId : record.pid))
    throw new Refusal(`${name} has no headless record`);
  return record;
}

/** The record of NAME given as JSON, for one that is gone. */
function givenRecord(name: string, [text, ...more]: string[]): SessionRecord {
  try {
    const record = JSON.parse(text ?? "");
    if (!more.length && record && typeof record === "object" && !Array.isArray(record)) return record;
  } catch {
    // fallback: refused below, as one that is no record
  }
  throw new Refusal(`stop ${name} --as: not a record's JSON`);
}

/** Whether RECORD's own process, NAME's session, runs; a refusal where that can't be read, never a no. */
function runsStill(name: string, record: SessionRecord, said = ""): boolean {
  const p = processProbe(record.pid ?? 0);
  if (p.state === "unknown") throw new Refusal(`couldn't stop ${name}: ${said}its process: ${p.cause}`);
  return p.state === "running" && isLive(record, p.proc);
}

/** Stops nothing: NAME's record is another process's than the one meant, or was taken while it was looked at. */
class Taken extends Refusal {}
/** Whether this run has asked a program to stop its session: until then a failure leaves it untouched (exit 5). */
let asked = false;
/** PROGRAM's own stop of RECORD's session. */
function ask(program: ReturnType<typeof adapterFor>, record: RunnerRecord): Stopped {
  asked = true;
  return program.stop(record);
}

/**
 * NAME's record and whether its session runs, ONLY its process where given, both still so once the look, about a
 * second on a hosted one, is over: its service or a fresh launch may have taken the record meanwhile, and a stop by
 * its job's id would end what runs now. One look, never a second at what took it: a change is Taken, and what can't
 * be read, its record too, a refusal with its cause.
 */
function steadyLook(name: string, only?: string): { seen: SessionRecord | null; now: LiveState } {
  const nothing = "nothing was stopped";
  const cause = (why: string) => new Refusal(`whether ${name} runs can't be told (${why}); ${nothing}`);
  // An unreadable record is never an absent one, which reads as a session that is gone.
  const read = () => {
    try {
      return readRecordStrict(defaultDir(), name);
    } catch (e) {
      throw cause(`its record: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const seen = read();
  if (only && seen && processIdOf(seen) !== only)
    throw new Taken(`${name} is another process's now, not ${only}'s; ${nothing}`);
  const now = liveState(seen);
  if (now.state === "unknown") throw cause(now.cause);
  const after = read();
  if (!sameProcess(after, seen))
    throw new Taken(`${name} was taken by another process during the look at it; ${nothing}`);
  if (now.state === "dead") return { seen, now };
  const p = processProbe(now.pid);
  if (p.state === "unknown") throw cause(p.cause);
  if (p.state === "gone") throw new Taken(`${name}'s process went during the look at it; ${nothing}`);
  return { seen, now };
}

type Judged = { pid: number; startedMs: number };
/**
 * Whether an account's service lists NAME's job, LISTED its answer just now, as JUDGED, the process it was found idle
 * as. Refuses where the job runs as another or that one is gone: what runs by now was judged by nobody.
 */
function stillJudged(name: string, listed: RunnerState, judged: Judged): boolean {
  if (listed.state === "unknown") throw new Refusal(`whether ${name} runs can't be told (${listed.cause})`);
  const p = processProbe(judged.pid);
  if (p.state === "unknown") throw new Refusal(`whether ${name} runs can't be told (${p.cause})`);
  if (p.state === "gone" || p.proc.startedMs - judged.startedMs > START_ROUNDING_MS)
    throw new Taken(`${name}'s process ${judged.pid} went before its stop`);
  if (listed.state === "gone") return false;
  if (listed.listed !== undefined && listed.listed !== judged.pid)
    throw new Taken(`${name}'s job runs as pid ${listed.listed} by now, not ${judged.pid}`);
  return true;
}

/** How long a signalled process has to go, before a kill and after it. */
const GONE_MS = 5_000;

/**
 * Stops NAME's session, RECORD's, which its program's service runs: by the job's own id, under every config folder
 * it may run under, before any signal, as the service resumes a signalled one (RISA-4382). Returns only once it is
 * stopped or known dead; else it refuses.
 */
function stopHosted(name: string, record: SessionRecord & RunnerRecord, judged?: Judged) {
  const program = adapterFor(record);
  const r = stopAnywhere(
    record,
    (rec) => {
      if (!judged) return ask(program, rec);
      // Not this account's job, so not its to stop.
      if (!stillJudged(name, program.state(rec, { held: true, fresh: true }), judged))
        return { ok: false, said: "its account lists no such job" };
      return ask(program, rec);
    },
    stopDirs(record.configDir, accountDirs(), defaultHome()),
  );
  if (r.ok) return;
  // No signal to one only judged idle: its service may run the session on elsewhere by now.
  if (judged) throw new Refusal(`couldn't stop ${name}: ${r.said}; it was left as it is`);
  // A husk (RISA-3458): the daemon has dropped the session, its pid kept by a child it left.
  const husk = runsStill(name, record, `${r.said}; `);
  let runs = husk;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (!runs) break;
    const left = terminateTree(record.pid as number, undefined, signal, process.pid);
    if (left) throw new Refusal(`couldn't stop ${name}: ${r.said}; ${left}`);
    const until = Date.now() + GONE_MS;
    while ((runs = runsStill(name, record, `${r.said}; `)) && Date.now() < until) sleep(100);
  }
  if (runs) throw new Refusal(`couldn't stop ${name}: ${r.said}; its process ${record.pid} outlived a kill`);
  // It may run on under a pid its service moved it to.
  const now = liveState(record);
  if (now.state === "live")
    throw new Refusal(`couldn't stop ${name}: ${r.said}; it still runs as pid ${now.pid}`);
  // Its own process ended here is its end, as far as can be known (RISA-3458): a service that answers nothing, its
  // stop failed too, would else keep every session it ran from ever ending.
  if (now.state === "unknown" && husk)
    console.error(`headless: ${name}'s process was ended; its service can't say it is gone (${now.cause})`);
  else if (now.state === "unknown")
    throw new Refusal(`couldn't stop ${name}: ${r.said}; whether it runs can't be told (${now.cause})`);
}

/**
 * The end of NAME's session, known dead, on its RECORD: an endless one is probed by every later reader (RISA-3500).
 * Only on that very record: a fresh session's may have replaced it (RISA-3511). A failed write is a warning, as the
 * session has ended all the same.
 */
function recordEnd(name: string, record: SessionRecord | null) {
  if (!record?.pid || record.ended) return;
  try {
    writeRecord(defaultDir(), name, { ended: new Date().toISOString() }, { ifPid: record.pid });
  } catch (e) {
    console.error(`warning: couldn't record ${name}'s end: ${e instanceof Error ? e.message : String(e)}`);
  }
}

if (isMain(import.meta.url)) {
  const [cmd, name, ...rest] = process.argv.slice(2);
  const usage =
    "usage: headless.ts launch <name> <kind> --display <d> [--role <r>] [--interactive true|false] [--builder true] [--cli <program>] -- <its words…> | launch <name> --resume [--builder true] -- <prompt> | stop <name> [--if-live] [<process> [<pid> [--judged]]] | stop <name> --as <record> | attach-line <name>";
  try {
    if (!name) throw new Refusal(usage);
    if (cmd === "launch") {
      const dash = rest.indexOf("--");
      const opts = dash < 0 ? rest : rest.slice(0, dash);
      const claudeArgs = dash < 0 ? [] : rest.slice(dash + 1);
      let fields: Record<string, unknown>;
      if (!isSessionName(name)) throw new Error(`not a session name: ${name}`);
      const refusal = liveDirRefusal(defaultDir());
      if (refusal) throw new Error(refusal);
      const held = <T>(run: () => T) => whileLaunching(defaultDir(), name, process.cwd(), run);
      const builds = opts.length === 3 && opts[1] === "--builder" && opts[2] === "true";
      if (opts[0] === "--resume" && (opts.length === 1 || builds))
        fields = held(() => resume(name, claudeArgs, builds));
      else {
        const [kind = "", ...flags] = opts;
        const given = Object.fromEntries(
          flags.flatMap((f: string, i: number) => (i % 2 ? [] : [[f, flags[i + 1] ?? ""]])),
        ) as Record<string, string>;
        const {
          "--display": display,
          "--role": role,
          "--interactive": mark,
          "--builder": mayBuild,
          "--cli": cli,
          ...unknown
        } = given;
        if (!kind || !display || cli === "" || Object.keys(unknown).length) throw new Refusal(usage);
        fields = held(() =>
          launch(
            name,
            kind,
            { display, role, interactive: mark === "true", builder: mayBuild === "true", cli },
            claudeArgs,
          ),
        );
      }
      for (const [k, v] of Object.entries(fields))
        if (v !== undefined && v !== null) console.log(`${k}=${v}`);
    } else if (cmd === "stop") {
      const ifLive = rest[0] === "--if-live";
      const given = rest[0] === "--as" ? givenRecord(name, rest.slice(1)) : null;
      const judged = !given && rest.at(-1) === "--judged";
      const [only, pid, ...more] = given ? [] : rest.slice(ifLive ? 1 : 0, judged ? -1 : undefined);
      if (more.length || only?.startsWith("--") || (judged && !pid)) throw new Refusal(usage);
      const { seen, now } =
        ifLive || pid ? steadyLook(name, only) : { seen: given ?? readRecord(defaultDir(), name), now: null };
      if (ifLive && now?.state === "dead") {
        if (!judged) recordEnd(name, seen);
        process.exit(4);
      }
      if (judged && now?.state === "live" && now.moved)
        throw new Taken(`${name}'s job runs as pid ${now.moved} by now, not ${pid}; nothing was stopped`);
      const record = headlessRecord(name, seen);
      if ((only && processIdOf(record) !== only) || (pid && now?.state === "live" && now.pid !== Number(pid)))
        throw new Taken(`${name} is another process's now, not ${only}'s; nothing was stopped`);
      if (ifLive) console.log(`Ending ${name} (headless, through claude stop).`);
      const program = adapterFor(record);
      if (!program.can.hosted) {
        // No service of the program's: the session is its own process tree, judged by its pid and start.
        if (runsStill(name, record)) {
          const r = ask(program, asLaunched(name, record));
          if (!r.ok) throw new Refusal(`couldn't stop ${name}: ${r.said}`);
          // Stopped, but by the signal: why its own stop didn't do it.
          if (r.said) console.error(`headless: ${name}: ${r.said}`);
        }
        if (!given && !judged) recordEnd(name, record);
        console.log(`stopped ${name} (${program.id} ${record.sessionId ?? record.pid})`);
      } else {
        stopHosted(name, record, judged && now?.state === "live" ? now : undefined);
        if (!given && !judged) recordEnd(name, record);
        console.log(`stopped ${name} (${record.bgId})`);
      }
    } else if (cmd === "attach-line") {
      const record = headlessRecord(name);
      const program = adapterFor(record);
      const line = program.attachLine(record);
      if (line === null)
        throw new Refusal(`${name} is a ${program.label} session: there is nothing to attach to`);
      console.log(line);
    } else throw new Refusal(usage);
  } catch (e) {
    console.error(`headless: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = e instanceof Taken ? 3 : cmd === "stop" && !asked ? 5 : 1;
  }
}
