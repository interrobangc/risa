// The tag proposal (self-healing-3, US 1-3): Risa's own dispatcher, on the machine holding
// its home with the work switch on, asks the user once whether to tag the fixes landed since
// the last release, once the newest of them has settled on `main` for an hour.
//
//   tagStep(p, g, opts)   the dispatcher's step: the newest `v*` tag on `main`, the ids named
//                         since it (landing/releases.ts itemsBetween: none taken back by a later revert)
//                         whose item (backlog and archive) has landed, or which a landing
//                         names, and is a `bug` or has `notify`; the features landed since are
//                         named in the text and never make one due (RISA-5673). Each one's landing time (the newest
//                         first-parent commit on `main` naming it: a slice commit can be days
//                         older than its landing), then one question (attention's createAsk:
//                         topic `risa-tag`, session ASKER, options "Tag v<x>" and "Not
//                         yet", never defaulting, `blocks: "no"`, `push` as `risa ask` sets
//                         it for a headless asker: "go-between" while one is live, else
//                         "dispatcher"), kept in the state as `tagProposal: { ask, version,
//                         ids, at }` (a "Not yet"'s `notYet` kept beside it). It waits, one
//                         line, while a ship holds the ship lock (shipHeld: one the dispatcher
//                         didn't route) or origin holds a `v*` tag above `main`'s newest (a ship's
//                         release branch not merged back yet; an unread origin doesn't wait). It
//                         catches its own errors (a down hub among them): one line, no state
//                         changed, the next tick tries again.
//   tagHere(env)          whether this checkout's config is Risa's own (`tool.self`)
//
// The dispatcher hands in its session's name (ASKER) and its state's writer (UPDATE). Git, the items, the
// sessions and the asks are injected in tests.
import { createAsk as createAskDefault } from "../attention/door.ts";
import { whoIsLive } from "../sessions/door.ts";
import { backlogIds, loadConfig } from "../config/config.ts";
import { compareVersions } from "../shared/versions.ts";
import { itemsBetween } from "./releases.ts";
import { shipsDirOf } from "./ship-place.ts";
import { isLanded } from "./ship-starter.ts";
import {
  type BacklogItem,
  type Git,
  backlogItems,
  boundedGit,
  doneTopics,
  landedAt,
  namedByLanding,
  newestOriginTag,
  newestTag,
  shipHeld,
} from "./tag-facts.ts";
import {
  NOT_YET,
  TAG_TOPIC,
  breakingSince,
  closedSince,
  landedAs,
  proposalDue,
  proposalText,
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
  if (prior?.ask || prior?.ship) return; // one open proposal or ship at a time: its answer or tag clears it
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
    const named = itemsBetween(lastTag, ref, { git, ids });
    if (!named.length) return;
    const items = opts.items ? opts.items() : backlogItems(config, p.main);
    const byId = new Map(items.map((i) => [String(i.id).toUpperCase(), i]));
    const byLanding = namedByLanding(git, lastTag, ref, ids);
    const landed = named.flatMap((id) => {
      const item = byId.get(id.toUpperCase());
      return item && (isLanded(item) || byLanding.has(id)) ? [{ id, item }] : [];
    });
    const isFix = (i: BacklogItem) => i.type === "bug" || String(i.notify ?? "").trim() !== "";
    const kept = landed.filter((l) => isFix(l.item)).map(({ id, item }) => ({ id, title: item.title }));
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
    // The topics are read only once a proposal is due, and may still make it a minor.
    const closed: string[] = [];
    const judge = () =>
      proposalDue({ fixes, lastTag, breaking, closed, open: false, notYet: prior?.notYet ?? null, now });
    if (!judge()) return;
    const commits = git(["rev-list", `${lastTag}..${ref}`, "--"]).split("\n");
    closed.push(...closedSince(opts.done ? opts.done() : doneTopics(config, p.main), items, commits));
    const due = judge();
    if (!due) return;
    // A landing's subject may leave a feature out: its item's own commit tells too.
    const own = items.filter((i) => isLanded(i) && landedAs(i, commits));
    const features = [...new Set([...landed.map((l) => l.item), ...own])]
      .filter((i) => i.type === "feature" && !isFix(i))
      .map(({ id, title }) => ({ id, title }));
    const sessions =
      opts.sessions ?? (g.records ?? []).map((r) => ({ name: r.name, kind: r.record?.kind, live: r.live }));
    const ask = createAsk(p.asks, {
      kind: "question",
      topic: TAG_TOPIC,
      session: asker,
      text: proposalText({ version: due.version, lastTag, breaking, closed, fixes, features }),
      options: [`Tag v${due.version}`, NOT_YET],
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
