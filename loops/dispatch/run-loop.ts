// The dispatcher as it runs (cut from main.ts, RISA-5075): its lock taken, its start recorded, a tick every so
// often until it is told to stop, every way out marked in the state, and its own new code started in its place.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pinWarningAt } from "../fleet/door.ts";
import { firstLine } from "../shared/first-line.ts";
import { toolCmd } from "../config/config.ts";
import type { Asked } from "./args.ts";
import { nowOf } from "./cadence.ts";
import { HERE, followsLink, linkedRoot, staleness } from "./code-stamp.ts";
import type { Handed } from "./handed.ts";
import { clearKeepStops } from "./keep-alive.ts";
import { CODE_AT_START, OWN_ROOT } from "./launch-bin.ts";
import { releaseLock, takeLock } from "./lock.ts";
import { stamp } from "./log.ts";
import { hubOutage, runLoop, setOnEnd, sleepWake } from "./loop.ts";
import { dropIntent, keepIntent, signalIntent } from "./marks.ts";
import { refreshHome } from "./project-load.ts";
import { dropSettled, settle, stopAskedOf } from "./restart-left.ts";
import type { Log } from "./settings.ts";
import { alreadyRunning, runningLine, startHead, startLines } from "./start-lines.ts";
import type { Came } from "./start-lines.ts";
import { readState, updateState } from "./state.ts";
import type { DispatchState, StopRequest, pathsOf } from "./state.ts";
import { tick } from "./tick.ts";
import { realWatcher, stopWatcher } from "./watcher.ts";

type Paths = ReturnType<typeof pathsOf>;
type Run = Pick<Asked, "every" | "once" | "json" | "service" | "reexec" | "restarted">;
type How = { line?: string | null; release?: boolean; by?: string; crashed?: boolean };
/** Marks this dispatcher's end, once: WHY, its log line, and whether its lock goes. */
type MarkEnd = (why: string, how?: How) => void;
type Staleness = ReturnType<typeof staleness>;

/** Takes the lock, or ends this process: another holds it, or a service's start finds a deliberate stop. */
function holdLock(p: Paths, o: Run, before: DispatchState, log: Log) {
  // A start by the service honours a deliberate stop: --stop keeps it down, a reboot
  // included, until --restart clears the mark; a stray signal's or a crash's mark doesn't.
  if (o.service && o.reexec === null && before.stopped?.by === "--stop") {
    log(
      ["service start: stopped on purpose by --stop: the service stays down until dispatch --restart"],
      nowOf(),
    );
    process.exit(0);
  }
  const lock = takeLock(p.lock);
  if (lock.ok) return;
  if (o.service) {
    // An exit 0, so a loose dispatcher someone started never sets off the service's restarts.
    log([`service start: a dispatcher is already running (pid ${lock.pid}); this one exits`], nowOf());
    process.exit(0);
  }
  console.error(alreadyRunning(lock.pid));
  process.exit(1);
}

/**
 * Every way out logs why and marks the state stopped (RISA-1037), once: a gone pid
 * with no mark is then a crash or a SIGKILL.
 */
function endMarker(p: Paths, log: Log): { markEnd: MarkEnd; hasEnded: () => boolean } {
  let ended = false;
  const markEnd: MarkEnd = (
    why,
    { line = `stopped (${why})`, release = true, by = "", crashed = false } = {},
  ) => {
    if (ended) return;
    ended = true;
    const now = nowOf();
    try {
      if (line) log([line], now);
    } catch {
      // fallback: no log: the mark still says why
    }
    try {
      updateState(p.state, (s) => {
        s.stopped = {
          pid: process.pid,
          stoppedAt: stamp(now),
          why,
          ...(by ? { by } : {}),
          ...(crashed ? { crashed } : {}),
        };
        s.stopRequest = null;
      });
    } catch {
      // fallback: an unwritable state: the log line says why
    }
    if (release) releaseLock(p.lock);
  };
  return { markEnd, hasEnded: () => ended };
}

/** The restart REQ asks for, if its caller left it to this process; else null, and the caller starts the next one. */
function leftTo(p: Paths, req: StopRequest | null | undefined) {
  if (!req?.id) return null;
  try {
    const settled = settle(p.loops, req.id, { by: "ending" });
    return settled.by === "left" ? settled : null;
  } catch (e) {
    console.error(`${toolCmd.prd}: couldn't settle who starts the next dispatcher: ${firstLine(e)}`);
    return null;
  }
}

