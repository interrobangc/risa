// `risa session`, as its front (commands/session-front.ts) runs it: named backlog sessions on request.
// A session can't open one from its own shell, so it files a request and the dispatcher's next tick opens it.
//
//   session start                 what this session reads first (start-reading.ts)
//   session request backlog|researcher|task <name> [--brief <file>] [--model <m>]
//   session requests [--json]     pending ones, then those settled in the last day
//   session wait <rN> [--timeout s]   until the start watch confirms the request's
//                                 session (exit 0), refused, failed or cancelled (1), or the timeout (2)
//   session cancel <rN> [--why <text>]   withdraws a pending request not yet being opened (RISA-3766)
//
// A task whose brief names a plan edit (`Plan edit: <topic> slice <n>, <Field>: <value>`, or `… adds:
// <text>`) that the topic's plan already holds is not filed: one line says so (request-plan-edit.ts).
import { oneLine } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { oursAbove } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { connectFailure } from "../store/hub-db.ts";
import { recordLive } from "./liveness.ts";
import { recordOfClaude } from "./record-target.ts";
import { readRecord, readRecords } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { cancelRequest, waitOutcome } from "./request-decision.ts";
import { RequestError } from "./request-error.ts";
import { fileRequest } from "./request-plan-edit.ts";
import type { PlanReader } from "./request-plan-edit.ts";
import {
  KEEP_SETTLED_MS,
  NAME_RULE,
  ROLES,
  readAllRequests,
  readRequest,
  validName,
} from "./request-store.ts";
import type { SessionRequest } from "./request-store.ts";
import { listLine } from "./request-text.ts";
import { briefProblem } from "./rotate-facts.ts";
import { sessionStart } from "./start-reading.ts";

/** How often `session wait` reads the request and its session's record. */
const WAIT_POLL_MS = 1000;

const USAGE = `usage: ${toolCmd.prd} session start | ${toolCmd.prd} session request backlog|researcher|task <name> [--brief <file>] [--model <m>] | ${toolCmd.prd} session requests [--json] | ${toolCmd.prd} session wait <rN> [--timeout s] | ${toolCmd.prd} session cancel <rN> [--why <text>]`;

/**
 * Whether E, or an error it wraps (RequestsDown's cause), is a lost or refused hub connection:
 * the hub client's HubDown naming a connect timeout, a refused or reset connect or a dropped
 * connection (hub-db.ts connectFailure; the client wraps the driver's lost connection so).
 * A query error is not.
 */
export function droppedHub(e: unknown) {
  for (let x: any = e, depth = 0; x && depth < 5; x = x.cause, depth++) if (connectFailure(x)) return true;
  return false;
}

/** What `session wait`'s loop reads each poll: the request, its session's record and liveness. */
export type WaitRead = () => { request: SessionRequest | null; record: SessionRecord | null; live: boolean };

/**
 * `session wait`'s loop: READ each POLL ms until waitOutcome says, or END (ms since the epoch,
 * Infinity for none) passes ({ code: 2, line: "waiting" }). A read that fails to reach the hub
 * (droppedHub) is tried again on the same cadence, one LOG line per outage, until END
 * (RISA-4282); any other error ends the wait at once, thrown.
 */
export async function waitLoop(
  read: WaitRead,
  id: string,
  {
    end,
    poll = WAIT_POLL_MS,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms)),
    log = (line: string) => console.error(line),
  }: {
    end: number;
    poll?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    log?: (line: string) => void;
  },
): Promise<{ code: 0 | 1 | 2; line: string }> {
  let down = false;
  for (;;) {
    let got: ReturnType<WaitRead> | null = null;
    try {
      got = read();
    } catch (e) {
      if (!droppedHub(e)) throw e;
      if (!down)
        log(
          `session wait: the hub dropped the connection, retrying until the deadline (${oneLine(e instanceof Error ? e.message : String(e))})`,
        );
      down = true;
    }
    if (got) {
      down = false;
      if (!got.request) throw new RequestError(`no request ${id}`);
      const outcome = waitOutcome(got.request, got.record, got.live);
      if (outcome) return outcome;
    }
    if (now() >= end) return { code: 2, line: "waiting" };
    await sleep(Math.min(poll, Math.max(0, end - now())));
  }
}

