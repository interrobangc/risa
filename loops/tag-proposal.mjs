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
//                         older than its landing), then one question (asks.mjs createAsk:
//                         topic `risa-tag`, session `dispatch`, options "Tag v<x>" and "Not
//                         yet", never defaulting, `blocks: "no"`, `push` as `risa ask` sets
//                         it for a headless asker: "go-between" while one is live, else
//                         "dispatcher"), kept in the state as `tagProposal: { ask, version,
//                         ids, at }` (a "Not yet"'s `notYet` kept beside it). It catches its
//                         own errors (a down hub among them): one line, no state changed, the
//                         next tick tries again.
//   tagHere(env)          whether this checkout's config is Risa's own (`tool.self`)
//
//   shipBrief(version, ids, answered)   the brief of the ship task a yes opens, its directive
//                         under `## From the user` (the yes quoted, dated): `risa ship <x> --by user`
//                         from the main checkout, the version re-derived if a breaking commit
//                         landed since, `risa doc ship` on a refusal, anything else off the path
//                         to the coordinator, and the drafted _Unreleased_ lines quoted in its
//                         report (the yes tags them unread)
//   answerStep(p, g, opts)   the answer, beside tagStep under the same conditions: the open
//                         proposal's ask (asks.mjs getAsk). "Not yet" (or a dismissal, or any
//                         other text) keeps its ids as `notYet` and clears it; "Tag v<x>" writes
//                         shipBrief to a per-version file beside the dispatcher's state and routes
//                         the ship task (session-roles, US 9): with a coordinator live
//                         (coordinator-live.mjs coordinatorLiveIn) one message to the project's own
//                         mailbox (messages.mjs createMessage, store id
//                         `ship-v<x>-<proposal>-<refiles>`, so a step repeated before the state
//                         write posts once, and a later proposal's yes for the same version
//                         posts afresh) asking it to run
//                         `risa session request task ship-v<x-y-z> --brief <file> --model sonnet`;
//                         with none, that `task` request filed here (sessions/session-requests.ts
//                         createRequest). It keeps `ship: { version, proposal, via, brief,
//                         request, at, refiles }` (`proposal`: the proposal's ask id) (`via`: coordinator or request) until a `v*` tag at or above
//                         <x> exists; while none does and the task isn't in hand (its session
//                         `backlog-ship-v<x-y-z>` live, a request for it pending or opened within
//                         START_GRACE_MS), it routes again by liveness an hour after the last
//                         route, at most twice; an hour after the second, a signal report
//                         (signal.mjs, key `ship-v<x>`) and `ship` cleared, so the next proposal
//                         starts afresh. The brief file goes when `ship` clears. An open proposal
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
import { archiveText, backlogText } from "../backlog/backlog-home.mjs";
import { parse } from "../backlog/format.mjs";
import {
  goBetweenLive,
  createAsk as createAskDefault,
  dismissAsk as dismissAskDefault,
  getAsk as getAskDefault,
} from "./asks.mjs";
import { backlogIds, loadConfig, storeNameOf } from "./config.mjs";
import { coordinatorLiveIn } from "./coordinator-live.mjs";
import { DISPATCH_SESSION } from "./dispatch/dispatch-pick.mjs";
import { START_GRACE_MS } from "./dispatch/keep-alive.mjs";
import { compareVersions, versionParts } from "./link-check.mjs";
import { pinRequestName } from "./landing/pin-bump.ts";
import { createMessage, ownMailbox } from "./messages.mjs";
import { itemsBetween } from "./landing/releases.ts";
import {
  createRequest as createRequestDefault,
  readRequests as readRequestsDefault,
  sessionNameOf,
} from "./sessions/session-requests.ts";
import { sessionsDirOf } from "./sessions.mjs";
import { signalReport } from "./signal.mjs";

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
 * @param {string} lastTag @param {boolean} breaking @returns {string}
 */
export function nextVersion(lastTag, breaking) {
  const parts = versionParts(lastTag);
  if (!parts) throw new Error(`not a version: ${lastTag}`);
  const [major, minor, patch] = /** @type {number[]} */ (parts.slice(0, 3));
  if (!breaking) return `${major}.${minor}.${patch + 1}`;
  return major >= 1 ? `${major + 1}.0.0` : `${major}.${minor + 1}.0`;
}

/**
 * Whether any of MESSAGES (whole commit messages, subject first) is breaking: a
 * `<type>(<scope>)!:` subject, or a `BREAKING CHANGE:` line in its body.
 * @param {string[]} messages
 */
