// The states `risa backlog unblock` judges by (RISA-1268), gathered for what the blocked items wait
// on: an ask (RISA_ASKS_DIR, else the main checkout's folder), a message (both mailboxes, done ones
// too), a message sent to another session, by its hub id (RISA-2891), another project's item (the fleet's digests, and the hub's backlog for one its digest can't
// tell of: a list cut for size, RISA-5754). Another project's item that landed is met once a release of that
// project carries it (RISA-6212); a project with no release on the hub ships none, so there landing is enough. The backlog knows its own items, so an id with
// its prefix gets no state here. What can't be read gets none either, with one warning, and its wait
// stays unknown, which never unblocks.
import { hubStatuses, isSentId, waitOnItem } from "../../backlog/door.ts";
import {
  getAsk,
  asksDirOf,
  askOrMessage,
  askState,
  messageState,
  messagesById,
  sentState,
} from "../attention/door.ts";
import { type Release, listReleases, releaseCarrying } from "../landing/door.ts";
import { backlogMailbox, listMessages, ownMailbox, sentStates } from "../messaging/door.ts";
import type { Wait } from "../../backlog/door.ts";

/** The states by the item's own words for its wait, and what couldn't be read. */
export interface States {
  states: Record<string, Wait>;
  warnings: string[];
}

/** The fleet's digests, by project, and the store they are in (null: none). */
export type Fleet = { store: string | null; projects: Record<string, any> };

/** The statuses on the hub of a project's items by their numbers, with their commits; null: its backlog isn't there for this machine. */
export type StatusesOf = (
  project: string,
  ns: number[],
) => Map<number, { status: string; commit: string | null }> | null;

/** Every project's releases on the hub. */
export type ReleasesOf = () => Release[];

/** What became of the sent messages by their hub ids; one the hub doesn't hold has none. */
export type SentOf = typeof sentStates;

/** WAITS, OF a project where one is named, and that each stays unknown. */
const unknown = (waits: string[], of = "") =>
  `${waits.join(", ")}${of && ` of ${of}`} ${waits.length === 1 ? "stays" : "stay"} unknown`;

const firstLine = (e: unknown) => String(e instanceof Error ? e.message : e).split("\n")[0];

/** An id's prefix as the digests or a config give it, "RISA-" or "RISA", as "RISA"; anything else null. */
const prefixOf = (p: unknown) => (typeof p === "string" && p ? p.replace(/-$/, "").toUpperCase() : null);

/** "RC-11" → { prefix: "RC", n: 11 }, or null. */
const split = (id: string) => {
  const m = /^([A-Z][A-Z0-9]*)-(\d+)$/i.exec(id.trim());
  return m ? { prefix: m[1].toUpperCase(), n: Number(m[2]) } : null;
};

/**
 * The wait on item PREFIX-N of the project whose digest is D: its open row's status; absent from a
 * full list with a number at or below the digest's `items.max`, met as `finished` (live or dropped
 * there: never said to have landed). Unknown (null) with no digest, one without `max`, an id above
 * it, or a list emptied or shortened for size, which can't say the id isn't open. A digest with only
 * its titles cut still lists every open row.
 */
function digestState(d: any, { prefix, n }: { prefix: string; n: number }): Wait | null {
  const items = d?.items;
  if (!items || typeof items.max !== "number" || !Array.isArray(items.list)) return null;
  const row = items.list.find((r: any) => String(r?.id ?? "").toUpperCase() === `${prefix}-${n}`);
  if (row) return waitOnItem(String(row.status ?? ""));
  const total = Object.values(items.counts ?? {}).reduce(
    (s: number, c: unknown) => s + (typeof c === "number" ? c : 0),
    0,
  );
  if (items.list.length < total) return null;
  if (!items.list.length && Array.isArray(d.cut) && d.cut.includes("items")) return null;
  return n > items.max ? null : { state: "met", seen: "finished", how: "finished in its project" };
}

/** The projects of DIGESTS whose items have PREFIX: two that share one can't be told apart by an id. */
const projectsOf = (digests: Record<string, any>, prefix: string): string[] =>
  Object.keys(digests).filter((p) => prefixOf(digests[p]?.items?.prefix) === prefix);

/** Other projects' items among WAITS, by DIGESTS; PREFIX is this project's. One whose prefix two projects have gets none. */
export function itemStates(
  waits: string[],
  prefix: string | null,
  digests: Record<string, any>,
): Record<string, Wait> {
  const own = prefixOf(prefix);
  const states: Record<string, Wait> = {};
  for (const w of waits) {
    const id = split(w);
    if (!id || id.prefix === own) continue;
    const named = projectsOf(digests, id.prefix);
    const state = named.length === 1 ? digestState(digests[named[0]], id) : null;
    if (state) states[w] = state;
  }
  return states;
}

/**
 * Those of WAITS that DIGESTS name a project for and can't tell of (UNSEEN), by STATUSESOF, one ask a project: what
 * the hub's backlog says of each. The rest stay unknown, with a line that says why; so does one two projects may have.
 */
