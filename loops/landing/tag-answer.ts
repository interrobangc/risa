// The answer to the tag proposal (tag-step.ts): a yes routes the ship task, and is followed until its tag
// is on origin; anything else waits for further fixes.
//
//   answerStep(p, g, opts)   the answer, beside tagStep under the same conditions: the open
//                         proposal's ask (attention's getAsk). "Not yet" (or a dismissal, or any
//                         other text) keeps its ids as `notYet` and clears it; "Tag v<x>" writes
//                         shipBrief to a per-version file beside the dispatcher's state and routes
//                         the ship task (session-roles, US 9): with a coordinator live
//                         (coordinator-live.ts coordinatorLiveIn) one message to the project's own
//                         mailbox (messaging's deliverLocal, store id
//                         `ship-v<x>-<proposal>-<refiles>`, so a step repeated before the state
//                         write posts once, and a later proposal's yes for the same version
//                         posts afresh) asking it to run
//                         `risa session request task ship-v<x-y-z> --brief <file> --model <a task's>`;
//                         with none, that `task` request filed here (sessions/request-store.ts
//                         createRequest). It keeps `ship: { version, proposal, via, brief,
//                         request, at, refiles }` (`proposal`: the proposal's ask id) (`via`: coordinator or request) until a `v*` tag at or above
//                         <x> exists; while none does and the task isn't in hand (its session
//                         `task-ship-v<x-y-z>` live, a request for it pending or opened within
//                         STARTGRACEMS), it routes again by liveness an hour after the last
//                         route, at most twice, except that a coordinator still live is asked once
//                         per route and not again while it lives (it may hold the ship on purpose;
//                         its death re-routes); an hour after the second refile, or three hours
//                         after a route a live coordinator still holds, a signal report
//                         (SIGNAL, key `ship-v<x>`) and, once it is sent, a duplicate or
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
// The dispatcher hands in its session's name (ASKER), how long an opened task has to come up
// (STARTGRACEMS), its report (SIGNAL) and its state's writer (UPDATE). Git, the sessions, the asks, the
// requests, the coordinator's liveness and the message are injected in tests.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { dismissAsk as dismissAskDefault, getAsk as getAskDefault } from "../attention/door.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { deliverLocal, ownMailbox } from "../messaging/door.ts";
import {
  coordinatorLiveIn,
  createRequest as createRequestDefault,
  readRequests as readRequestsDefault,
  sessionsDirOf,
} from "../sessions/door.ts";
import { compareVersions } from "../shared/versions.ts";
import { tagVersion } from "./tag-rules.ts";
import type { ReportSignal } from "./report-signal.ts";
import { shipsDirOf } from "./ship-place.ts";
import {
  isShipTask,
  shipBrief,
  shipBriefFile,
  shipMessage,
  shipModel,
  shipRequestName,
  shipStoreId,
} from "./ship-request.ts";
import { type Git, boundedGit, newestTag, shipHeld, tagged } from "./tag-facts.ts";
import type { StateFn, StepFacts } from "./tag-step.ts";

/** The coordinator's message: its store id, text and time. */
type ShipMessage = { storeId: string; text: string; now: number };

/** How long after a ship request's filing it may be filed again. */
export const REFILE_MS = 3_600_000;
/** How many times a ship request is filed again before the signal. */
export const MAX_REFILES = 2;

/** Whether R asks for VERSION's ship task: a researcher or a backlog session of that name is none. */
const isShipRequest = (r: { name: string; role?: string }, version: string) =>
  r.role === "task" && r.name === shipRequestName(version);

/** The dispatcher's answer step (see the header). Run it beside tagStep, under its conditions. */
export function answerStep(
  p: { main: string; asks: string; state: string; requests: string; sessions?: string },
  g: StepFacts,
  opts: {
    asker: string;
    startGraceMs: number;
    signal: ReportSignal;
    update: (fn: StateFn) => void;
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
  },
) {
  const {
    env = process.env,
    asker,
    startGraceMs,
    signal,
    update,
    out,
    getAsk = getAskDefault,
    dismissAsk = dismissAskDefault,
    createRequest = createRequestDefault,
    readRequests = readRequestsDefault,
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
        { from: { project, machine, session: asker }, to: project, ...m },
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
        (r) => isShipRequest(r, version) && r.state === "pending",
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
    const reqs = readRequests(p.requests).filter((r) => isShipRequest(r, version));
    if (reqs.some((r) => r.state === "pending")) return true;
    if (reqs.some((r) => r.state === "opened" && now - Date.parse(r.doneAt ?? "") < startGraceMs))
      return true;
    const sessions = opts.sessions ?? (g.records ?? []).map((r) => ({ name: r.name, live: r.live }));
    return sessions.some((s) => isShipTask(s.name, version) && s.live);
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
    const { ask: id, ids = [] } = prior;
    // By the ask itself: tagStep changes that first, then the state.
    const version = tagVersion(getAsk(p.asks, id)?.options?.[0]) ?? prior.version;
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
    // A yes in the words of a version it offered before is a yes: what is tagged goes by what landed.
    const yes = tagVersion(ask?.answer);
    if (ask?.answeredAt && yes && [version, prior.version, ...(prior.earlier ?? [])].includes(yes)) {
      const answered = ask.answeredAt ?? null;
      // A ship already under way for this yes (the backlog session's or the coordinator's task,
      // or a run holding the lock) gets no second task: the kept ship clears on the tag and
      // re-routes after REFILE_MS if that ship dies untagged (RISA-2089).
      const ships = shipsDirOf(env.RISA_MAIN || p.main, env);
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
    // tagStep's own dismissal, or one it raced, with every fix taken back: nothing is left for a Not yet to keep.
    if (prior.withdrawing && ask?.doneAt && !ask.answeredAt) {
      keep({});
      out(`tag proposal ${id}: withdrawn, as every fix it was for was taken back`);
      return;
    }
    // "Not yet", a dismissal, any other answer or a vanished ask: no yes, so no tag.
    update((s) => void (s.tagProposal = { notYet: ids }));
    out(`tag proposal ${id}: ${ask?.answer ?? (ask ? "dismissed" : "gone")}; waiting for further fixes`);
  } catch (e) {
    out(`tag answer skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}