export const breakingSince = (messages) =>
  messages.some((m) => {
    const [subject = "", ...body] = m.split("\n");
    return (
      /^\w+(\([^)]*\))?!:/.test(subject.trim()) || body.some((l) => /^BREAKING[ -]CHANGE:/.test(l.trim()))
    );
  });

/**
 * Whether the proposal is due, and what it proposes. Pure.
 * @param {{ fixes: { id: string, title?: string, at: number }[], lastTag: string | null,
 *   breaking: boolean, open: boolean, notYet?: string[] | null, now: number }} facts
 * @returns {{ version: string, ids: string[], breaking: boolean } | null}
 */
export function proposalDue({ fixes, lastTag, breaking, open, notYet, now }) {
  if (open || !lastTag || !fixes.length) return null;
  const seen = new Set(notYet ?? []);
  if (fixes.every((f) => seen.has(f.id))) return null;
  const newest = Math.max(...fixes.map((f) => f.at));
  if (!(now - newest >= SETTLE_MS)) return null;
  return { version: nextVersion(lastTag, breaking), ids: fixes.map((f) => f.id), breaking };
}

/** The question's text. @param {{ version: string, lastTag: string, breaking: boolean, fixes: { id: string, title?: string }[] }} a */
export function proposalText({ version, lastTag, breaking, fixes }) {
  const list = fixes.map((f) => (f.title ? `${f.id} (${f.title})` : f.id)).join(", ");
  const major = (versionParts(lastTag)?.[0] ?? 0) >= 1;
  const why = !breaking
    ? `a patch: nothing since ${lastTag} is breaking`
    : `a ${major ? "major" : "minor"}: a commit since ${lastTag} is breaking`;
  return `Tag Risa v${version}? The fixes landed since ${lastTag}: ${list}. It is ${why}.`;
}

/** Whether ENV's project config is Risa's own (`tool.self`); false when it can't be read. */
export function tagHere(/** @type {NodeJS.ProcessEnv} */ env = process.env) {
  try {
    return loadConfig({ env }).config.tool?.self === true;
  } catch {
    return false;
  }
}

/**
 * The project's backlog items, the archive's too, as `risa ship` reads them.
 * @param {Record<string, any>} config @param {string} main
 * @returns {{ id: string, type?: string, title?: string, notify?: string }[]}
 */
export function backlogItems(config, main) {
  return [backlogText(config, main), archiveText(config, main)].flatMap((t) =>
    t === null ? [] : parse(t, { lenient: true }).items,
  );
}

/**
 * Re-reads the dispatcher's state FILE, applies FN and writes it atomically, as
 * dispatch.mjs updateState does (not imported: dispatch.mjs imports this module).
 * @param {string} file @param {(s: Record<string, any>) => void} fn
 */
