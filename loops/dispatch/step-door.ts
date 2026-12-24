// The door a step acts through (RISA-5075): the asks, the rotations, the coordinator's mailbox, the session
// requests and the dispatcher's own state. The real one is built here alone (stepDoor); a test hands a
// step's act a fake.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { createNotice, dismissAsk } from "../attention/door.ts";
import {
  applyWatch,
  CAPTAIN_SESSION,
  contextDirOf,
  markRequest,
  nextCaptain,
  releaseScript,
  settleRequest,
} from "../sessions/door.ts";
import type { watchDecision } from "../sessions/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { updateRecord } from "../shared/update-record.ts";
import { HELPER_SESSION, HERE, launchBin, launchHelper } from "./base.ts";
import { noPushWhy, pushLineOf } from "./facts.ts";
import { run } from "./run.ts";
import { updateState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import type { Say, StepFacts } from "./step.ts";
import { mailboxTell, tellCoordinator } from "./tell.ts";

/** What the start watch says of one request. */
export type WatchDue = ReturnType<typeof watchDecision>[number];
type Request = WatchDue["request"];

/** A question filed: its id, and the line to push, or why none is (`noPush`). */
export type Asked = { id: string; push: string | null; noPush: string };

/** Where one answers "why not", null is that it went well. */
export interface StepDoor {
  /** Files a question. RECOMMEND is taken on silence; without one it waits for its answer. */
  ask(q: {
    topic: string;
    text: string;
    session: string;
    options: string[];
    recommend?: string;
  }): Asked | { failed: string };
  report(r: { topic: string; text: string; session: string }): string | null;
  /** Dismisses question ID. */
  settle(id: string, now: number): void;
  /** Starts the helper that pushes LINE to the user's phone. */
  push(line: string): string | null;
  /** Rotates TOPIC's orchestrator, its script waited for; not MIDWAVE: at its end, which closes an idle standing topic. */
  rotate(r: { topic: string; midWave: boolean; reason: string }): string | null;
  /** Starts SESSION's end and a fresh one after it, not waited for. BRIEF: whether it takes its brief; unset: it has none. */
  rotateInto(r: { session: string; pid: number; reason: string; brief?: boolean }): string | null;
  /** Leaves the nudge in the session's size record, for its hook, while it is still over LIMIT. */
  nudge(r: { session: string; pid: number; limit: number; now: number }): void;
  /** Tells the coordinator's mailbox about a request it filed; returns whether it sent. */
  tell(request: Request, text: string, say: Say): boolean;
  /** Puts TEXT on the notice board; throws when it can't. */
  notice(text: string, now: number): void;
  /** Writes the watch's decisions; returns those written. */
  applyWatch(due: WatchDue[], now: number): WatchDue[];
  markRequest(id: string, fields: Parameters<typeof markRequest>[2]): void;
  settleRequest(id: string, fields: Parameters<typeof settleRequest>[2]): void;
  /** Changes the dispatcher's state in one write. */
  update(change: (state: DispatchState) => void): void;
}

/** A backlog session's brief, beside the SESSIONS folder. */
export const briefFileOf = (sessions: string, name: string) =>
  join(dirname(sessions), ".briefs", `${name}.md`);

/** Pushes a question just filed, or says why nothing is pushed. */
export function sayAsked(asked: Asked, door: Pick<StepDoor, "push">, say: Say) {
  if (asked.push === null) return say(`  ${HELPER_SESSION}: ${asked.noPush}`);
  const failed = door.push(asked.push);
  if (failed !== null) say(`  ${HELPER_SESSION} didn't start (ignored): ${failed}`);
}

type Ran = { ok: boolean; out: string; err: string };
const lastLine = (r: Ran) => (r.err || r.out).split("\n").pop() ?? "";
const whyNot = (r: Ran) => (r.ok ? null : lastLine(r));

/**
 * SCRIPT ARGS under bash, detached (offload-runner-0): its own process group, outliving the
 * tick, its output appended to LOG. A rotation ends the session it replaces and waits for its
 * end, longer than a tick's run may take, and needs no terminal. Ok once started; a missing
 * script or a log that can't be opened fails, said in err; a start that fails later is written
 * to LOG.
 */
function detach(
  script: string,
  args: string[],
  { cwd, env, log }: { cwd: string; env: NodeJS.ProcessEnv; log: string },
) {
  const failed = (err: string) => ({ ok: false, code: null, out: "", err });
  if (!existsSync(script)) return failed(`${script} is missing`);
  let fd: number;
  try {
    fd = openSync(log, "a");
  } catch (e) {
    return failed(`couldn't open ${log}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const child = spawn("bash", [script, ...args], { cwd, env, detached: true, stdio: ["ignore", fd, fd] });
    child.on("error", (e: Error) => appendFileSync(log, `bash ${script} didn't start: ${e.message}\n`));
    child.unref();
    return { ok: true, code: 0, out: `started (pid ${child.pid ?? "?"}, its output in ${log})`, err: "" };
  } finally {
    closeSync(fd);
  }
}

/** The questions, the reports and the pushes. */
function askDoor({ p, env }: StepFacts): Pick<StepDoor, "ask" | "report" | "settle" | "push"> {
  const askTool = (args: string[]) =>
    run("node", [join(HERE, "commands", "ask-front.ts"), "ask", ...args], {
      cwd: p.main,
      env: { ...env, RISA_ASKS_DIR: p.asks },
    });
  return {
    ask({ topic, text, session, options, recommend }) {
      const silence = recommend === undefined ? ["--waits"] : ["--recommend", recommend, "--defaults"];
      const given = options.flatMap((o) => ["--option", o]);
      const r = askTool(["--topic", topic, "--question", text, "--session", session, ...given, ...silence]);
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) return { failed: lastLine(r) };
      return { id, push: pushLineOf(r.out), noPush: noPushWhy(r.out) };
    },
    report: ({ topic, text, session }) =>
      whyNot(askTool(["--topic", topic, "--report", text, "--session", session])),
    settle: (id, now) => void dismissAsk(p.asks, id, { now }),
    push: (line) => whyNot(launchHelper({ main: p.main, sessions: p.sessions, line, env, run })),
  };
}

/** The rotations, and the nudge before one. */
function rotationDoor({ p, g, env }: StepFacts): Pick<StepDoor, "rotate" | "rotateInto" | "nudge"> {
  const script = (name: string) => releaseScript(launchBin({ main: p.main, env }), name);
  // A rotation may have ended the session, even one refused part way: later steps read ps again (RISA-3046).
  const rotated = (r: Ran) => {
    g.processes.stale();
    return whyNot(r);
  };
  return {
    rotate({ topic, midWave, reason }) {
      const mid = midWave ? ["--mid-wave"] : [];
      return rotated(run("bash", [script("rotate.sh"), topic, ...mid, "--reason", reason], { cwd: p.main }));
    },
    rotateInto({ session, pid, reason, brief }) {
      const file =
        brief === undefined ? [] : brief ? ["--brief", briefFileOf(p.sessions, session)] : ["--no-brief"];
      // The main backlog session comes back as a new captain: its Remote Control name.
      const captain = session === CAPTAIN_SESSION ? ["--captain", nextCaptain(p.sessions)] : [];
      return rotated(
        detach(script("rotate-into.sh"), [session, String(pid), "--reason", reason, ...file, ...captain], {
          cwd: p.main,
          env,
          log: join(p.loops, ".rotate-into.log"),
        }),
      );
    },
    nudge: ({ session, pid, limit, now }) =>
      void updateRecord(join(contextDirOf(p.sessions), `${session}.json`), (r) =>
        r?.pid === pid && r.size > limit && !r.nudgeAt ? { ...r, nudgeAt: new Date(now).toISOString() } : r,
      ),
  };
}

/** The door of the steps taken on FACTS. */
export function stepDoor(facts: StepFacts): StepDoor {
  const { p, env } = facts;
  return {
    ...askDoor(facts),
    ...rotationDoor(facts),
    tell: (request, text, say) => tellCoordinator(p, request, text, { tell: mailboxTell(p, env), out: say }),
    notice: (text, now) =>
      void createNotice(p.notices, { text, session: DISPATCH_SESSION, minutes: 360, now }),
    applyWatch: (due, now) => applyWatch(p.requests, due, now),
    markRequest: (id, fields) => void markRequest(p.requests, id, fields),
    settleRequest: (id, fields) => void settleRequest(p.requests, id, fields),
    update: (change) => void updateState(p.state, change),
  };
}
