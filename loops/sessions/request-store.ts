// The session requests as they are kept: one JSON file per request in the main checkout's .loops/.requests
// (RISA_REQUESTS_DIR), or a row on the hub. What a tick does with one is request-decision.ts's.
//
// { id, kind, name, session (<role>-<name>, `backlog-<name>` with no role), remote (`<role> - <name>`), role (researcher, lead or
// task, absent for a plain backlog session: each role still runs as a backlog-kind session, so the
// drain and tidy read it as one, and the cap all but a lead), model (sonnet for a task, else opus), brief (a task's is required),
// interactive (true when the user asked for it so), for (what an extra backlog session is for), from,
// requestedAt, askedAt, state (asked: waiting for the coordinator to open it; pending, opened, refused, failed: opened, but its session never started, or
// cancelled: withdrawn by its requester), why, noticeFailed (why the requester's notice couldn't post),
// doneAt, openingAt (stamped before the opener runs), retried (1 once the start watch reopened it),
// confirmedAt (when its session was seen started), tellFailed (why the coordinator's mailbox message
// couldn't send), liveToldAt (when the coordinator was told a refused request's session came up after
// all) }; a file without the last five reads as before. Ids are r1, r2, … and never reused: the
// high-water mark is shared/folder-seq.ts's (.seq.d/ files that only move up; an old .seq still reads),
// so two requests filed together can't lower it. A brief is copied into the store when the request is
// filed, so the requester's file can go; it is deleted with its request, a day after that settled.
//
// On the hub (fleet-state-4, RISA-1532): a hub-backed project (store/served.ts servedFromHub,
// its config the one of the checkout holding DIR, `<main>/.loops/.requests`, else the loaded
// config when RISA_REQUESTS_DIR names DIR) keeps its requests as hub rows (store/hub-requests.ts),
// never files: each carries the machine that filed it, ids come from the hub's sequence, and the
// brief's text is in the row; the opener (stampRequest) writes it to `<id>.md` in the folder's
// sibling .request-briefs when it opens. A change the folder makes under withRequestLock is one
// compare-and-set on the row's state and change time; a loser rereads the row and acts on what
// it finds. readRequests (the opener's and the start watch's) returns only this machine's rows,
// readAllRequests (status, `session requests`) every machine's. A hub that can't answer throws
// RequestsDown: writes retry a brief outage first (hub-retry.ts), and nothing falls back to a file.
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ConfigError, configIn, loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { EFFORTS } from "../config/machine.ts";
import { describe, nameOf } from "../roles/door.ts";
import { raiseSeq, readSeq } from "../shared/folder-seq.ts";
import { withRetry } from "../store/hub-db.ts";
import type { RetryOpts } from "../store/hub-db.ts";
import type { RequestRow } from "../store/hub-requests.ts";
import { defaultHub, thisMachine, unserved } from "../store/live-backend.ts";
import { servedFromHub } from "../store/served.ts";
import { Refusal } from "../providers/door.ts";
import { programFor, startRefusal } from "./program-choice.ts";
import { RequestError } from "./request-error.ts";
import { ageOf, gone, withRequestLock } from "./request-lock.ts";

/** What an extra backlog session may be for: work a backlog session does. Anything else is a researcher's. */
export const REASONS = ["triage", "items", "card", "prd"] as const;

/** The usage of `risa session`, which a refused request ends with too. */
export const USAGE = `usage: ${toolCmd.prd} session start | ${toolCmd.prd} session request backlog|researcher|lead|task <name> [--interactive] [--for ${REASONS.join("|")}] [--brief <file>] [--model <m>] [--effort <e>] [--here] [--now] | ${toolCmd.prd} session open <rN> | ${toolCmd.prd} session requests [--json] | ${toolCmd.prd} session wait <rN> [--timeout s] | ${toolCmd.prd} session cancel <rN> [--why <text>] | ${toolCmd.prd} session mark <session> --interactive|--unmark | ${toolCmd.prd} session leads | ${toolCmd.prd} session charter --from <file> --okayed "<the user's words>" | ${toolCmd.prd} session close lead-<area> --by "<the user's words>"`;

