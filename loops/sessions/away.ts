// Away mode (RISA-5788): while it is on, no session opens a question dialog. One row on the hub (kind
// `away-mode`, key `fleet`) for the whole fleet, and this machine's copy of the last one it saw
// (`away.json` in the machine folder), which stands in while the hub can't be read. The only reader and
// writer of either; commands, hooks and the dispatcher ask it, through sessions' door where they are outside.
//
//   refreshAway(opts)    the hub's row, kept in the copy; null: no row, or no hub configured. Throws when it can't be read
//   awayNow(opts)        the same, the copy's row when the hub can't be read, saying so. Off is a row too
//   setAway(row, over, opts)  writes the hub over the row it was made from, then the copy; false: another came between.
//                        HubDown goes to the caller, nothing changed
//   mayFlip(session)     whether that session may turn it on or off
//   consoleFlip(row, …)  what the user's tap in the console does to it
//   dialogRefusal(…)     why a question dialog doesn't open: none ever does, away or not (RISA-6062)
//   denyDialog(…)        the same for a hook: its deny decision
//   denyPush()           a hook's deny decision for Claude's own push to the phone
//   cardAnswer(…)        whose answer a card's is, while it is on
//
// Every hook loads this, so the store's modules load on a call. The guard is the one hook that asks the hub,
// only as a dialog is about to open, and for LIMIT_MS at most.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { toolCmd } from "../config/config.ts";
import { HUB_VAR, hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import { COORDINATOR_KIND } from "../shared/dispatch-names.ts";
import { underLock } from "../shared/update-record.ts";
import type { By } from "../shared/written-by.ts";
import { isMainBacklog, userFacing } from "./captain.ts";
import type { Talker } from "./captain.ts";
import { say } from "./hook-say.ts";
import { readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";

export const KIND = "away-mode";
/** The one row's key. */
export const FLEET_KEY = "fleet";
/** This machine's copy, in the machine folder. */
export const AWAY_COPY = "away.json";
/** The longest a read waits for the hub: well inside a hook's 10 seconds. */
export const LIMIT_MS = 3_000;
/** The longest a write of the copy waits for another's. */
const COPY_WAIT_MS = 1_000;

/** A session by its project and name. */
export type ProjectSession = { project: string; session: string };
/** The row. SINCE: when it was turned on (or off). CARDS: the session that accepts cards meanwhile; null: they wait. AT: when it was written. */
export type AwayMode = {
  on: boolean;
  since: string;
  by: By;
  why: string | null;
  cards: ProjectSession | null;
  at: string;
};
/** What a read answers: the row (null: never set), and why the hub couldn't be read, when the row is the copy's. */
export type AwayRead = { row: AwayMode | null; unread: string | null };
/** HUB: a test's or a tick's call. DIR: the folder of the copy. LOG: takes a write's line on the hub going down or coming back. */
export type AwayOpts = {
  env?: NodeJS.ProcessEnv;
  hub?: ((op: string, args?: any) => any) | null;
  dir?: string;
  log?: (line: string) => void;
};

const require = createRequire(import.meta.url);
const kinds = (): typeof import("../store/hub-kinds.ts") => require("../store/hub-kinds.ts");
const backend = (): typeof import("../store/live-backend.ts") => require("../store/live-backend.ts");

const isTime = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isName = (v: unknown) => typeof v === "string" && v !== "";

/** Why ROW isn't an away row, or null. */
function malformed(row: any): string | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return "not an object";
  if (typeof row.on !== "boolean") return "on must be true or false";
  if (!isTime(row.at) || !isTime(row.since)) return "no time";
  if (row.why !== null && typeof row.why !== "string") return "why must be text or null";
  if (row.cards !== null && !(isName(row.cards?.project) && isName(row.cards?.session)))
    return "cards must name a project and a session, or be null";
  return null;
}

/** ROW as an away row; throws on one that isn't, naming WHERE it is. */
function checked(row: unknown, where: string): AwayMode {
  const why = malformed(row);
  if (why) throw new Error(`${where} isn't an away mode (${why}): ${JSON.stringify(row)}`);
  return row as AwayMode;
}

const copyFile = ({ env = process.env, dir }: AwayOpts) => join(dir ?? backend().cacheDir(env), AWAY_COPY);

/** The copy's row, null with none; throws on one that can't be read. */
function readCopy(opts: AwayOpts): AwayMode | null {
  const file = copyFile(opts);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return checked(JSON.parse(text), file);
}

/** The copy's row for a write over it: one that is there and says nothing sensible counts as none, and is said. */
function copyToReplace(opts: AwayOpts): AwayMode | null {
  try {
    return readCopy(opts);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code) throw e;
    say("this machine's copy of away mode is broken and is replaced", e);
    return null;
  }
}

