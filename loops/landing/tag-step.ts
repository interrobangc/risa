// The tag proposal (self-healing-3, US 1-3): Risa's own dispatcher, on the machine holding
// its home with the work switch on, asks the user once whether to tag the fixes landed since
// the last release, once the newest of them has settled on `main` for an hour.
//
//   tagStep(p, g, opts)   the dispatcher's step: the newest `v*` tag on `main`, the ids named
//                         since it (landing/releases.ts workBetween: none taken back by a later revert)
//                         whose item (backlog and archive) has landed or is ready, or which a landing
//                         names, and is a `bug` or has `notify`; the features landed since are
//                         named in the text and never make one due (RISA-5673). Each one's landing time (when
//                         its commit came onto `main`: a slice commit can be days
//                         older than its landing), then one question (attention's createAsk:
//                         topic `risa-tag`, session ASKER, options "Tag v<x>" and "Not
//                         yet", never defaulting, `blocks: "no"`, `push` as `risa ask` sets
//                         it for a headless asker: "go-between" while one is live, else
//                         "dispatcher"), kept in the state as `tagProposal: { ask, version,
//                         ids, at }` (a "Not yet"'s `notYet` kept beside it). It waits, one
//                         line, while a ship holds the ship lock (shipHeld: one the dispatcher
//                         didn't route) or origin holds a `v*` tag above `main`'s newest (a ship's
//                         release branch not merged back yet; an unread origin doesn't wait). An open
//                         question whose version no longer fits what landed since (a breaking change, a
//                         topic closed, a revert) is changed in place to the one that does; with every
//                         fix taken back it is dismissed (RISA-5896). It
//                         catches its own errors (a down hub among them): one line, no state
//                         changed, the next tick tries again.
//   tagHere(env)          whether this checkout's config is Risa's own (`tool.self`)
//
// The dispatcher hands in its session's name (ASKER) and its state's writer (UPDATE). Git, the items, the
// sessions and the asks are injected in tests.
import { changeAsk, createAsk as createAskDefault, dismissUnanswered } from "../attention/door.ts";
import { whoIsLive } from "../sessions/door.ts";
import { backlogIds, loadConfig } from "../config/config.ts";
import { compareVersions } from "../shared/versions.ts";
import { itemsCarried, workBetween } from "./releases.ts";
import { shipsDirOf } from "./ship-place.ts";
import {
  type BacklogItem,
  type Git,
  backlogItems,
  boundedGit,
  doneTopics,
  newestOriginTag,
  newestTag,
  shipHeld,
} from "./tag-facts.ts";
import {
  TAG_TOPIC,
  breakingSince,
  closedSince,
  nextVersion,
  proposalDue,
  proposalText,
  tagOptions,
} from "./tag-rules.ts";

/** A change to the dispatcher's state. */
export type StateFn = (s: Record<string, any>) => void;
/** What a step reads of the tick: the state, the session records, the time. */
export type StepFacts = {
  state: Record<string, any>;
  records?: { name: string; record: Record<string, any>; live: boolean }[];
  facts: { now: number };
};