/** The model a session requested in ROLE (none: a plain backlog session) runs on unless --model names another. */
export const requestModel = (role: string | null | undefined): string =>
  describe(role || "backlog", { when: "request" }).model.claude ?? "";

/** The roles a backlog-kind session can be requested in; none is a plain backlog session. */
export const ROLES = ["researcher", "lead", "task"] as const;

/** How long a settled request stays listed. */
export const KEEP_SETTLED_MS = 24 * 3600_000;

const MAX_NAME = 40;
/** Why a name validName refuses is refused. */
export const NAME_RULE = `a session name is lowercase words and dashes, ${MAX_NAME} characters at most`;

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const MODEL = /^[A-Za-z0-9._[\]-]+$/;

const ID_FILE = /^r(\d+)\.json$/;

export type SessionRequest = {
  id: string;
  kind: "backlog";
  name: string;
  session: string;
  remote: string;
  role?: (typeof ROLES)[number];
  /** The user asked for it as interactive: it opens marked. */
  interactive?: true;
  /** What an extra backlog session is for (REASONS). */
  for?: string;
  model: string;
  /** `--model` named it, the usual one too: the session keeps it (start-choice.ts). */
  modelAsked?: true;
  /** A lead's reasoning effort, on a program that takes one. */
  effort?: string;
  /** A lead's (`--here`): the machine it was asked for on, the only one that opens it, whichever leads the project. */
  here?: string;
  brief: string | null;
  from: string | null;
  requestedAt: string;
  /** `asked`: a backlog-kind session's, waiting for the coordinator to open it (openRequest); the dispatcher leaves it alone. */
  state: "asked" | "pending" | "opened" | "refused" | "failed" | "cancelled";
  /** when it was asked of the coordinator: its outcome is told to `from`'s mailbox */
  askedAt?: string;
  why?: string;
  noticeFailed?: string;
  doneAt?: string;
  openingAt?: string;
  retried?: number;
  confirmedAt?: string;
  tellFailed?: string;
  liveToldAt?: string;
  /** The outcome its asker has still to be told of: written with the outcome, taken away once the message is sent. */
  untold?: "opened" | "ended" | "refused" | "failed" | "up";
  /** Refused as the lead it asked for was closed: its session, up still, is no start that came late. */
  closed?: true;
  /** the machine that filed it (a hub-backed project's only) */
  machine?: string;
};

export const validName = (name: unknown) =>
  typeof name === "string" && name.length <= MAX_NAME && NAME.test(name);

/** The session a request for NAME in ROLE (none: an extra backlog session) opens: `researcher-<name>`. */
export const sessionNameOf = (name: string, role?: string | null) => nameOf(role || "backlog", name);

/** Its Remote Control name: `researcher - <name>`. */
export const remoteNameOf = (name: string, role?: string | null) => `${role || "backlog"} - ${name}`;

const idOf = (r: { id: string }) => Number(r.id.slice(1));

const tmpName = (dir: string) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);

const fileNames = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};

/** A hub-backed project's requests can't be reached: the hub is down or below its migration. */
export class RequestsDown extends Error {
  constructor(message: string, opts?: ErrorOptions) {
    super(message, opts);
    this.name = "RequestsDown";
  }
}

type HubCall = (op: string, args?: any) => any;

/** A hub-backed project's requests: ONCE tries a call once, SURE rides out a brief outage. */
export type Hub = { project: string; machine: string; once: HubCall; sure: HubCall };

let hubRetry: RetryOpts = {};

/** Sets the hub writes' retry (hub-db.ts RetryOpts): for tests only. */
export const requestHubRetry = (opts: RetryOpts) => void (hubRetry = opts);

/**
 * The config of DIR's project: the checkout holding it (`<main>/.loops/.requests`), else the
 * loaded config when RISA_REQUESTS_DIR names DIR; null when there is none.
 */