/** Whether the copy HAD is newer than ROW, or ROW itself. Another of the same time gives way: the hub's stands. */
const upToDate = (had: AwayMode | null, row: AwayMode) =>
  had !== null && (Date.parse(had.at) > Date.parse(row.at) || JSON.stringify(had) === JSON.stringify(row));

/** ROW kept as the copy, whole, unless the copy is that one or a newer: compared and replaced under one lock. */
function keepCopy(row: AwayMode, opts: AwayOpts): void {
  if (upToDate(copyToReplace(opts), row)) return;
  const file = copyFile(opts);
  underLock(
    file,
    () => {
      if (upToDate(copyToReplace(opts), row)) return;
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(row)}\n`);
      renameSync(tmp, file);
    },
    COPY_WAIT_MS,
  );
}

/** The hub's row, kept in the copy (the header). */
export function refreshAway(opts: AwayOpts = {}): AwayMode | null {
  const { env = process.env } = opts;
  // Not by hubConfigured, to which a machine config that can't be read is no hub: here it throws, never reads as "off".
  const url = opts.hub ? null : hubUrlOf(env[HUB_VAR] === undefined ? loadMachineConfig({ env }) : null, env);
  if (!opts.hub && !url) return null;
  // Not through viaHub: a read this short that ran out must not call the hub down for everyone else, and another
  // call's failure a moment ago must not hide a switch set since (its quiet period): the hub is asked each time.
  const hub = opts.hub ?? backend().defaultHub({ ...env, [HUB_VAR]: url ?? "" }, { timeoutMs: LIMIT_MS });
  const rows: { key: string; record: unknown }[] = hub("records.list", { kind: KIND });
  const found = rows.find((r) => r.key === FLEET_KEY);
  if (!found) return null;
  const row = checked(found.record, "the hub's row");
  try {
    keepCopy(row, opts);
  } catch (e) {
    say("this machine's copy of away mode wasn't written", e); // the hub's answer stands
  }
  return row;
}

/** Away mode as it is now, by the hub or else by this machine's copy (the header). Throws only on a copy that is needed and broken. */
export function awayNow(opts: AwayOpts = {}): AwayRead {
  try {
    return { row: refreshAway(opts), unread: null };
  } catch (e) {
    return { row: readCopy(opts), unread: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Write the row, on the hub over OVER alone (the hub's row it was made from; null: none), and then here. False when
 * the hub has another by now: read it and try again. A copy that can't be written is said, the switch being set.
 * Throws on one that isn't an away row, and HubDown when the hub can't serve.
 */
export function setAway(row: AwayMode, over: AwayMode | null, opts: AwayOpts = {}): boolean {
  checked(row, "this");
  const { env = process.env, hub, log } = opts;
  const to = {
    env,
    ...(hub ? { hub } : {}),
    ...(opts.dir ? { dir: opts.dir } : {}),
    ...(log ? { log } : {}),
  };
  const put = { kind: KIND, key: FLEET_KEY, record: row, at: row.at, ifAt: over?.at ?? null };
  if (!kinds().putHubRecord({ ...put, ...to }).written) return false;
  try {
    keepCopy(row, opts);
  } catch (e) {
    say("away mode is set, but this machine's copy of it wasn't written", e);
  }
  return true;
}

/**
 * The row that turns it ON or off after PREV. Turned on again it keeps its start. Its time is later than PREV's
 * whatever this machine's clock says, so every copy takes it.
 */
export function nextAway(
  prev: AwayMode | null,
  {
    on,
    by,
    why = null,
    cards = null,
  }: Pick<AwayMode, "on" | "by"> & Partial<Pick<AwayMode, "why" | "cards">>,
  now = Date.now(),
): AwayMode {
  const at = new Date(Math.max(now, prev ? Date.parse(prev.at) + 1 : 0)).toISOString();
  const since = prev?.on === on ? prev.since : at;
  return { on, since, by, why: on ? why : null, cards: on ? cards : null, at };
}

/**
 * What the user's request in the console, of SENTAT, does to ROW (null: never set, which is off): turns it, or nothing,
 * as the row was written no earlier than it was made, or is that way already. So one that comes twice does nothing.
 */
export function consoleFlip(
  row: AwayMode | null,
  { on, sentAt }: { on: boolean; sentAt: string },
): "flip" | "newer" | "same" {
  if (row && Date.parse(row.at) >= Date.parse(sentAt)) return "newer";
  return (row?.on ?? false) === on ? "same" : "flip";
}

/**
 * Whether SESSION may turn it on or off: a coordinator, whose job it is; a main backlog session, which does it only
 * with no coordinator live; the inbox; or no session, the user's own terminal.
 */
export const mayFlip = (session: Talker | null): boolean =>
  session === null || isMainBacklog(session) || session.kind === COORDINATOR_KIND || session.kind === "inbox";

/** What to do in place of a dialog, for a session. */
const INSTEAD = () =>
  `File the question instead (the skill risa:asking, \`${toolCmd.prd} ask\`), and go on with other work.`;
const SUBAGENT = () =>
  `Put the question in what you hand back to the session that started you, which files it (\`${toolCmd.prd} ask\`), and go on with what doesn't depend on it.`;

/** The same by day, where the user may be reading along. */
const IN_TEXT = () =>
  `Ask in plain text instead, at the end of your reply, and with no answer in 30 seconds, or 10 minutes while the user talks with you, file it (the skill risa:asking, \`${toolCmd.prd} ask\`).`;

/** What SESSION does when the user has written to it: they are back. */
function whenBack(session: Talker | null): string {
  if (session && isMainBacklog(session))
    return `If the user has just written to you, they are back: answer them in plain text and have the coordinator turn it off (with none live, run \`${toolCmd.prd} away off\`).`;
  if (mayFlip(session))
    return `If the user has just written to you, they are back: run \`${toolCmd.prd} away off\`, then ask in plain text.`;
  return "If the user has just written to you, answer them in plain text, and tell your project's backlog session by message that they are back.";
}

/**
 * Why a question dialog doesn't open, in any session, and what to do instead (RISA-6062): the console doesn't show
 * one, nothing outside the session can close it, and the session takes no message until it is answered in its own tab.
 * SESSION: the recorded one it would open in; null: none. SUBAGENT: a subagent's call. AWAY: the row.
 */
export function dialogRefusal({
  session,
  subagent,
  away,
}: {
  session: Talker | null;
  subagent: boolean;
  away: AwayMode | null;
}): string {
  const instead = () => (subagent ? SUBAGENT() : INSTEAD());
  if (away?.on) {
    const back = subagent ? "" : ` ${whenBack(session)}`;
    return `Away mode is on since ${away.since}${away.why ? ` ("${away.why}")` : ""}: no session opens a question dialog, for anything. ${instead()}${back}`;
  }
  if (subagent) return `Nobody watches a subagent, so it opens no question dialog. ${instead()}`;
  if (session && !userFacing(session))
    return `Nobody watches this session, so it opens no question dialog. ${instead()}`;
  return `No session opens a question dialog: the console doesn't show it, and this session would take no message until it was answered here. ${IN_TEXT()}`;
}

/**
 * A hook's answer to a question dialog about to open in ENV's session: the deny decision, always. SUBAGENT as
 * dialogRefusal's. Away mode, and a failure to read it, only change the reason given.
 */
export function denyDialog(
  { subagent, env }: { subagent: boolean; env: NodeJS.ProcessEnv },
  opts: Omit<AwayOpts, "env"> = {},
): string {
  let why: string;
  try {
    const { RISA_SESSIONS_DIR: dir, RISA_SESSION_NAME: name } = env;
    const record: SessionRecord | null = dir && name ? readRecord(dir, name) : null;
    const { row, unread } = awayNow({ ...opts, env });
    // No copy here either: this machine may have missed the switch.
    if (!row && unread !== null) throw new Error(unread);
    why = dialogRefusal({ session: record && name ? { ...record, name } : null, subagent, away: row });
  } catch (e) {
    say("whether away mode is on couldn't be checked, so the question dialog is refused", e);
    // Names no command: what they are called is in the project's config, which may be what can't be read.
    const instead = subagent
      ? "Put the question in what you hand back to the session that started you."
      : "File the question instead, as the skill risa:asking says; if the user is writing to you now, ask them in plain text.";
    why = `Whether away mode is on couldn't be checked (${e instanceof Error ? e.message : String(e)}), so no question dialog opens. ${instead}`;
  }
  return denyCall(why);
}

/** A hook's deny decision for Claude's own push (PushNotification), in any session and any subagent of one. */
export const denyPush = (): string =>
  denyCall(
    `No session sends its own push. For one the user asked for, run \`${toolCmd.prd} ping "<text>" --said "<their words>"\`. When the fleet or a project can't go on and no session can put it right soon, run \`${toolCmd.prd} alarm "<text>"\`. A question goes through \`${toolCmd.prd} ask\`: their phone rings once the backlog session judges it (the skill risa:asking).`,
  );

/** A hook's deny decision for the call about to run, for WHY. */
export const denyCall = (why: string): string =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: why,
    },
  });

