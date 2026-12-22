// The tag proposal (self-healing-3, US 1-3): Risa's own dispatcher, on the machine holding
// its home with the work switch on, asks the user once whether to tag the fixes landed since
// the last release, once the newest of them has settled on `main` for an hour.
//
//   nextVersion(lastTag, breaking)   the next patch of LASTTAG; breaking: the next minor below
//                         1.0, the next major from 1.0
//   breakingSince(messages)   whether a commit message is breaking: a `<type>(<scope>)!:`
//                         subject or a `BREAKING CHANGE:` line in its body
//   proposalDue({ fixes, lastTag, breaking, open, notYet, now })   pure: `{ version, ids,
//                         breaking }` once there are fixes (`{ id, title, at }`, `at` the
//                         landing time in ms), some not in NOTYET (the ids a "Not yet" saw),
//                         the newest landed at least an hour ago and no proposal is OPEN;
//                         else null (no tag yet: null)
//   tagStep(p, g, opts)   the dispatcher's step: the newest `v*` tag on `main`, the ids named
//                         since it (landing/releases.ts itemsBetween) whose item (backlog and archive)
//                         is a `bug` or has `notify`, each one's landing time (the newest
//                         first-parent commit on `main` naming it: a slice commit can be days
//                         older than its landing), then one question (asks.ts createAsk:
//                         topic `risa-tag`, session `dispatch`, options "Tag v<x>" and "Not
//                         yet", never defaulting, `blocks: "no"`, `push` as `risa ask` sets
//                         it for a headless asker: "go-between" while one is live, else
//                         "dispatcher"), kept in the state as `tagProposal: { ask, version,
//                         ids, at }` (a "Not yet"'s `notYet` kept beside it). It waits, one
//                         line, while a ship holds the ship lock (shipHeld: one the dispatcher
//                         didn't route) or origin holds a `v*` tag above `main`'s newest (a ship's
//                         release branch not merged back yet; an unread origin doesn't wait). It
//                         catches its own errors (a down hub among them): one line, no state
//                         changed, the next tick tries again.
//   shipHeld(dir)         `{ version, pid }` while DIR's ship lock names a live pid, or a dead
//                         ship's live `hook=<pid>` (pid: the hook's) (an empty or unparsable lock
//                         too, as ship.ts takeLock treats it), else null
//   newestOriginTag(git)  origin's newest `v*` tag (the local tags with no `origin`), null, or
//                         "unknown" when origin can't be read
//   tagHere(env)          whether this checkout's config is Risa's own (`tool.self`)
//
//   shipBrief(version, ids, answered)   the brief of the ship task a yes opens, its directive
//                         under `## From the user` (the yes quoted, dated): `risa ship <x> --by user`
//                         from the main checkout, the version re-derived if a breaking commit
//                         landed since, `risa doc ship` on a refusal, anything else off the path
//                         to the coordinator, and the drafted _Unreleased_ lines quoted in its
//                         report (the yes tags them unread)
//   shipTaskYes(session, version, asks)   whether SESSION is the ship task a yes opens for VERSION
//                         and ASKS hold the user's own "Tag v<VERSION>" to a proposal: what
//                         `risa ship --by user` passes it on (ship-starter.ts, RISA-4560)
//   answerStep(p, g, opts)   the answer, beside tagStep under the same conditions: the open
//                         proposal's ask (asks.ts getAsk). "Not yet" (or a dismissal, or any
//                         other text) keeps its ids as `notYet` and clears it; "Tag v<x>" writes
//                         shipBrief to a per-version file beside the dispatcher's state and routes
//                         the ship task (session-roles, US 9): with a coordinator live
//                         (coordinator-live.ts coordinatorLiveIn) one message to the project's own
//                         mailbox (message.ts deliverLocal, store id
//                         `ship-v<x>-<proposal>-<refiles>`, so a step repeated before the state
//                         write posts once, and a later proposal's yes for the same version
//                         posts afresh) asking it to run
//                         `risa session request task ship-v<x-y-z> --brief <file> --model <a task's>`;
//                         with none, that `task` request filed here (sessions/session-requests.ts
//                         createRequest). It keeps `ship: { version, proposal, via, brief,
//                         request, at, refiles }` (`proposal`: the proposal's ask id) (`via`: coordinator or request) until a `v*` tag at or above
//                         <x> exists; while none does and the task isn't in hand (its session
//                         `backlog-ship-v<x-y-z>` live, a request for it pending or opened within
//                         START_GRACE_MS), it routes again by liveness an hour after the last
//                         route, at most twice, except that a coordinator still live is asked once
//                         per route and not again while it lives (it may hold the ship on purpose;
//                         its death re-routes); an hour after the second refile, or three hours
//                         after a route a live coordinator still holds, a signal report
//                         (signal.ts, key `ship-v<x>`) and, once it is sent, a duplicate or
//                         off, `ship` cleared, so the next proposal starts afresh (a refused or
//                         failed report keeps `ship`, one line, and the next tick reports again).
//                         The tag is read on origin (`git ls-remote --tags`: ship tags before it
//                         pushes, so a local tag from a failed push isn't done), the local tags
//                         with no `origin` remote; an origin that can't be read keeps `ship`,
//                         one line. The brief file goes when `ship` clears. An open proposal
//                         a hand-cut tag passed is dismissed (as `risa asks --done` does) and
//                         cleared. A refused post or request, or a down hub, logs one line and
//                         changes nothing: the next tick tries again.
//
// Git, the items, the sessions, the asks, the requests, the coordinator's liveness, the
// message and the signal are injected in tests.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { archiveText, backlogText } from "../../backlog/backlog-home.ts";
import { parse } from "../../backlog/format.ts";
import {
  type Ask,
  decidedForYou,
  goBetweenLive,
  createAsk as createAskDefault,
  dismissAsk as dismissAskDefault,
  getAsk as getAskDefault,
} from "../asks/asks.ts";
import { backlogIds, loadConfig, storeNameOf } from "../config/config.ts";
import { coordinatorLiveIn } from "../sessions/coordinator-live.ts";
import { DISPATCH_SESSION } from "../dispatch/dispatch-pick.ts";
import { describe } from "../roles/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { START_GRACE_MS } from "../dispatch/keep-alive.ts";
import { compareVersions, versionParts } from "./link-check.ts";
import { pinName } from "./pin-bump.ts";
import { deliverLocal } from "../asks/message.ts";
import { ownMailbox } from "../asks/messages.ts";
import { itemsBetween } from "./releases.ts";
import {
  createRequest as createRequestDefault,
  readRequests as readRequestsDefault,
  sessionNameOf,
} from "../sessions/session-requests.ts";
import { sessionsDirOf } from "../sessions/sessions.ts";
import { signalReport } from "../asks/signal.ts";