function requestConfigOf(dir: string, env: NodeJS.ProcessEnv) {
  const loops = dirname(resolve(dir));
  if (basename(resolve(dir)) === ".requests" && basename(loops) === ".loops") {
    const file = configIn(dirname(loops));
    return file ? loadConfig({ path: file, env }).config : null;
  }
  if (!env.RISA_REQUESTS_DIR || resolve(env.RISA_REQUESTS_DIR) !== resolve(dir)) return null;
  try {
    return loadConfig({ env }).config;
  } catch (e) {
    // fallback: no project config there is no project, so its requests are the folder's; one that doesn't read throws
    if (e instanceof ConfigError && e.code === "ENOENT") return null;
    throw e;
  }
}

/** The hub of DIR's project when it is hub-backed, else null (its folder). */
export function hubOf(dir: string, env: NodeJS.ProcessEnv = process.env): Hub | null {
  const config = requestConfigOf(dir, env);
  if (!config || !servedFromHub({ config, env })) return null;
  const project = storeNameOf(config);
  const guard =
    (c: HubCall): HubCall =>
    (op, args) => {
      try {
        return c(op, { project, ...args });
      } catch (e) {
        if (unserved(e))
          throw new RequestsDown(
            `${project}'s session requests are on the hub, and the hub can't be asked (${
              e instanceof Error ? e.message : String(e)
            })`,
            { cause: e },
          );
        throw e;
      }
    };
  const call = defaultHub(env);
  return {
    project,
    machine: thisMachine(env),
    once: guard(call),
    sure: guard(withRetry(call, { what: `${project}'s session requests on the hub`, ...hubRetry })),
  };
}

/** Where the opener writes a hub request's brief: DIR's sibling .request-briefs. */
const briefsOf = (dir: string) => join(dirname(resolve(dir)), ".request-briefs");

/** A hub row as a request: its brief the file the opener writes, its filing machine. */
function fromRow(dir: string, row: RequestRow): SessionRequest {
  const { briefText, ...r } = row.record as Record<string, unknown>;
  return {
    ...(r as SessionRequest),
    brief: typeof briefText === "string" ? join(briefsOf(dir), `${row.id}.md`) : null,
    machine: row.machine,
  };
}

const byRequested = (a: SessionRequest, b: SessionRequest) =>
  Date.parse(a.requestedAt) - Date.parse(b.requestedAt) || idOf(a) - idOf(b);

/** A row gone, as the folder's missing file reads to its callers (ENOENT). */
const noRow = (id: string) => Object.assign(new RequestError(`no request ${id}`), { code: "ENOENT" });

/**
 * One change of row ID on the hub: NEXT maps the row's record (its brief's text kept) to its
 * next, or null to leave it; then one compare-and-set on the state and change time read. A
 * loser rereads and asks NEXT again. OWN: only this machine's row (the opener's and the
 * watch's acts); else any machine's. TAKE: the row is this machine's from then on. Returns the written request, or null when NEXT left it.
 */
export function changeRow(
  hub: Hub,
  dir: string,
  id: string,
  next: (record: any) => Record<string, unknown> | null,
  { own = true, take = false }: { own?: boolean; take?: boolean } = {},
): SessionRequest | null {
  for (let tries = 0; ; tries++) {
    const [row] = hub.sure("requests.list", { id, ...(own ? { machine: hub.machine } : {}) }) ?? [];
    if (!row) throw noRow(id);
    const record = next(row.record);
    if (record === null) return null;
    const r = hub.sure("requests.change", {
      id,
      state: row.state,
      changedAt: row.changedAt,
      record,
      ...(take ? { machine: hub.machine } : {}),
    });
    if (r?.won) return fromRow(dir, r.row);
    if (tries >= 9)
      throw new RequestError(`request ${id} is busy (changed ten times as it was read); try again`);
  }
}

/** Deletes the hub's requests settled over KEEP_SETTLED_MS ago, and this machine's briefs as old. */
export function pruneHub(hub: Hub, dir: string, now: number) {
  hub.sure("requests.prune", { before: new Date(now - KEEP_SETTLED_MS).toISOString() });
  const briefs = briefsOf(dir);
  for (const f of fileNames(briefs)) {
    const age = ageOf(join(briefs, f));
    if (age !== undefined && age > KEEP_SETTLED_MS) gone(join(briefs, f));
  }
}