/** Whose answer a card's is: the user's own, the named session's, or nobody's and why. */
export type CardAnswer =
  { as: "user" } | { as: "accepted"; by: ProjectSession } | { as: "refused"; why: string };

/**
 * Whether SESSION brings the user's own words on a card while away mode is on (RISA-6078): the main backlog session or
 * a coordinator, which they write to in a check-in. A lead never does.
 */
export const bringsTheirWords = (session: Talker): boolean =>
  isMainBacklog(session) || session.kind === COORDINATOR_KIND;

/**
 * Whose ANSWER to a card is, given by CALLER (null: no session) while AWAY. THEIRS: it comes with the user's own
 * words, from a session that brings them (bringsTheirWords), and is theirs whatever it says. Else, on, only the session named for it answers
 * one, and only to accept it: with one of BUILDS, the card's own build options. A steer or a stop is the user's.
 */
export function cardAnswer({
  away,
  caller,
  answer,
  builds,
  theirs = false,
}: {
  away: AwayMode | null;
  caller: ProjectSession | null;
  answer: string;
  builds: readonly string[];
  theirs?: boolean;
}): CardAnswer {
  if (!away?.on || !caller || theirs) return { as: "user" };
  const { cards } = away;
  if (!cards)
    return { as: "refused", why: "away mode is on and cards wait for the user: leave it for their return" };
  const named = `${cards.project}/${cards.session}`;
  if (cards.project !== caller.project || cards.session !== caller.session)
    return {
      as: "refused",
      why: `away mode is on and only ${named} accepts cards: leave it to that session`,
    };
  if (!builds.includes(answer.trim()))
    return {
      as: "refused",
      why: `away mode lets ${named} accept a card, with ${builds.map((b) => `"${b}"`).join(" or ")}, and nothing else: a steer or a stop waits for the user`,
    };
  return { as: "accepted", by: cards };
}