/** A git runner: the args, its stdout. */
export type Git = (args: string[]) => string;
/** How long one git call in the dispatcher's tick may run: origin's lookup must not hold the tick. */
export const GIT_BOUND_MS = 10_000;

/**
 * The tick's git runner in CWD: killed past BOUNDMS (it throws, so a hung origin or credential
 * helper reads as an unread origin), and never prompting for credentials.
 */
export const boundedGit =
  (cwd: string, boundMs = GIT_BOUND_MS): Git =>
  (args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: boundMs,
      killSignal: "SIGKILL",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
/** A change to the dispatcher's state. */
type StateFn = (s: Record<string, any>) => void;
/** A backlog item as the proposal reads it. */
type BacklogItem = { id: string; type?: string; title?: string; notify?: string };
/** What a step reads of the tick: the state, the session records, the time. */
type StepFacts = {
  state: Record<string, any>;
  records?: { name: string; record: Record<string, any>; live: boolean }[];
  facts: { now: number };
};
/** The coordinator's message: its store id, text and time. */
type ShipMessage = { storeId: string; text: string; now: number };

/** The proposal's asks topic. */
export const TAG_TOPIC = "risa-tag";
/** The answer that waits for further fixes. */
export const NOT_YET = "Not yet";
/** How long the newest fix settles on `main` before the proposal. */
export const SETTLE_MS = 3_600_000;
/** How long after a ship request's filing it may be filed again. */
export const REFILE_MS = 3_600_000;
/** How many times a ship request is filed again before the signal. */
export const MAX_REFILES = 2;

/**
 * The version after LASTTAG: its next patch, or, when BREAKING, its next minor below 1.0 and
 * its next major from 1.0. Throws on a tag that isn't a version.
 */
export function nextVersion(lastTag: string, breaking: boolean): string {
  const parts = versionParts(lastTag);
  if (!parts) throw new Error(`not a version: ${lastTag}`);
  const [major, minor, patch] = parts.slice(0, 3) as number[];
  if (!breaking) return `${major}.${minor}.${patch + 1}`;
  return major >= 1 ? `${major + 1}.0.0` : `${major}.${minor + 1}.0`;
}

/**
 * Whether any of MESSAGES (whole commit messages, subject first) is breaking: a
 * `<type>(<scope>)!:` subject, or a `BREAKING CHANGE:` line in its body.
 */
export const breakingSince = (messages: string[]) =>
  messages.some((m) => {
    const [subject = "", ...body] = m.split("\n");
    return (
      /^\w+(\([^)]*\))?!:/.test(subject.trim()) || body.some((l) => /^BREAKING[ -]CHANGE:/.test(l.trim()))
    );
  });