function updateStateFile(file, fn) {
  let s = {};
  try {
    s = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    /* none yet */
  }
  fn(s);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * The newest `v*` tag merged into REF, or null.
 * @param {(args: string[]) => string} git @param {string} ref
 */
export function newestTag(git, ref) {
  const tags = git(["tag", "--list", "v*", "--merged", ref])
    .split("\n")
    .map((t) => t.trim())
    .filter((t) => versionParts(t));
  return tags.sort(compareVersions).at(-1) ?? null;
}

/**
 * Each id's landing time (ms): the newest first-parent commit on REF since TAG naming it;
 * failing that, the newest commit naming it.
 * @param {(args: string[]) => string} git @param {string} tag @param {string} ref
 * @param {string[]} wanted @param {ReturnType<typeof backlogIds>} ids
 */
export function landedAt(git, tag, ref, wanted, ids) {
  const find = new RegExp(`\\b${ids.lookupPattern}\\b`, "gi");
  /** @type {Map<string, number>} */
  const at = new Map();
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
 * @param {{ main: string, asks: string, state: string }} p
 * @param {{ state: Record<string, any>, records?: { name: string, record: Record<string, any>, live: boolean }[],
 *   facts: { now: number } }} g
 * @param {{ env?: NodeJS.ProcessEnv, out: (l: string) => void, git?: (args: string[]) => string,
 *   now?: number, ref?: string, config?: Record<string, any>,
 *   items?: () => { id: string, type?: string, title?: string, notify?: string }[],
 *   sessions?: { name: string, kind?: string, live: boolean }[],
 *   createAsk?: typeof createAskDefault,
 *   update?: (fn: (s: Record<string, any>) => void) => void }} opts
 */
export function tagStep(p, g, opts) {
  const {
    env = process.env,
    out,
    ref = "main",
    createAsk = createAskDefault,
    update = (/** @type {(s: Record<string, any>) => void} */ fn) => updateStateFile(p.state, fn),
  } = opts;
  const now = opts.now ?? g.facts.now;
  const prior = g.state.tagProposal ?? null;
  if (prior?.ask || prior?.ship) return; // one open proposal or ship at a time: its answer or tag clears it
  try {
    const git =
      opts.git ??
      ((/** @type {string[]} */ args) =>
        execFileSync("git", args, { cwd: p.main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    const lastTag = newestTag(git, ref);
    if (!lastTag) return;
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
    const breaking = breakingSince(messages.map((m) => m.replace(/^\n+/, "")));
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

/** The ship request's name for VERSION: `ship-v0-1-1` (pinRequestName's form). */
export const shipRequestName = (/** @type {string} */ version) =>
  pinRequestName(version).replace(/^pin-/, "ship-");

/**
 * The brief of the ship task a "Tag v<VERSION>" answer opens, for the fixes IDS, the yes
 * given at ANSWERED (ISO). Its directive sits under `## From the user`: the task prompt reads
 * only that heading's lines as the user's word, the rest as context.
 * @param {string} version @param {string[]} ids @param {string | null} [answered]
 */
export function shipBrief(version, ids, answered = null) {
  const day = answered ? String(answered).slice(0, 10) : null;
  return [
    `# Ship Risa v${version}`,
    "",
    `The tag proposal (asks topic \`${TAG_TOPIC}\`) asked to tag the fixes ${ids.join(", ")};`,
    "on the user's yes the coordinator opened this task (or, with none live, the dispatcher).",
    "",
    "## From the user",
    "",
    `> Tag v${version}${day ? ` (the user's answer, ${day})` : " (the user's answer)"}`,
    "",
    `Ship Risa v${version} now, unattended; this yes is the user's word to ship:`,
    "",
    "1. Work in the main checkout, never a worktree, with `main` up to date (`git pull --ff-only`).",
    "2. Re-derive the version: if a commit since the newest `v*` tag is breaking (`!` or",
    `   \`BREAKING CHANGE:\`), ship the next minor (the next major from 1.0) instead of ${version},`,
    "   and say so in your report.",
    `3. \`risa ship ${version} --by user\` (or the re-derived version). It drafts an empty`,
    "   _Unreleased_ from the commits since the last tag.",
    "4. On a refusal or a failure, follow `risa doc ship` (a rerun resumes). Anything that",
    "   doesn't clear by its steps, or any question, goes to the coordinator (with",
    "   `coordinator: none`, a `risa ask`): stop and wait for its answer; never edit a file.",
    '5. Report the outcome (`risa ask --topic ship --report "…"`), quoting the drafted',
    "   _Unreleased_ lines of the release's CHANGELOG.md: the yes tags them unread, and a wrong",
    "   line is fixed in the next release. Then `risa bye`.",
    "",
  ].join("\n");
}

/** The ship brief's file for VERSION, kept beside the dispatcher's state FILE until the ship clears. */
export const shipBriefFile = (/** @type {string} */ state, /** @type {string} */ version) =>
  join(dirname(state), `.${shipRequestName(version)}-brief.md`);

/**
 * The coordinator's message's store id: one per version, proposal and route, so a repeat posts
 * once and a later proposal's yes for the same version posts afresh (the mailbox dedups a store
 * id against its done messages too). @param {string} version @param {string} proposal @param {number} refiles
 */
export const shipStoreId = (version, proposal, refiles) => `ship-v${version}-${proposal}-${refiles}`;

/**
 * The message asking the coordinator to open the ship task: the user's yes quoted, the
 * exact request line. @param {string} version @param {string} brief @param {string | null} answered
 */
export function shipMessage(version, brief, answered) {
  const day = answered ? ` (${String(answered).slice(0, 10)})` : "";
  return (
    `The user answered the tag proposal${day}: "Tag v${version}". Open the ship task, ` +
    `unless one is open: risa session request task ${shipRequestName(version)} --brief ${brief} --model sonnet`
  );
}

/** Whether a `v*` tag at or above VERSION exists. @param {(args: string[]) => string} git @param {string} version */
function tagged(git, version) {
  const newest = git(["tag", "--list", "v*"])
    .split("\n")
    .map((t) => t.trim())
    .filter((t) => versionParts(t))
    .sort(compareVersions)
    .at(-1);
  return !!newest && compareVersions(newest, `v${version}`) >= 0;
}

/**
 * The dispatcher's answer step (see the header). Run it beside tagStep, under its conditions.
 * @param {{ main: string, asks: string, state: string, requests: string, sessions?: string }} p
 * @param {{ state: Record<string, any>, records?: { name: string, record: Record<string, any>, live: boolean }[],
 *   facts: { now: number } }} g
 * @param {{ env?: NodeJS.ProcessEnv, out: (l: string) => void, git?: (args: string[]) => string,
 *   now?: number, sessions?: { name: string, live: boolean }[],
 *   getAsk?: typeof getAskDefault, dismissAsk?: typeof dismissAskDefault,
 *   createRequest?: typeof createRequestDefault, readRequests?: typeof readRequestsDefault,
 *   coordinatorLive?: () => boolean,
 *   message?: (m: { storeId: string, text: string, now: number }) => unknown,
 *   signal?: typeof signalReport,
 *   update?: (fn: (s: Record<string, any>) => void) => void }} opts
 */
export function answerStep(p, g, opts) {
  const {
    env = process.env,
    out,
    getAsk = getAskDefault,
    dismissAsk = dismissAskDefault,
    createRequest = createRequestDefault,
    readRequests = readRequestsDefault,
    signal = signalReport,
    update = (/** @type {(s: Record<string, any>) => void} */ fn) => updateStateFile(p.state, fn),
  } = opts;
  const now = opts.now ?? g.facts.now;
  const coordinatorLive =
    opts.coordinatorLive ?? (() => coordinatorLiveIn(p.sessions ?? sessionsDirOf(p.main), now));
  const message =
    opts.message ??
    ((/** @type {{ storeId: string, text: string, now: number }} */ m) => {
      const project = storeNameOf(loadConfig({ env }).config);
      const machine = env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";
      return createMessage(ownMailbox(p.main, env), {
        from: { project, machine, session: DISPATCH_SESSION },
        to: project,
        ...m,
      });
    });
  const prior = g.state.tagProposal ?? null;
  if (!prior?.ask && !prior?.ship) return;
  const git =
    opts.git ??
    ((/** @type {string[]} */ args) =>
      execFileSync("git", args, { cwd: p.main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  /** Keeps only the "Not yet" ids (and EXTRA) in the proposal's state. @param {Record<string, any>} extra */
  const keep = (extra) =>
    update((s) => {
      const notYet = s.tagProposal?.notYet;
      s.tagProposal = { ...(notYet ? { notYet } : {}), ...extra };
      if (!Object.keys(s.tagProposal).length) delete s.tagProposal;
    });
  /** Clears the ship (and its brief file). @param {string} version */
  const clear = (version) => {
    keep({});
    rmSync(shipBriefFile(p.state, version), { force: true });
  };
  /**
   * Routes the ship task by the coordinator's liveness now: a message for it to open the task,
   * or the task's request filed here. Null (one line said) when refused.
   * @param {string} version @param {string} proposal @param {string[]} ids @param {string | null} answered
   * @param {number} refiles
   * @returns {{ via: "coordinator" | "request", brief: string, request: string | null } | null}
   */
  const route = (version, proposal, ids, answered, refiles) => {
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
        model: "sonnet",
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
  const routed = (/** @type {{ via: string, request: string | null }} */ r) =>
    r.via === "coordinator" ? "the coordinator asked to open it" : `request ${r.request} filed`;
  /** Whether the ship task is in hand: its session live, a request for it pending or just opened. @param {string} version */
  const inHand = (version) => {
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
      if (tagged(git, version)) {
        clear(version);
        out(`tag v${version}: tagged; the ship is done`);
        return;
      }
      if (inHand(version)) return;
      if (now - Date.parse(at) < REFILE_MS) return;
      if (refiles >= MAX_REFILES) {
        signal(
          {
            source: "tag",
            key: `ship-v${version}`,
            what: `the ship of v${version} the user said yes to didn't tag after ${MAX_REFILES + 1} routes`,
            evidence: `the last route (${via}${request ? `, request ${request}` : ""}) left no tag v${version} and no ship task in hand`,
          },
          { env, cwd: p.main, now },
        );
        clear(version);
        out(
          `tag v${version}: no tag after ${MAX_REFILES} refiles; reported, the next proposal starts afresh`,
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