/**
 * Every request of this machine, oldest first: on the hub only the rows it filed (the ones
 * it opens), in the folder every readable one. Writes nothing, so a dry run can use it.
 */
export function readRequests(dir: string): SessionRequest[] {
  const hub = hubOf(dir);
  if (hub)
    return (hub.once("requests.list", { machine: hub.machine }) ?? [])
      .map((row: RequestRow) => fromRow(dir, row))
      .sort(byRequested);
  return readFolder(dir);
}

/** Every machine's requests, oldest first (status and `session requests`); the folder's are readRequests'. */
export function readAllRequests(dir: string): SessionRequest[] {
  const hub = hubOf(dir);
  if (!hub) return readFolder(dir);
  return (hub.once("requests.list", {}) ?? []).map((row: RequestRow) => fromRow(dir, row)).sort(byRequested);
}

/** Request ID as it stands, any machine's, or null when there is none. */
export function readRequest(dir: string, id: string): SessionRequest | null {
  const hub = hubOf(dir);
  if (hub) {
    const [row] = hub.once("requests.list", { id }) ?? [];
    return row ? fromRow(dir, row) : null;
  }
  try {
    return JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** The folder's every readable request, oldest first. */
function readFolder(dir: string) {
  const out: SessionRequest[] = [];
  for (const f of fileNames(dir)) {
    if (!ID_FILE.test(f)) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), "utf8")));
    } catch (e) {
      // A request gone since the listing is a lost race; any other unreadable one is never taken.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(
          `session-requests: request ${f} didn't read: ${e instanceof Error ? e.message : String(e)}`,
        );
    }
  }
  return out.sort(byRequested);
}

/** Deletes requests settled over KEEP_SETTLED_MS ago, and their briefs. */
export function prune(dir: string, now: number) {
  for (const r of readFolder(dir)) {
    if (
      r.state === "asked" ||
      r.state === "pending" ||
      r.untold ||
      !(now - Date.parse(r.doneAt ?? "") > KEEP_SETTLED_MS)
    )
      continue;
    if (r.brief) gone(r.brief);
    gone(join(dir, `${r.id}.json`));
  }
}

/** Refuses the reasoning EFFORT for any but a lead on a program that takes one: the default program takes none. */
function checkEffort(effort: string, role: string | null, model: string | null) {
  if (role !== "lead") throw new RequestError("--effort is a lead's: no other request takes it");
  if (!(EFFORTS as readonly string[]).includes(effort))
    throw new RequestError(`--effort is one of ${EFFORTS.join(", ")}, not ${effort}`);
  let cli: string;
  try {
    cli = programFor({ role: null, asked: model }).cli;
  } catch (e) {
    // fallback: a model no program runs is refused as one, by createRequest
    if (e instanceof Refusal) return;
    throw e;
  }
  if (cli === programFor({ role: null }).cli)
    throw new RequestError(
      "--effort needs a --model whose program takes one: the default program's sessions take none",
    );
}

/** Refuses what a request of ROLE can't have, or lacks: createRequest's rule, and the command's before it reads a plan. */
export function checkAsked({
  role,
  brief,
  interactive,
  reason,
  model = null,
  effort = null,
  here = false,
}: {
  role: string | null;
  brief: string | null;
  interactive: boolean;
  reason: string | null;
  model?: string | null;
  effort?: string | null;
  here?: boolean;
}): void {
  if (here && role !== "lead")
    throw new RequestError("--here keeps a lead on this machine: only a lead takes it");
  if (effort) checkEffort(effort, role, model);
  if (role === "task" && !brief) throw new RequestError("a task request needs its steps: --brief <file>");
  if (role === "task" && interactive)
    throw new RequestError("a task never talks to the user: no --interactive");
  if (role === "lead" && interactive)
    throw new RequestError("a lead always talks to the user in its own chat: it takes no --interactive");
  if (reason && (role || !REASONS.includes(reason as any)))
    throw new RequestError(`--for says what an extra backlog session is for: ${REASONS.join(", ")}`);
}

/**
 * Files a request; returns it. The brief is copied in before the request
 * appears, so the dispatcher never sees a request whose brief isn't there yet. ASKED: it waits for the
 * coordinator to open it (openRequest).
 */