function fromHub(unseen: string[], digests: Record<string, any>, statusesOf: StatusesOf): States {
  const states: Record<string, Wait> = {};
  const warnings: string[] = [];
  const byPrefix = new Map<string, { w: string; n: number }[]>();
  for (const w of unseen) {
    const id = split(w);
    if (id) byPrefix.set(id.prefix, [...(byPrefix.get(id.prefix) ?? []), { w, n: id.n }]);
  }
  for (const [prefix, asked] of byPrefix) {
    const [project, ...more] = projectsOf(digests, prefix);
    if (!project) continue;
    if (more.length) {
      warnings.push(
        `${unknown(asked.map((a) => a.w))}: ${[project, ...more].join(" and ")} both number their items ${prefix}`,
      );
      continue;
    }
    let why = "its digest doesn't list them, and its backlog isn't on this machine's hub";
    let found: ReturnType<StatusesOf> = null;
    try {
      found = statusesOf(project, [...new Set(asked.map((a) => a.n))]);
      if (found) why = "its backlog on the hub has none of that number";
    } catch (e) {
      why = `its digest doesn't list them, and the hub can't be asked (${firstLine(e)})`;
    }
    const left = asked.filter(({ w, n }) => {
      const status = found?.get(n)?.status;
      if (status) states[w] = waitOnItem(status);
      return !status;
    });
    if (left.length)
      warnings.push(
        `${unknown(
          left.map((a) => a.w),
          project,
        )}: ${why}`,
      );
  }
  return { states, warnings };
}

/**
 * STATES, those of other projects' items by DIGESTS, with each met one judged by its project's releases: met once
 * one carries it, and till then open. One no release will ever carry keeps its end: dropped, or done by hand with no
 * commit; the hub's backlog says so by STATUSESOF, and where it can't, one only seen as finished stays unknown.
 * With the releases unread, each met one stays unknown, with a warning.
 */
function onceReleased(
  states: Record<string, Wait>,
  digests: Record<string, any>,
  { releasesOf, statusesOf }: { releasesOf: ReleasesOf; statusesOf: StatusesOf },
): States {
  const met = Object.keys(states).filter((w) => states[w].state === "met");
  if (!met.length) return { states, warnings: [] };
  const judged = { ...states };
  const warnings: string[] = [];
  const without = (waits: string[], why: string) => {
    for (const w of waits) delete judged[w];
    warnings.push(`${why}: ${unknown(waits)}`);
  };
  let releases: Release[];
  try {
    releases = releasesOf();
  } catch (e) {
    without(met, `the releases can't be read (${firstLine(e)})`);
    return { states: judged, warnings };
  }
  /** Not in a release yet, by project. */
  const left = new Map<string, { w: string; n: number }[]>();
  for (const w of met) {
    const id = split(w);
    const [project] = id ? projectsOf(digests, id.prefix) : [];
    const its = releases.filter((r) => r.project === project);
    // A project that has shipped no release: landing is all there is to wait for.
    if (!id || !its.length) continue;
    const carrier = releaseCarrying(`${id.prefix}-${id.n}`, its);
    if (carrier) judged[w] = { ...states[w], how: `is in ${project} v${carrier.version}` };
    else left.set(project, [...(left.get(project) ?? []), { w, n: id.n }]);
  }
  for (const [project, items] of left) {
    let rows: ReturnType<StatusesOf> = null;
    let why = `${project}'s backlog isn't on this machine's hub`;
    try {
      rows = statusesOf(
        project,
        items.map((i) => i.n),
      );
    } catch (e) {
      why = `the hub can't be asked (${firstLine(e)})`;
    }
    const unsure: string[] = [];
    for (const { w, n } of items) {
      const row = rows?.get(n);
      if (row?.status === "dropped") judged[w] = waitOnItem(row.status);
      else if (row && !row.commit)
        judged[w] = { ...states[w], how: "was finished with no commit to release" };
      else if (row || states[w].seen !== "finished")
        judged[w] = { state: "open", seen: `${row?.status ?? states[w].seen}, in no release yet` };
      else unsure.push(w);
    }
    if (unsure.length)
      without(
        unsure,
        `no release of ${project} carries it, and ${rows ? "its backlog has none of that number" : why}`,
      );
  }
  return { states: judged, warnings };
}

/**
 * Other projects' items, from the fleet's digests, which are read only when one is waited for, then the hub. A
 * reader that fails, no store, or no digest for a waited-on project (a store that couldn't be
 * fetched reads as none): one warning.
 */
