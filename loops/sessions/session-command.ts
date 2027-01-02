// `risa session`, as its front (commands/session-front.ts) runs it: named backlog sessions on request.
// A session can't open one from its own shell, so it files a request and the dispatcher's next tick opens it.
//
//   session start                 what this session reads first (start-reading.ts)
//   session request backlog|researcher|lead|task <name> [--interactive] [--for <reason>] [--brief <file>] [--model <m>]
//                         [--effort <e>] [--here] [--now]
//                                 a backlog-kind session's goes to the coordinator (hand-over.ts), which opens it:
//                                 it is kept as `asked`, and a message brings the asker what came of it
//                                 a lead's (<name>: its area) is checked first and its brief kept (lead-request.ts)
//   session leads                 the open leads
//   session charter --from <file> --okayed "<words>"   a lead's own charter, saved and told (lead-charter.ts)
//   session close lead-<area> --by "<words>"   a lead ended for good, on the user's word (lead-close.ts)
//   session open <rN>             opens an asked one: the coordinator's, or the user's own terminal's
//   session requests [--json]     pending ones, then those settled in the last day
//   session wait <rN> [--timeout s]   until the start watch confirms the request's
//                                 session (exit 0), refused, failed or cancelled (1), or the timeout (2)
//   session cancel <rN> [--why <text>]   withdraws a pending request not yet being opened (RISA-3766)
//   session mark <session> --interactive | --unmark   an open session's mark, on the user's word (session-mark.ts)
//
// A task whose brief names a plan edit (`Plan edit: <topic> slice <n>, <Field>: <value>`, or `… adds:
// <text>`) that the topic's plan already holds is not filed: one line says so (request-plan-edit.ts).
import { oneLine } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { connectFailure } from "../store/hub-db.ts";
import { callerIdentity, sessionAbove } from "./caller-identity.ts";
import { COORDINATOR } from "./coordinator-live.ts";
import { handOverTo, nowRefusal, toCoordinator } from "./hand-over.ts";
import type { HandsOver, Send } from "./hand-over.ts";
import type { LeadGiven } from "./lead-charter.ts";
import { isLead } from "./lead-name.ts";
import { recordLive } from "./liveness.ts";
import { readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { cancelRequest, waitOutcome } from "./request-decision.ts";
import { RequestError } from "./request-error.ts";
import { fileRequest } from "./request-plan-edit.ts";
import type { PlanReader } from "./request-plan-edit.ts";
import {
  USAGE,
  KEEP_SETTLED_MS,
  NAME_RULE,
  REASONS,
  ROLES,
  openRequest,
  readAllRequests,
  readRequest,
  checkAsked,
  validName,
} from "./request-store.ts";
import type { SessionRequest } from "./request-store.ts";
import { listLine } from "./request-text.ts";
import { briefProblem } from "./rotate-facts.ts";
import { markSession, tellUnmarked } from "./session-mark.ts";
import type { Report } from "./session-mark.ts";
import { sessionStart } from "./start-reading.ts";

/** What a lead's words need, which load the hub and the private store. */
const leadRequests = () => import("./lead-request.ts");

/** How often `session wait` reads the request and its session's record. */
const WAIT_POLL_MS = 1000;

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

/**
 * `risa session ARGV`; PLANS is asked for the plans' reader when a task is filed, SEND for the
 * send when the coordinator is told, REPORT for the report filed where there is no hub, TOPICS for the names of
 * the project's topics when a lead is, CHAT for the project whose backlog chat a charter is told in. Throws a RequestError on a bad call.
 */
export async function sessionCommand(
  argv: string[],
  {
    plans,
    send,
    report,
    topics,
    chat,
  }: {
    plans: () => PlanReader | Promise<PlanReader>;
    send: () => Send | Promise<Send>;
    report: Report;
    topics: () => string[];
    chat: LeadGiven["chat"];
  },
) {
  const main = process.env.RISA_MAIN || process.cwd();
  const [cmd, ...rest] = argv;
  if (cmd === "mark") return markSession(rest, { main, env: process.env, send });
  if (cmd === "unmarked") return tellUnmarked(rest, { main, env: process.env, send, report });
  if (cmd === "charter")
    return (await import("./lead-charter.ts")).saveCharter(rest, { main, env: process.env, send, chat });
  if (cmd === "close")
    return (await import("./lead-close.ts")).closeByWord(rest, { main, env: process.env, send });
  const dir = process.env.RISA_REQUESTS_DIR;
  if (!dir) throw new RequestError(`RISA_REQUESTS_DIR isn't set (run this through ${toolCmd.prd})`);
  if (cmd === "start") {
    if (rest.length) throw new RequestError(`usage: ${toolCmd.prd} session start`);
    process.exitCode = await sessionStart();
    return;
  }
  if (cmd === "leads") {
    if (rest.length) throw new RequestError(`usage: ${toolCmd.prd} session leads`);
    console.log((await leadRequests()).listLeads({ main, env: process.env }));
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
    const r = cancelRequest(dir, id, opts.length ? oneLine(opts[1]) : undefined);
    // One the start watch was to open again has its row on the hub already.
    if (isLead(r)) (await leadRequests()).unopened(r, process.env);
    console.log(`${id} cancelled`);
    return;
  }
  if (cmd === "requests") {
    if (rest.length > 1 || (rest[0] && rest[0] !== "--json")) throw new RequestError(USAGE);
    const all = readAllRequests(dir);
    const now = Date.now();
    const shown = all.filter((r) => !r.doneAt || now - Date.parse(r.doneAt ?? "") <= KEEP_SETTLED_MS);
    if (rest[0]) console.log(JSON.stringify(shown));
    else console.log(shown.length ? shown.map(listLine).join("\n") : "No session requests.");
    return;
  }
  if (cmd === "open") return open(dir, rest);
  if (cmd !== "request") throw new RequestError(USAGE);
  const { now, ...asked } = requestOptions(rest);
  // A backlog-kind session's is the coordinator's to open: kept, and asked for.
  const to = handOverTo({ main, env: process.env });
  if (to?.live && now) throw new RequestError(nowRefusal("this session"));
  const byCoordinator = to && !now;
  const from = byCoordinator ? to.session : sessionAbove(process.env.RISA_SESSIONS_DIR);
  if (isLead(asked)) {
    const { prepareLead } = await leadRequests();
    prepareLead({ area: asked.name, brief: asked.brief, from }, { main, env: process.env, topics });
    // Its brief is in its record now, which it reads first.
    asked.brief = null;
  }
  const filed = fileRequest(
    dir,
    {
      ...asked,
      from,
      asked: !!byCoordinator,
    },
    asked.role === "task" ? await plans() : undefined,
  );
  if ("held" in filed) {
    console.log(filed.held);
    return;
  }
  const r = filed.request;
  if (byCoordinator) return askCoordinator(dir, r, to, main, await send());
  console.log(r.id);
  console.error(
    `Requested \`${r.remote}\`${unmarkedNote(r)}: the dispatcher's next tick opens it and posts the outcome (${toolCmd.prd} notices).`,
  );
}

/** The words of `session request` after it, checked. */
function requestOptions([kind, name, ...opts]: string[]) {
  if (kind !== "backlog" && !ROLES.includes(kind as any))
    throw new RequestError(`only backlog, researcher, lead and task sessions can be requested. ${USAGE}`);
  if (!name || name.startsWith("-")) throw new RequestError(USAGE);
  const given: Record<string, string> = {};
  let interactive = false;
  let now = false;
  let here = false;
  for (let i = 0; i < opts.length; i++) {
    if (opts[i] === "--interactive") interactive = true;
    else if (opts[i] === "--now") now = true;
    else if (opts[i] === "--here") here = true;
    else {
      const [flag, value] = [opts[i] ?? "", opts[++i]];
      if (!["--brief", "--model", "--effort", "--for"].includes(flag) || !value)
        throw new RequestError(USAGE);
      given[flag] = value;
    }
  }
  const { "--brief": brief = null, "--model": model = null, "--for": reason = null } = given;
  const { "--effort": effort = null } = given;
  if (!validName(name)) throw new RequestError(NAME_RULE);
  if (brief) {
    const why = briefProblem(brief);
    if (why) throw new RequestError(why);
  }
  const role = kind === "backlog" ? null : kind;
  // Before the brief is read for a plan edit already made, which files nothing.
  checkAsked({ role, brief, interactive, reason, model, effort, here });
  if (!role && !reason)
    throw new RequestError(
      `an extra backlog session says what it is for: --for ${REASONS.join("|")}. Research, or anything else, is a researcher's: ${toolCmd.prd} session request researcher ${name}`,
    );
  return { name, role, brief, model, effort, here, reason, interactive, now };
}

/** What an unmarked researcher's or extra backlog session's request says of it, so its asker tells the user. */
const unmarkedNote = (r: SessionRequest) =>
  r.role === "task"
    ? ""
    : isLead(r)
      ? ": once it is up, the user opens its chat to agree its charter"
      : r.interactive
        ? ", interactive"
        : ", not interactive (its questions come through the main backlog session)";

/** Asks the coordinator to open R, kept as asked: one message, which names it; one that can't be sent withdraws it. */
function askCoordinator(dir: string, r: SessionRequest, to: HandsOver, main: string, send: Send) {
  const what = `${r.role ?? "backlog"} ${r.name}${r.interactive ? ", interactive" : ""}`;
  try {
    const text = `Open ${what}: ${toolCmd.prd} session open ${r.id}`;
    console.error(toCoordinator({ main, env: process.env, session: to.session }, text, send));
  } catch (e) {
    const why = oneLine(e instanceof Error ? e.message : String(e));
    cancelRequest(dir, r.id, `the coordinator couldn't be asked: ${why}`);
    throw new Error(`${r.id} (\`${r.remote}\`) is withdrawn: the coordinator couldn't be asked: ${why}`, {
      cause: e,
    });
  }
  console.log(r.id);
  console.error(
    `Asked the coordinator to open \`${r.remote}\`${unmarkedNote(r)}. ${to.live ? "" : 'None is live, so it waits for the next one (on the user\'s "now": cancel it, and request it again with --now). '}A message brings what came of it.`,
  );
}

/** `session open <rN>`: an asked request opened, by the coordinator or from the user's own terminal. */
function open(dir: string, args: string[]) {
  const [id, ...more] = args;
  if (!id || !/^r\d+$/.test(id) || more.length)
    throw new RequestError(`usage: ${toolCmd.prd} session open <rN>`);
  const main = process.env.RISA_MAIN || process.cwd();
  const caller = callerIdentity(main, process.env);
  if (caller && caller !== COORDINATOR)
    throw new RequestError(
      `only the coordinator opens a request, or the user from their own terminal, not ${caller}`,
    );
  const r = openRequest(dir, id);
  console.log(
    `${r.id}: \`${r.remote}\`${r.interactive ? ", interactive," : ""} opens on ${r.here ?? "this machine"} at the dispatcher's next tick; ${r.from ?? "its asker"} is told what came of it`,
  );
}