/** Whether the proposal is due, and what it proposes. Pure. */
export function proposalDue({
  fixes,
  lastTag,
  breaking,
  open,
  notYet,
  now,
}: {
  fixes: { id: string; title?: string; at: number }[];
  lastTag: string | null;
  breaking: boolean;
  open: boolean;
  notYet?: string[] | null;
  now: number;
}): { version: string; ids: string[]; breaking: boolean } | null {
  if (open || !lastTag || !fixes.length) return null;
  const seen = new Set(notYet ?? []);
  if (fixes.every((f) => seen.has(f.id))) return null;
  const newest = Math.max(...fixes.map((f) => f.at));
  if (!(now - newest >= SETTLE_MS)) return null;
  return { version: nextVersion(lastTag, breaking), ids: fixes.map((f) => f.id), breaking };
}

/** The question's text. */
export function proposalText({
  version,
  lastTag,
  breaking,
  fixes,
}: {
  version: string;
  lastTag: string;
  breaking: boolean;
  fixes: { id: string; title?: string }[];
}) {
  const list = fixes.map((f) => (f.title ? `${f.id} (${f.title})` : f.id)).join(", ");
  const major = ((versionParts(lastTag)?.[0] as number | undefined) ?? 0) >= 1;
  const why = !breaking
    ? `a patch: nothing since ${lastTag} is breaking`
    : `a ${major ? "major" : "minor"}: a commit since ${lastTag} is breaking`;
  return `Tag Risa v${version}? The fixes landed since ${lastTag}: ${list}. It is ${why}.`;
}