export function createRequest(
  dir: string,
  {
    name,
    role = null,
    brief = null,
    model = null,
    from = null,
    interactive = false,
    reason = null,
    asked = false,
    effort = null,
    here = false,
    now = Date.now(),
  }: {
    name: string;
    role?: string | null;
    brief?: string | null;
    model?: string | null;
    from?: string | null;
    interactive?: boolean;
    reason?: string | null;
    asked?: boolean;
    effort?: string | null;
    here?: boolean;
    now?: number;
  },
) {
  if (!validName(name)) throw new RequestError(NAME_RULE);
  if (role && !ROLES.includes(role as any)) throw new RequestError(`not a role: ${role}. ${USAGE}`);
  checkAsked({ role, brief, interactive, reason, model, effort, here });
  if (model && !MODEL.test(model)) throw new RequestError(`not a model name: ${model}`);
  // The program follows the model named: one no program runs, or a kind its program can't run, is refused
  // here, before the request is stored.
  if (model) {
    let why: string | null;
    try {
      why = startRefusal({ cli: programFor({ role: null, asked: model }).cli, kind: role || "backlog" });
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      why = e.message;
    }
    if (why) throw new RequestError(why);
  }
  const at = new Date(now).toISOString();
  // What both homes store alike.
  const words = {
    ...(interactive ? { interactive } : {}),
    ...(reason ? { for: reason } : {}),
    ...(model ? { modelAsked: true as const } : {}),
    ...(effort ? { effort } : {}),
    ...(here ? { here: thisMachine(process.env) } : {}),
    from: from || null,
    requestedAt: at,
    ...(asked ? { askedAt: at, state: "asked" as const } : { state: "pending" as const }),
  };
  const hub = hubOf(dir);
  if (hub) {
    pruneHub(hub, dir, now);
    const record = {
      kind: "backlog",
      name,
      session: sessionNameOf(name, role),
      remote: remoteNameOf(name, role),
      ...(role ? { role } : {}),
      model: model || requestModel(role),
      brief: null,
      ...(brief ? { briefText: readFileSync(brief, "utf8") } : {}),
      ...words,
    };
    return fromRow(dir, hub.sure("requests.create", { machine: hub.machine, record }));
  }
  mkdirSync(dir, { recursive: true });
  prune(dir, now);
  let stored = null;
  if (brief) {
    stored = join(dir, `brief-${now}-${process.pid}-${Math.random().toString(36).slice(2)}.md`);
    copyFileSync(brief, stored);
  }
  const numbers = fileNames(dir).flatMap((f: string) => {
    const m = ID_FILE.exec(f);
    return m ? [Number(m[1])] : [];
  });
  let n = Math.max(readSeq(dir), ...numbers) + 1;
  for (;;) {
    const record: SessionRequest = {
      id: `r${n}`,
      kind: "backlog",
      name,
      session: sessionNameOf(name, role),
      remote: remoteNameOf(name, role),
      ...(role ? { role: role as SessionRequest["role"] } : {}),
      model: model || requestModel(role),
      brief: stored,
      ...words,
    };
    const tmp = tmpName(dir);
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
    try {
      linkSync(tmp, join(dir, `${record.id}.json`));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      n++;
      continue;
    } finally {
      gone(tmp);
    }
    raiseSeq(dir, n);
    return record;
  }
}