function fromFleet(
  waits: string[],
  prefix: string,
  {
    fleetOf,
    statusesOf,
    releasesOf,
  }: { fleetOf: () => Fleet; statusesOf: StatusesOf; releasesOf: ReleasesOf },
): States {
  const others = waits.filter(
    (w) => !askOrMessage(w) && !isSentId(w) && split(w)?.prefix !== prefixOf(prefix),
  );
  if (!others.length) return { states: {}, warnings: [] };
  const none = (why: string): States => ({
    states: {},
    warnings: [`${why}: ${unknown(others)}`],
  });
  let fleet: Fleet;
  try {
    fleet = fleetOf();
  } catch (e) {
    return none(`the fleet's digests can't be read (${firstLine(e)})`);
  }
  if (fleet.store === null) return none("no inbox store");
  const seen = new Set(Object.values(fleet.projects).map((d: any) => prefixOf(d?.items?.prefix)));
  const itemPrefix = (w: string) => w.replace(/-\d+$/, "");
  const missing = [...new Set(others.map(itemPrefix))].filter((p) => !seen.has(p));
  const told = itemStates(others, prefix, fleet.projects);
  const asked = fromHub(
    others.filter((w) => !told[w]),
    fleet.projects,
    statusesOf,
  );
  const judged = onceReleased({ ...told, ...asked.states }, fleet.projects, { releasesOf, statusesOf });
  const warnings = [...asked.warnings, ...judged.warnings];
  return {
    states: judged.states,
    warnings: missing.length
      ? [
          ...warnings,
          `no fleet digest names ${missing.join(", ")} (that project writes none, or its digest can't be read): ${unknown(others.filter((w) => missing.includes(itemPrefix(w))))}`,
        ]
      : warnings,
  };
}

/**
 * The asks and messages among WAITS, from MAIN's folders. An id its reader can't find, one both
 * mailboxes list, or a reader that fails (for a mailbox, every message wait: its id might be there
 * too) gets no state.
 */
function fromHere(main: string, waits: string[], env: NodeJS.ProcessEnv): States {
  const states: Record<string, Wait> = {};
  const failed: string[] = [];
  const unread = new Set<string>();
  const wanted = waits.flatMap((w) => {
    const id = askOrMessage(w);
    return id ? [{ ...id, w }] : [];
  });
  const asks = asksDirOf(main, env);
  for (const { key, w } of wanted.filter((x) => x.kind === "a")) {
    try {
      states[w] = askState(getAsk(asks, key));
    } catch (e) {
      failed.push(`ask ${key} (${firstLine(e)})`);
      unread.add(w);
    }
  }
  const messages = wanted.filter((x) => x.kind === "m");
  if (messages.length) {
    const lists: any[][] = [];
    for (const dir of [backlogMailbox(main), ownMailbox(main)]) {
      try {
        lists.push(listMessages(dir, { done: true }));
      } catch (e) {
        failed.push(`the mailbox ${dir} (${firstLine(e)})`);
        for (const { w } of messages) unread.add(w);
      }
    }
    const read =
      lists.length === 2
        ? messagesById(
            lists,
            messages.map((x) => x.key),
          )
        : {};
    for (const { key, w } of messages) states[w] = messageState(read[key]);
  }
  return {
    states,
    warnings: failed.length ? [`can't read ${failed.join(", ")}: ${unknown([...unread])}`] : [],
  };
}

/** The sent messages among WAITS, by SENTOF, asked once: one the hub doesn't hold stays unknown, with a line that names it. */
function fromSent(waits: string[], sentOf: SentOf): States {
  const sent = waits.filter(isSentId);
  if (!sent.length) return { states: {}, warnings: [] };
  let found: ReturnType<SentOf>;
  try {
    found = sentOf(sent);
  } catch (e) {
    return { states: {}, warnings: [`the hub can't be asked (${firstLine(e)}): ${unknown(sent)}`] };
  }
  const missing = sent.filter((w) => !found[w]);
  return {
    states: Object.fromEntries(sent.filter((w) => found[w]).map((w) => [w, sentState(found[w])])),
    warnings: missing.length ? [`the hub holds no such message: ${unknown(missing)}`] : [],
  };
}

/** The states of WAITS for the project at MAIN, whose items have PREFIX. FLEETOF reads the digests, STATUSESOF and RELEASESOF the hub, each asked only for another project's item; SENTOF the hub, only for a sent message. */
export function waitStates(
  main: string,
  {
    waits,
    prefix,
    fleetOf,
    statusesOf = (project, ns) => hubStatuses(project, ns, { env }),
    releasesOf = () => listReleases({ env }),
    sentOf = (ids) => sentStates(ids, { env }),
  }: {
    waits: string[];
    prefix: string;
    fleetOf: () => Fleet;
    statusesOf?: StatusesOf;
    releasesOf?: ReleasesOf;
    sentOf?: SentOf;
  },
  env: NodeJS.ProcessEnv = process.env,
): States {
  const all = [
    fromFleet(waits, prefix, { fleetOf, statusesOf, releasesOf }),
    fromHere(main, waits, env),
    fromSent(waits, sentOf),
  ];
  return {
    states: Object.assign({}, ...all.map((s) => s.states)),
    warnings: all.flatMap((s) => s.warnings),
  };
}