/** `session wait <rN> [--timeout s]`: polls until waitOutcome says, or the timeout (exit 2, `waiting`). */
async function waitFor(dir: string, args: string[]) {
  const usage = `usage: ${toolCmd.prd} session wait <rN> [--timeout s]`;
  const [id, ...opts] = args;
  if (!id || !/^r\d+$/.test(id)) throw new RequestError(usage);
  let timeout = Infinity;
  if (opts.length) {
    if (opts.length !== 2 || opts[0] !== "--timeout" || !/^\d+$/.test(opts[1])) throw new RequestError(usage);
    timeout = Number(opts[1]) * 1000;
  }
  const sessionsDir = process.env.RISA_SESSIONS_DIR;
  if (!sessionsDir) throw new RequestError(`RISA_SESSIONS_DIR isn't set (run this through ${toolCmd.prd})`);
  const outcome = await waitLoop(
    () => {
      const request = readRequest(dir, id);
      const record =
        request && request.state === "opened" && !request.openingAt
          ? readRecord(sessionsDir, request.session)
          : null;
      return { request, record, live: Boolean(record?.pid && recordLive(record)) };
    },
    id,
    { end: Date.now() + timeout },
  );
  console.log(outcome.line);
  return outcome.code;
}

/** The live session record of the calling shell's ancestor claude, by name, or null. */
function callerName(sessionsDir: string | undefined) {
  if (!sessionsDir) return null;
  try {
    const table = processTable();
    const pid = oursAbove(process.pid, table, { background: true });
    if (!pid) return null;
    return recordOfClaude(pid, readRecords(sessionsDir), { args: table.get(pid)?.args ?? "" })?.name ?? null;
  } catch {
    // fallback: no live holder found (no Claude ancestor, no records) is the usual answer
    return null;
  }
}

/** `risa session ARGV`; PLANS is asked for the plans' reader when a task is filed. Throws a RequestError on a bad call. */
export async function sessionCommand(
  argv: string[],
  { plans }: { plans: () => PlanReader | Promise<PlanReader> },
) {
  const dir = process.env.RISA_REQUESTS_DIR;
  if (!dir) throw new RequestError(`RISA_REQUESTS_DIR isn't set (run this through ${toolCmd.prd})`);
  const [cmd, ...rest] = argv;
  if (cmd === "start") {
    if (rest.length) throw new RequestError(`usage: ${toolCmd.prd} session start`);
    process.exitCode = await sessionStart();
    return;
  }
  if (cmd === "wait") {
    process.exitCode = await waitFor(dir, rest);
    return;
  }
  if (cmd === "cancel") {
    const [id, ...opts] = rest;
    const usage = `usage: ${toolCmd.prd} session cancel <rN> [--why <text>]`;
    if (!id || !/^r\d+$/.test(id)) throw new RequestError(usage);
    if (opts.length && (opts.length !== 2 || opts[0] !== "--why" || !opts[1].trim()))
      throw new RequestError(usage);
    cancelRequest(dir, id, opts.length ? oneLine(opts[1]) : undefined);
    console.log(`${id} cancelled`);
    return;
  }
  if (cmd === "requests") {
    if (rest.length > 1 || (rest[0] && rest[0] !== "--json")) throw new RequestError(USAGE);
    const all = readAllRequests(dir);
    const now = Date.now();
    const shown = all.filter(
      (r) => r.state === "pending" || now - Date.parse(r.doneAt ?? "") <= KEEP_SETTLED_MS,
    );
    if (rest[0]) console.log(JSON.stringify(shown));
    else console.log(shown.length ? shown.map(listLine).join("\n") : "No session requests.");
    return;
  }
  if (cmd !== "request") throw new RequestError(USAGE);
  const [kind, name, ...opts] = rest;
  if (kind !== "backlog" && !ROLES.includes(kind as any))
    throw new RequestError(`only backlog, researcher and task sessions can be requested. ${USAGE}`);
  if (!name || name.startsWith("-")) throw new RequestError(USAGE);
  let brief = null;
  let model = null;
  for (let i = 0; i < opts.length; i++) {
    const value = opts[i + 1];
    if ((opts[i] !== "--brief" && opts[i] !== "--model") || !value) throw new RequestError(USAGE);
    if (opts[i] === "--brief") brief = value;
    else model = value;
    i++;
  }
  if (!validName(name)) throw new RequestError(NAME_RULE);
  if (brief) {
    const why = briefProblem(brief);
    if (why) throw new RequestError(why);
  }
  const role = kind === "backlog" ? null : kind;
  if (role === "task" && !brief) throw new RequestError("a task request needs its steps: --brief <file>");
  const filed = fileRequest(
    dir,
    { name, role, brief, model, from: callerName(process.env.RISA_SESSIONS_DIR) },
    role === "task" ? await plans() : undefined,
  );
  if ("held" in filed) {
    console.log(filed.held);
    return;
  }
  const r = filed.request;
  console.log(r.id);
  console.error(
    `Requested \`${r.remote}\`: the dispatcher's next tick opens it and posts the outcome (${toolCmd.prd} notices).`,
  );
}