/** Whether ENV's project config is Risa's own (`tool.self`); false when it can't be read. */
export function tagHere(env: NodeJS.ProcessEnv = process.env) {
  try {
    return loadConfig({ env }).config.tool?.self === true;
  } catch (e) {
    console.error(`tag-proposal: config unread: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** The project's backlog items, the archive's too, as `risa ship` reads them. */
export function backlogItems(config: Record<string, any>, main: string): BacklogItem[] {
  return [backlogText(config, main), archiveText(config, main)].flatMap((t) =>
    t === null ? [] : parse(t, { lenient: true }).items,
  );
}

/**
 * Re-reads the dispatcher's state FILE, applies FN and writes it atomically, as
 * dispatch.mjs updateState does (not imported: dispatch.mjs imports this module).
 */
function updateStateFile(file: string, fn: StateFn) {
  let s: Record<string, any> = {};
  try {
    s = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // A missing file is "none yet".
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`tag-proposal: dispatcher state unread: ${e instanceof Error ? e.message : String(e)}`);
  }
  fn(s);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Whether PID names a live process (EPERM: alive, another user's; anything else: dead). */
const pidLive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * The running ship in DIR (the ships folder): `{ version, pid }` while its `.lock` (ship.ts
 * takeLock's `<pid> <version> [hook=<pid>]` line) names a live pid, or names a dead ship whose
 * `hook=<pid>` is live (pid: the hook's; takeLock refuses then too, RISA-1097, RISA-3861); an
 * empty or unparsable lock is held too (pid 0), as takeLock treats it; a missing lock, or one
 * whose pid and hook (if any) are dead, is none.
 */
export function shipHeld(dir: string): { version: string; pid: number } | null {
  let text: string;
  try {
    text = readFileSync(join(dir, ".lock"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const [word = "", version = "?", ...rest] = text.trim().split(/\s+/);
  const pid = Number(word);
  if (!Number.isInteger(pid) || pid <= 0) return { version, pid: 0 };
  if (pidLive(pid)) return { version, pid };
  // The words after the version, parsed as ship.ts lockHolder does (kept local: no ship.ts import).
  const hook = Number(/^hook=(\d+)$/.exec(rest.find((w) => w.startsWith("hook=")) ?? "")?.[1] ?? 0);
  return hook > 0 && pidLive(hook) ? { version, pid: hook } : null;
}

/** The newest `v*` tag merged into REF, or null. */
export function newestTag(git: Git, ref: string) {
  const tags = git(["tag", "--list", "v*", "--merged", ref])
    .split("\n")
    .map((t) => t.trim())
    .filter((t) => versionParts(t));
  return tags.sort(compareVersions).at(-1) ?? null;
}

/**
 * Each id's landing time (ms): the newest first-parent commit on REF since TAG naming it;
 * failing that, the newest commit naming it.
 */
export function landedAt(
  git: Git,
  tag: string,
  ref: string,
  wanted: string[],
  ids: ReturnType<typeof backlogIds>,
) {
  const find = new RegExp(`\\b${ids.lookupPattern}\\b`, "gi");
  const at = new Map<string, number>();
  for (const firstParent of [true, false]) {
    const log = git([
      "log",
      ...(firstParent ? ["--first-parent"] : []),
      "--format=%ct%x09%s",
      `${tag}..${ref}`,
      "--",
    ]);
    for (const line of log.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const when = Number(line.slice(0, tab)) * 1000;
      for (const m of line.slice(tab + 1).matchAll(find)) {
        const id = ids.normalize(m[0]);
        if (wanted.includes(id) && !at.has(id)) at.set(id, when);
      }
    }
    if (wanted.every((id) => at.has(id))) break;
  }
  return at;
}

/**
 * The dispatcher's tag proposal step (see the header). Run it only in Risa's own checkout,
 * where the home gate lets work start, with the work switch on, never on a dry run.
 */
export function tagStep(
  p: { main: string; asks: string; state: string },
  g: StepFacts,
  opts: {
    env?: NodeJS.ProcessEnv;
    out: (l: string) => void;
    git?: Git;
    now?: number;
    ref?: string;
    config?: Record<string, any>;
    items?: () => BacklogItem[];
    sessions?: { name: string; kind?: string; live: boolean }[];
    createAsk?: typeof createAskDefault;
    update?: (fn: StateFn) => void;
  },
) {
  const {
    env = process.env,
    out,
    ref = "main",
    createAsk = createAskDefault,
    update = (fn: StateFn) => updateStateFile(p.state, fn),
  } = opts;
  const now = opts.now ?? g.facts.now;
  const prior = g.state.tagProposal ?? null;
  if (prior?.ask || prior?.ship) return; // one open proposal or ship at a time: its answer or tag clears it
  try {
    // A ship the dispatcher didn't route holds the lock: RISA_SHIPS_DIR, else the main checkout's
    // .loops/.ships (ship.ts's shipsDir rule, not imported: ship.ts imports this module).
    const ships = env.RISA_SHIPS_DIR || join(env.RISA_MAIN || p.main, ".loops", ".ships");
    const held = shipHeld(ships);
    if (held) {
      out(`tag proposal waits: ship v${held.version.replace(/^v/, "")} is running`);
      return;
    }
    const git = opts.git ?? boundedGit(p.main);
    const lastTag = newestTag(git, ref);
    if (!lastTag) return;
    const onOrigin = newestOriginTag(git);
    // An unread origin must not mute the proposal for good: one line, and it goes on.
    if (onOrigin === "unknown") out("tag proposal: origin's tags couldn't be read; proposing from main's");
    else if (onOrigin && compareVersions(onOrigin, lastTag) > 0) {
      out(`tag proposal waits: ${onOrigin} is tagged but not on main yet`);
      return;
    }
    const config = opts.config ?? loadConfig({ env }).config;
    const ids = backlogIds(config);
    const named = itemsBetween(lastTag, ref, { git, ids });
    if (!named.length) return;
    const items = opts.items ? opts.items() : backlogItems(config, p.main);
    const byId = new Map(items.map((i) => [String(i.id).toUpperCase(), i]));
    const kept = named.flatMap((id) => {
      const item = byId.get(id.toUpperCase());
      return item && (item.type === "bug" || String(item.notify ?? "").trim())
        ? [{ id, title: item.title }]
        : [];
    });
    if (!kept.length) return;
    const at = landedAt(
      git,
      lastTag,
      ref,
      kept.map((f) => f.id),
      ids,
    );
    const fixes = kept.map((f) => ({ ...f, at: at.get(f.id) ?? now }));
    const messages = git(["log", "--format=%B%x00", `${lastTag}..${ref}`, "--"]).split("\0");
    const breaking = breakingSince(messages.map((m: string) => m.replace(/^\n+/, "")));
    const due = proposalDue({ fixes, lastTag, breaking, open: false, notYet: prior?.notYet ?? null, now });
    if (!due) return;
    const sessions =
      opts.sessions ?? (g.records ?? []).map((r) => ({ name: r.name, kind: r.record?.kind, live: r.live }));
    const ask = createAsk(p.asks, {
      kind: "question",
      topic: TAG_TOPIC,
      session: DISPATCH_SESSION,
      text: proposalText({ version: due.version, lastTag, breaking, fixes }),
      options: [`Tag v${due.version}`, NOT_YET],
      recommended: null,
      defaults: false,
      blocks: "no",
      push: goBetweenLive({ sessions }) ? "go-between" : "dispatcher",
      now,
    });
    const record = { ask: ask.id, version: due.version, ids: due.ids, at: new Date(now).toISOString() };
    update(
      (s) =>
        void (s.tagProposal = {
          ...(s.tagProposal?.notYet ? { notYet: s.tagProposal.notYet } : {}),
          ...record,
        }),
    );
    out(`tag proposal: asked ${ask.id} (v${due.version}: ${due.ids.join(", ")})`);
  } catch (e) {
    out(`tag proposal skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The ship request's name for VERSION: `ship-v0-1-1` (pinName's form). */
export const shipRequestName = (version: string) => pinName(version).replace(/^pin-/, "ship-");

/**
 * Whether SESSION is the ship task for VERSION with the user's recorded yes: its name is
 * VERSION's own, and one of ASKS is a tag proposal the user (no default, no triager) answered
 * "Tag v<VERSION>". The name alone never passes. Pure.
 */
export const shipTaskYes = (session: string | null | undefined, version: string, asks: Ask[]) =>
  session === sessionNameOf(shipRequestName(version)) &&
  asks.some(
    (a) =>
      a.topic === TAG_TOPIC &&
      a.session === DISPATCH_SESSION &&
      !!a.answeredAt &&
      a.answer === `Tag v${version}` &&
      !decidedForYou(a),
  );

/**
 * The brief of the ship task a "Tag v<VERSION>" answer opens, for the fixes IDS, the yes
 * given at ANSWERED (ISO). Its directive sits under `## From the user`: the task prompt reads
 * only that heading's lines as the user's word, the rest as context.
 */
export function shipBrief(version: string, ids: string[], answered: string | null = null) {
  const day = answered ? String(answered).slice(0, 10) : null;
  const values = new Map(Object.entries({ version, topic: TAG_TOPIC, ids: ids.join(", "), day: day ?? "" }));
  const text = fragmentText("ship-brief", wordsAt(new URL("./words.md", import.meta.url)), {
    values,
    on: new Set(day ? ["answered"] : []),
  });
  return `${text}\n`;
}

/** The ship brief's file for VERSION, kept beside the dispatcher's state FILE until the ship clears. */
export const shipBriefFile = (state: string, version: string) =>
  join(dirname(state), `.${shipRequestName(version)}-brief.md`);

/**
 * The coordinator's message's store id: one per version, proposal and route, so a repeat posts
 * once and a later proposal's yes for the same version posts afresh (the mailbox dedups a store
 * id against its done messages too).
 */
export const shipStoreId = (version: string, proposal: string, refiles: number) =>
  `ship-v${version}-${proposal}-${refiles}`;

/** The ship task's model: a requested task's. */
const shipModel = () => describe("task", { when: "request" }).model.claude ?? "";

/**
 * The message asking the coordinator to open the ship task: the user's yes quoted, the
 * exact request line.
 */
export function shipMessage(version: string, brief: string, answered: string | null) {
  const day = answered ? ` (${String(answered).slice(0, 10)})` : "";
  return (
    `The user answered the tag proposal${day}: "Tag v${version}". Open the ship task, ` +
    `unless one is open: risa session request task ${shipRequestName(version)} --brief ${brief} --model ${shipModel()}`
  );
}

/**
 * Origin's newest `v*` tag (`release/ship` tags before it pushes, so a local tag alone isn't a
 * ship), or the local tags' with no `origin` remote; null with none; "unknown" when origin
 * can't be read, a timed-out lookup included.
 */
export function newestOriginTag(git: Git): string | null | "unknown" {
  let refs: string[];
  let hasOrigin = true;
  try {
    git(["remote", "get-url", "origin"]);
  } catch {
    // fallback: no origin remote, so the local tags are the record
    hasOrigin = false;
  }
  if (hasOrigin) {
    try {
      refs = git(["ls-remote", "--tags", "origin", "refs/tags/v*"])
        .split("\n")
        .map((l) => (l.split("\t")[1] ?? "").replace(/^refs\/tags\//, "").replace(/\^\{\}$/, ""));
    } catch {
      // fallback: unread origin; the caller says so in one line and keeps the ship
      return "unknown";
    }
  } else refs = git(["tag", "--list", "v*"]).split("\n");
  return (
    refs
      .map((t) => t.trim())
      .filter((t) => versionParts(t))
      .sort(compareVersions)
      .at(-1) ?? null
  );
}

/** Whether a `v*` tag at or above VERSION is on origin (newestOriginTag), or "unknown". */
function tagged(git: Git, version: string): boolean | "unknown" {
  const newest = newestOriginTag(git);
  if (newest === "unknown") return newest;
  return !!newest && compareVersions(newest, `v${version}`) >= 0;
}

/** The dispatcher's answer step (see the header). Run it beside tagStep, under its conditions. */
export function answerStep(
  p: { main: string; asks: string; state: string; requests: string; sessions?: string },
  g: StepFacts,
  opts: {
    env?: NodeJS.ProcessEnv;
    out: (l: string) => void;
    git?: Git;
    now?: number;
    sessions?: { name: string; live: boolean }[];
    getAsk?: typeof getAskDefault;
    dismissAsk?: typeof dismissAskDefault;
    createRequest?: typeof createRequestDefault;
    readRequests?: typeof readRequestsDefault;
    coordinatorLive?: () => boolean;
    message?: (m: ShipMessage) => unknown;
    signal?: typeof signalReport;
    update?: (fn: StateFn) => void;
  },
) {
  const {
    env = process.env,
    out,
    getAsk = getAskDefault,
    dismissAsk = dismissAskDefault,
    createRequest = createRequestDefault,
    readRequests = readRequestsDefault,
    signal = signalReport,
    update = (fn: StateFn) => updateStateFile(p.state, fn),
  } = opts;
  const now = opts.now ?? g.facts.now;
  const coordinatorLive =
    opts.coordinatorLive ?? (() => coordinatorLiveIn(p.sessions ?? sessionsDirOf(p.main), now));
  const message =
    opts.message ??
    ((m: ShipMessage) => {
      const project = storeNameOf(loadConfig({ env }).config);
      const machine = env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";
      return deliverLocal(
        ownMailbox(p.main, env),
        { from: { project, machine, session: DISPATCH_SESSION }, to: project, ...m },
        { env },
      );
    });
  const prior = g.state.tagProposal ?? null;
  if (!prior?.ask && !prior?.ship) return;
  const git = opts.git ?? boundedGit(p.main);
  /** Keeps only the "Not yet" ids (and EXTRA) in the proposal's state. */
  const keep = (extra: Record<string, any>) =>
    update((s) => {
      const notYet = s.tagProposal?.notYet;
      s.tagProposal = { ...(notYet ? { notYet } : {}), ...extra };
      if (!Object.keys(s.tagProposal).length) delete s.tagProposal;
    });
  /** Clears the ship (and its brief file). */
  const clear = (version: string) => {
    keep({});
    rmSync(shipBriefFile(p.state, version), { force: true });
  };
  /**
   * Routes the ship task by the coordinator's liveness now: a message for it to open the task,
   * or the task's request filed here. Null (one line said) when refused.
   */
  const route = (
    version: string,
    proposal: string,
    ids: string[],
    answered: string | null,
    refiles: number,
  ): { via: "coordinator" | "request"; brief: string; request: string | null } | null => {
    const brief = shipBriefFile(p.state, version);
    try {
      mkdirSync(dirname(brief), { recursive: true });
      writeFileSync(brief, shipBrief(version, ids, answered));
      if (coordinatorLive()) {
        message({
          storeId: shipStoreId(version, proposal, refiles),
          text: shipMessage(version, brief, answered),
          now,
        });
        return { via: "coordinator", brief, request: null };
      }
      // A request for it already pending (a repeated step, or the coordinator's) is the route.
      const pending = readRequests(p.requests).find(
        (r) => r.name === shipRequestName(version) && r.state === "pending",
      );
      if (pending) return { via: "request", brief, request: pending.id };
      const r = createRequest(p.requests, {
        name: shipRequestName(version),
        role: "task",
        model: shipModel(),
        brief,
        from: null,
        now,
      });
      return { via: "request", brief, request: r.id };
    } catch (e) {
      out(`tag v${version}: the ship task wasn't routed (${e instanceof Error ? e.message : String(e)})`);
      return null;
    }
  };
  const routed = (r: { via: string; request: string | null }) =>
    r.via === "coordinator" ? "the coordinator asked to open it" : `request ${r.request} filed`;
  /** Whether the ship task is in hand: its session live, a request for it pending or just opened. */
  const inHand = (version: string) => {
    const name = shipRequestName(version);
    const reqs = readRequests(p.requests).filter((r) => r.name === name);
    if (reqs.some((r) => r.state === "pending")) return true;
    if (reqs.some((r) => r.state === "opened" && now - Date.parse(r.doneAt ?? "") < START_GRACE_MS))
      return true;
    const sessions = opts.sessions ?? (g.records ?? []).map((r) => ({ name: r.name, live: r.live }));
    return sessions.some((s) => s.name === sessionNameOf(name) && s.live);
  };
  try {
    if (prior.ship) {
      const { version, via = "request", request, at, ids = [], answered = null, refiles = 0 } = prior.ship;
      // A ship from before the proposal id: its answer's time stands in.
      const proposal = prior.ship.proposal ?? String(answered ?? at);
      const done = tagged(git, version);
      if (done === "unknown") {
        out(`tag v${version}: origin's tags couldn't be read; the ship stays`);
        return;
      }
      if (done) {
        clear(version);
        out(`tag v${version}: tagged; the ship is done`);
        return;
      }
      if (inHand(version)) return;
      // A live coordinator has the ask (it may hold the ship on purpose): asked once per route,
      // never again while it lives; past the whole refile span the signal ends it (RISA-2193).
      const held = via === "coordinator" && coordinatorLive();
      if (held && now - Date.parse(at) < (MAX_REFILES + 1) * REFILE_MS) return;
      if (!held && now - Date.parse(at) < REFILE_MS) return;
      if (held || refiles >= MAX_REFILES) {
        const span = held
          ? `the coordinator held it ${((MAX_REFILES + 1) * REFILE_MS) / 3_600_000} hours`
          : `${MAX_REFILES + 1} routes`;
        const { outcome } = signal(
          {
            source: "tag",
            key: `ship-v${version}`,
            what: `the ship of v${version} the user said yes to didn't tag after ${span}`,
            evidence: `the last route (${via}${request ? `, request ${request}` : ""}) left no tag v${version} and no ship task in hand`,
          },
          { env, cwd: p.main, now },
        );
        // A refused or failed report keeps the ship: the next tick reports again (the key dedupes).
        if (outcome !== "sent" && outcome !== "duplicate" && outcome !== "off") {
          out(`tag v${version}: the report didn't go (${outcome}); trying again next tick`);
          return;
        }
        clear(version);
        out(
          `tag v${version}: no tag after ${held ? span : `${MAX_REFILES} refiles`}; reported, the next proposal starts afresh`,
        );
        return;
      }
      const again = route(version, proposal, ids, answered, refiles + 1);
      if (!again) return;
      keep({
        ship: {
          version,
          proposal,
          ids,
          answered,
          ...again,
          at: new Date(now).toISOString(),
          refiles: refiles + 1,
        },
      });
      out(`tag v${version}: no tag yet; ${routed(again)} again (${refiles + 1} of ${MAX_REFILES})`);
      return;
    }
    const { ask: id, version, ids = [] } = prior;
    const lastTag = newestTag(git, "main");
    if (lastTag && compareVersions(`v${version}`, lastTag) <= 0) {
      try {
        dismissAsk(p.asks, id, { now });
      } catch (e) {
        if (!(e instanceof Error && /already dismissed/.test(e.message))) throw e;
      }
      keep({});
      out(`tag proposal ${id}: ${lastTag} is already tagged; dismissed`);
      return;
    }
    const ask = getAsk(p.asks, id);
    if (ask && !ask.answeredAt && !ask.doneAt) return; // still awaits the user
    if (ask?.answeredAt && ask.answer === `Tag v${version}`) {
      const answered = ask.answeredAt ?? null;
      // A ship already under way for this yes (the backlog session's or the coordinator's task,
      // or a run holding the lock) gets no second task: the kept ship clears on the tag and
      // re-routes after REFILE_MS if that ship dies untagged (RISA-2089).
      const ships = env.RISA_SHIPS_DIR || join(env.RISA_MAIN || p.main, ".loops", ".ships");
      const held = shipHeld(ships);
      if (inHand(version) || (held && held.version.replace(/^v/, "") === version.replace(/^v/, ""))) {
        keep({
          ship: {
            version,
            proposal: id,
            ids,
            answered,
            via: "request",
            brief: shipBriefFile(p.state, version),
            request: null,
            at: new Date(now).toISOString(),
            refiles: 0,
          },
        });
        out(`tag v${version}: the user said yes; the ship is already in hand, so none is routed`);
        return;
      }
      const first = route(version, id, ids, answered, 0);
      if (!first) return;
      keep({
        ship: { version, proposal: id, ids, answered, ...first, at: new Date(now).toISOString(), refiles: 0 },
      });
      out(`tag v${version}: the user said yes; ${routed(first)} (task ${shipRequestName(version)})`);
      return;
    }
    // "Not yet", a dismissal, any other answer or a vanished ask: no yes, so no tag.
    update((s) => void (s.tagProposal = { notYet: ids }));
    out(`tag proposal ${id}: ${ask?.answer ?? (ask ? "dismissed" : "gone")}; waiting for further fixes`);
  } catch (e) {
    out(`tag answer skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}