/** The signals, the uncaught errors and the exit of this process, each marked. AGAIN starts it anew in its own place. */
function onEnds(
  p: Paths,
  once: boolean,
  { markEnd, hasEnded }: ReturnType<typeof endMarker>,
  again: (every: number | null) => void,
) {
  const stop = (sig: string) => {
    if (hasEnded()) return;
    // Its own file first: a heartbeat's write may have taken it out of the state (restart-left.ts).
    const req = stopAskedOf(process.pid, p.loops, readState(p.state));
    const by = req?.by ?? "";
    // A signal no stop request sent keeps the intent to reopen, so the watchdog's next
    // tick recovers it (RISA-3416), and so does a --restart's, so a successor that never
    // starts is reopened (RISA-4204); any other deliberate stop keeps none and drops one an
    // earlier stray signal left, so the watchdog doesn't reopen what was stopped on purpose.
    const intent = once ? null : signalIntent(sig, by, nowOf());
    if (!once)
      try {
        if (intent) keepIntent(p.main, intent);
        else dropIntent(p.main);
      } catch (e) {
        console.error(
          `${toolCmd.prd}: couldn't ${intent ? "keep" : "drop"} the dispatcher's intent to reopen: ${firstLine(e)}`,
        );
      }
    // The --restart may have given up waiting for this tick, and then no other start is coming (RISA-5585). The
    // intent kept above stands for one that fails.
    const left = !once && sig === "SIGTERM" && by === "--restart" ? leftTo(p, req) : null;
    if (left) return again(left.every);
    markEnd(sig, { line: `stopped (${sig})${by ? ` by ${by}` : ""}`, by });
    process.exit(0);
  };
  const crash = (what: string, e: unknown) => {
    console.error(e instanceof Error ? (e.stack ?? firstLine(e)) : e);
    markEnd(`${what}: ${firstLine(e)}`, { crashed: !once });
    process.exit(1);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGHUP", () => stop("SIGHUP"));
  process.on("uncaughtException", (e: unknown) => crash("uncaught exception", e));
  process.on("unhandledRejection", (e: unknown) => crash("unhandled rejection", e));
  process.on("exit", (code: number) => {
    if (!once) markEnd(`exit ${code}`);
    releaseLock(p.lock);
  });
}

/** Records this start in the state and the log, prints it, and stops a watcher left on the old code. */
function recordStart(p: Paths, o: Run, came: Came, follows: boolean, log: Log) {
  dropSettled(p.loops);
  // A start begins again after "stop keeping it alive" (a re-exec or a --restart is no start).
  updateState(p.state, (s) => {
    if (s.keepAlive && !came.reexeced && came.restarted === null) s.keepAlive = clearKeepStops(s.keepAlive);
    s.stopped = null;
    s.restartedFrom = null;
    s.stopRequest = null;
    delete s.busy; // a killed dispatcher's: no command of this one's
    s.code = {
      hash: CODE_AT_START,
      pid: process.pid,
      at: stamp(nowOf()),
      root: OWN_ROOT,
      follows,
      every: o.every,
      startsAgain: true,
    };
  });
  const pin = pinWarningAt(OWN_ROOT);
  log(startLines(startHead(came, CODE_AT_START, process.pid, o.every), pin), nowOf());
  // A live watcher runs the old code: stopped, the next tick starts it on this one.
  const stopped = stopWatcher(p);
  if (stopped)
    log([`messages: stopped the watcher (pid ${stopped}): the next tick starts it on this code`], nowOf());
  if (pin) console.log(pin);
  console.log(runningLine(came, CODE_AT_START, process.pid, o.every));
}

/** Another took the lock (or it was removed): this one ends rather than tick beside it. */
function endUnlessHeld(p: Paths, markEnd: MarkEnd, log: Log) {
  let held = null;
  try {
    held = readFileSync(p.lock, "utf8").trim();
  } catch (e) {
    // fallback: removed; markEnd below says so
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      log([`main: the lock file couldn't be read: ${e instanceof Error ? e.message : String(e)}`], nowOf());
  }
  if (held === String(process.pid)) return;
  markEnd(`lost its lock (${held ? `it names pid ${held}` : "the lock file is gone"})`, { release: false });
  process.exit(1);
}

/** Ticks until told to stop, or once; how the loop ended, and the code it compared last. */
async function ticks(
  p: Paths,
  o: Run,
  { follows, markEnd, log, handed }: { follows: boolean; markEnd: MarkEnd; log: Log; handed: Handed },
) {
  let last = "";
  let check: Staleness | null = null;
  const wake = sleepWake(p);
  const hub = hubOutage((l) => console.log(`${stamp(nowOf())} ${l}`));
  const end = await runLoop({
    onError: hub.onError,
    every: o.every,
    once: o.once,
    woken: wake.woken,
    started: CODE_AT_START,
    current: () => (check = staleness({ started: CODE_AT_START, own: OWN_ROOT, follows })).hash,
    step: async () => {
      endUnlessHeld(p, markEnd, log);
      // The home gate as the config is now (a stat; read again only when it changed).
      const home = await refreshHome();
      const now = nowOf();
      const quiet: string[] = [];
      wake.ticking();
      const t = tick(p, {
        say: (l) => quiet.push(l),
        every: o.every,
        handed,
        home,
        watcher: o.once ? null : realWatcher,
      });
      wake.ticked(t.mail ?? []);
      const text = t.lines.join("\n");
      if (o.once || t.acted || text !== last) {
        log(t.lines, now);
        if (o.json) console.log(JSON.stringify(t.summary ?? null));
        else console.log(`${stamp(now)} ${quiet.join("\n")}`);
      }
      last = text;
      hub.clear();
    },
  });
  return { end, check: check as Staleness | null };
}

/** ARGV without FLAG and its value. */
const without = (argv: string[], flag: string) => argv.filter((a, i) => a !== flag && argv[i - 1] !== flag);

/** Starts the tool's code as it is now in this process's place, FROM the code it ran, saying WHY: the same pid keeps the lock and the tab. EVERY: another period than this one's. */
function reexec(
  p: Paths,
  {
    from,
    to,
    script,
    every = null,
    why = `the tool's code changed (${from} -> ${to})`,
  }: { from?: string | null; to?: string | null; script?: string; every?: number | null; why?: string },
  markEnd: MarkEnd,
  log: Log,
) {
  log([`re-exec: ${why}; restarting between ticks on ${script}`], nowOf());
  const own = script ?? join(HERE, "dispatch.mjs");
  console.log(`${stamp(nowOf())} re-exec: code ${to} in ${dirname(dirname(own))} (was ${from})`);
  const kept = without(process.argv.slice(2), "--reexec");
  const words = every === null ? kept : [...without(kept, "--every"), "--every", String(every)];
  const args = [...process.execArgv, own, ...words, "--reexec", from ?? "-"];
  const env = process.env;
  // The re-exec's line is above; the new code's start clears the mark.
  markEnd(`re-exec onto code ${to}`, { line: null, release: false });
  // At once, not first by the new code as it starts: whoever is stopping the old start then lets this one be (stopPid).
  try {
    updateState(p.state, (s) => void (s.started = { pid: process.pid, at: stamp(nowOf()) }));
  } catch (e) {
    console.error(`${toolCmd.prd}: couldn't mark the new start: ${firstLine(e)}`);
  }
  // takeLock takes its own pid's back.
  if (typeof process.execve === "function")
    process.execve(process.execPath, [process.execPath, ...args], env);
  releaseLock(p.lock);
  const r = spawnSync(process.execPath, args, { stdio: "inherit", env });
  process.exit(r.status ?? 1);
}

/** Runs the dispatcher of P's project as O asks, until it ends. */
export async function runDispatcher(p: Paths, o: Run, log: Log, handed: Handed) {
  const before = readState(p.state);
  holdLock(p, o, before, log);
  // At once, before anything it may wait on: until then its lock stands beside the last one's tick (RISA-5522).
  updateState(p.state, (s) => void (s.started = { pid: process.pid, at: stamp(nowOf()) }));
  const marker = endMarker(p, log);
  setOnEnd(marker.markEnd);
  // Whether it follows the `risa` link (a release install) or its own checkout, as the link stood at its start.
  const follows = !o.once && followsLink(OWN_ROOT, linkedRoot());
  onEnds(p, o.once, marker, (every) => {
    const { hash, script } = staleness({ started: CODE_AT_START, own: OWN_ROOT, follows });
    const why = "a --restart stopped waiting for this one's tick to end";
    reexec(p, { from: CODE_AT_START, to: hash, script, every, why }, marker.markEnd, log);
  });
  // A start by the service after a --restart through it: the stopped one's pid, as --restarted.
  const restarted = o.restarted ?? (o.service && before.restartedFrom ? String(before.restartedFrom) : null);
  if (!o.once) recordStart(p, o, { reexeced: o.reexec, restarted }, follows, log);
  const { end, check } = await ticks(p, o, { follows, markEnd: marker.markEnd, log, handed });
  if (end.stale) reexec(p, { from: end.from, to: end.to, script: check?.script }, marker.markEnd, log);
  releaseLock(p.lock);
}