/** Whether ENV's project config is Risa's own (`tool.self`); false when it can't be read. */
export function tagHere(env: NodeJS.ProcessEnv = process.env) {
  try {
    return loadConfig({ env }).config.tool?.self === true;
  } catch (e) {
    console.error(`tag-proposal: config unread: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * The dispatcher's tag proposal step (see the header). Run it only in Risa's own checkout,
 * where the home gate lets work start, with the work switch on, never on a dry run.
 */
export function tagStep(
  p: { main: string; asks: string },
  g: StepFacts,
  opts: {
    asker: string;
    update: (fn: StateFn) => void;
    env?: NodeJS.ProcessEnv;
    out: (l: string) => void;
    git?: Git;
    now?: number;
    ref?: string;
    config?: Record<string, any>;
    items?: () => BacklogItem[];
    done?: () => string[];
    sessions?: { name: string; kind?: string; live: boolean }[];
    createAsk?: typeof createAskDefault;
  },
) {
  const { env = process.env, asker, update, out, ref = "main", createAsk = createAskDefault } = opts;
  const now = opts.now ?? g.facts.now;
  const prior = g.state.tagProposal ?? null;
  // One open proposal or ship at a time: its answer or tag clears it. A proposal whose version no longer fits what
  // landed is changed to the one that does, below (RISA-5896).
  if (prior?.ship) return;
  try {
    // A ship the dispatcher didn't route holds the lock.
    const ships = shipsDirOf(env.RISA_MAIN || p.main, env);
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
    let items: BacklogItem[] = [];
    const work = workBetween(lastTag, ref, {
      ...{ git, ids },
      items: () => (items = opts.items ? opts.items() : backlogItems(config, p.main)),
    });
    const { commits, messages } = work;
    const landed = itemsCarried(work, items, ids).flatMap(({ id, at, item }) =>
      item ? [{ id, at, item }] : [],
    );
    const isFix = (i: BacklogItem) => i.type === "bug" || String(i.notify ?? "").trim() !== "";
    const fixes = landed
      .filter((l) => isFix(l.item))
      .map(({ id, at, item }) => ({ id, title: item.title, at }));
    const breaking = breakingSince(messages);
    const closedNow = () => closedSince(opts.done ? opts.done() : doneTopics(config, p.main), items, commits);
    const features = landed
      .filter(({ item }) => item.type === "feature" && !isFix(item))
      .map(({ id, item }) => ({ id, title: item.title }));
    if (prior?.ask) {
      if (!fixes.length) {
        // Kept first: cut off after the dismissal, the next tick's answer step doesn't take it for a Not yet.
        update((s) => void (s.tagProposal && (s.tagProposal.withdrawing = true)));
        if (!dismissUnanswered(p.asks, prior.ask, { now }).written) return;
        update((s) => {
          const notYet = s.tagProposal?.notYet;
          if (notYet) s.tagProposal = { notYet };
          else delete s.tagProposal;
        });
        out(`tag proposal ${prior.ask}: withdrawn, as every fix it was for was taken back`);
        return;
      }
      if (prior.withdrawing) update((s) => void delete s.tagProposal?.withdrawing);
      const closed = closedNow();
      const version = nextVersion(lastTag, breaking, closed.length > 0);
      if (version === prior.version) return;
      // The same question, never a new one: a yes on its way to it, by number or words, still finds it open.
      const text = proposalText({ version, lastTag, breaking, closed, fixes, features });
      const { written } = changeAsk(p.asks, prior.ask, (a) =>
        a.answeredAt || a.doneAt
          ? null
          : {
              ...{ ...a, text, options: tagOptions(version) },
              // One relayed already is relayed again, as what it offers is another version.
              ...(a.relayedAt ? { relayedAt: null, pushedAt: null } : {}),
            },
      );
      if (!written) return;
      const earlier = [...(prior.earlier ?? []), prior.version];
      update(
        (s) => void Object.assign((s.tagProposal ??= {}), { version, earlier, ids: fixes.map((f) => f.id) }),
      );
      out(`tag proposal ${prior.ask}: now v${version}, not v${prior.version}, by what landed since`);
      return;
    }
    if (!fixes.length) return;
    // The topics are read only once a proposal is due, and may still make it a minor.
    const closed: string[] = [];
    const judge = () =>
      proposalDue({ fixes, lastTag, breaking, closed, open: false, notYet: prior?.notYet ?? null, now });
    if (!judge()) return;
    closed.push(...closedNow());
    const due = judge();
    if (!due) return;
    const sessions =
      opts.sessions ?? (g.records ?? []).map((r) => ({ name: r.name, kind: r.record?.kind, live: r.live }));
    const ask = createAsk(p.asks, {
      kind: "question",
      topic: TAG_TOPIC,
      session: asker,
      text: proposalText({ version: due.version, lastTag, breaking, closed, fixes, features }),
      options: tagOptions(due.version),
      recommended: null,
      defaults: false,
      blocks: "no",
      push: whoIsLive(sessions).goBetween ? "go-between" : "dispatcher",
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