/** Writes a request's next form, atomically. */
export function writeRequest(dir: string, file: string, next: object) {
  const tmp = tmpName(dir);
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * Stamps a request's openingAt (now), atomically: before the opener runs, so its session's
 * start can be told from an earlier one. Under the request's lock, it refuses (RequestError)
 * a request no longer pending: cancelled since the dispatcher read it. A pending request
 * already stamped is a stamp whose dispatcher died before the opener settled it: it is
 * stamped again, so it can't wedge the queue.
 */
export function stampRequest(dir: string, id: string, now = Date.now()) {
  const hub = hubOf(dir);
  if (hub) {
    let text: unknown;
    const stamped = changeRow(hub, dir, id, (current) => {
      if (current.state !== "pending")
        throw new RequestError(`request ${id} is no longer pending (${current.state})`);
      text = current.briefText;
      return { ...current, openingAt: new Date(now).toISOString() };
    }) as SessionRequest;
    // The opener's own copy of the brief, on its machine (no request file on the hub).
    if (typeof text === "string" && stamped.brief) {
      mkdirSync(briefsOf(dir), { recursive: true });
      const tmp = tmpName(briefsOf(dir));
      writeFileSync(tmp, text);
      renameSync(tmp, stamped.brief);
    }
    return stamped;
  }
  const file = join(dir, `${id}.json`);
  return withRequestLock(dir, id, () => {
    const current = JSON.parse(readFileSync(file, "utf8"));
    if (current.state !== "pending")
      throw new RequestError(`request ${id} is no longer pending (${current.state})`);
    const next = { ...current, openingAt: new Date(now).toISOString() };
    writeRequest(dir, file, next);
    return next;
  });
}

/**
 * Opens request ID, asked of the coordinator: `asked` to `pending`, this machine's from now on (one asked
 * for with `--here` stays the machine's it names), so its dispatcher opens it with the brief and the mark it was asked with. Refuses (RequestError) one in any other state.
 */
export function openRequest(dir: string, id: string): SessionRequest {
  const next = (current: any) => {
    if (current.state !== "asked")
      throw new RequestError(`request ${id} is ${current.state}, not waiting to be opened`);
    return { ...current, state: "pending" };
  };
  const hub = hubOf(dir);
  if (hub) {
    const take = !readRequest(dir, id)?.here;
    return changeRow(hub, dir, id, next, { own: false, take }) as SessionRequest;
  }
  const file = join(dir, `${id}.json`);
  if (!readRequest(dir, id)) throw noRow(id);
  return withRequestLock(dir, id, () => {
    const opened = next(JSON.parse(readFileSync(file, "utf8")));
    writeRequest(dir, file, opened);
    return opened;
  });
}

/**
 * Takes the unconfirmed request ID, whichever machine's it was, as this machine opens its session again: opened here
 * from NOW, so this machine's start watch confirms it, tells of it or gives it up, and no other's does. Why it can't be:
 * it was given up or withdrawn meanwhile; else null.
 */
export function takeOver(dir: string, id: string, now: number): string | null {
  const hub = hubOf(dir);
  if (!hub) return null;
  let state: SessionRequest["state"] | null = null;
  const at = new Date(now).toISOString();
  const next = (current: any) => {
    ({ state } = current);
    if ((state !== "opened" && state !== "pending") || current.confirmedAt) return null;
    // A first start here, whatever was tried there.
    const { retried: _retried, why: _why, ...rest } = current;
    return { ...rest, state: "opened", openingAt: at, doneAt: at };
  };
  try {
    changeRow(hub, dir, id, next, { own: false, take: true });
  } catch (e) {
    // Dropped a day after it was settled: there is nothing left to watch.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return state === "failed" || state === "cancelled" ? `its request ${id} was ${state}` : null;
}

/**
 * Takes the request ID to this machine while its asker has still to be told of UNTOLD, which the machine it was opened on
 * is no more there to do. Whether it did.
 */
export function takeUntold(dir: string, id: string, untold: SessionRequest["untold"]): boolean {
  const hub = hubOf(dir);
  if (!hub) return false;
  try {
    const next = (current: any) => (current.untold === untold ? current : null);
    return changeRow(hub, dir, id, next, { own: false, take: true }) !== null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

/** Adds FIELDS to a request's file, atomically, leaving its state alone. */
export function markRequest(
  dir: string,
  id: string,
  fields: Partial<Pick<SessionRequest, "tellFailed" | "liveToldAt" | "untold">>,
) {
  const hub = hubOf(dir);
  if (hub) return changeRow(hub, dir, id, (current) => ({ ...current, ...fields })) as SessionRequest;
  const file = join(dir, `${id}.json`);
  const next = { ...JSON.parse(readFileSync(file, "utf8")), ...fields };
  writeRequest(dir, file, next);
  return next;
}
