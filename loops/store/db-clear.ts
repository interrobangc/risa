// `risa db clear <kind>` (fleet-state-3-5, RISA-1407; the marker: fleet-state-3-6, RISA-1827): removes from
// the inbox store the files that releases before the hub kept the fleet's records in. The hub is the one place
// for those records and this release reads none of the files, but an older one may: without the marker
// (`fleet-live.json`, which told it the records are on the hub) it goes back to the files. So every kind waits
// until all that runs is FIRST_HUB_ONLY_RELEASE or later.
//
// CLEAR_KINDS: each kind and its files at the store's last fetched tip. clear() is the command; OUT and ERR
// take one line each. The files stay in the store's history.
import { REMOVE, StoreError } from "./private-store-read.ts";
import { MACHINE_SUFFIX, STATUS_SUFFIX, digestsFromRows } from "../fleet/door.ts";
import { CLAIMS_FILE } from "../scheduling/door.ts";
import { ANSWERS_SUFFIX } from "../attention/door.ts";
import { HubDown, HubOld, redact, versionBelow } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";

/**
 * The first release that reads the fleet's records on the hub only, and no marker: the word `unreleased` until
 * `risa ship` stamps the version it ships into it (a clear refuses while it isn't a version).
 */
export const FIRST_HUB_ONLY_RELEASE = "unreleased";

/** The marker older releases read: the kinds that are on the hub. */
export const MARKER_FILE = "fleet-live.json";
/** A leftover file of the git message queue (direct-messaging-2, RISA-2397). */
const QUEUE_SUFFIX = ".messages.json";

type Store = {
  head: () => string | null;
  names: (opts?: { fetch?: boolean; strict?: boolean }) => string[];
  renew: () => boolean;
  writeFiles: Function;
};
type FilesOf = (store: Pick<Store, "names">) => string[];

const named =
  (file: string): FilesOf =>
  (store) =>
    store.names({ fetch: false, strict: true }).filter((f) => f === file);
const endingIn =
  (suffix: string): FilesOf =>
  (store) =>
    store.names({ fetch: false, strict: true }).filter((f) => f.endsWith(suffix) && f !== suffix);

/** The kinds `risa db clear` takes, each with its files. */
export const CLEAR_KINDS: Record<string, FilesOf> = {
  claims: named(CLAIMS_FILE),
  messages: endingIn(QUEUE_SUFFIX),
  digests: endingIn(STATUS_SUFFIX),
  machines: endingIn(MACHINE_SUFFIX),
  answers: endingIn(ANSWERS_SUFFIX),
  marker: named(MARKER_FILE),
};

/** A tender whose last good scan is older says nothing of what runs now: it publishes its last facts again. */
const SCAN_OLD_MS = 120_000;

const isVersion = (release: unknown) => /^v?\d+\.\d+\.\d+/.test(String(release));

/** An age in its largest whole unit: 40 min, 5 h, 3 d. */
const ageOf = (ms: number) => {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} d`;
};

/** Why RELEASE isn't FIRST or later, or null: it is. VERB says what is done with it (pins, runs). */
function below(verb: string, release: unknown, first: string): string | null {
  if (!release) return `${verb} no release it names`;
  if (!isVersion(release)) return `${verb} ${JSON.stringify(release)}, not a version`;
  return versionBelow(release, first) ? `${verb} ${release}` : null;
}

type Row = { key: string; record: any };
/** A worktree and the release its config pins; null: none. */
type Pinned = { name: string; pin: string | null };
type Fact = { machine: string; kind: string; fact: any };

/**
 * What may still run a release before FIRST, one phrase each: by the DIGESTS' rows each project whose pin
 * (`release`) or whose dispatcher's own release (`running`, null from a checkout) is below it or missing, with
 * its digest's age at NOW, and each digest that doesn't read; by the MACHINES' records and the tender FACTS each
 * machine whose tender is below it, names no release or isn't there to say; and by the `dispatcher` FACTS, one a
 * checkout of each machine, each whose pin, `risa` link, worktree's pin or running dispatcher is below it (the digest
 * says only the lead's), whose config doesn't load, or whose project has a store and no digest. One of a project
 * with no store counts too: its commands reach the machine's store. A tender at FIRST or later publishes one for
 * every checkout it is configured with, so none missing goes unsaid. Pure.
 */
export function tooOld(
  { digests, machines, facts }: { digests: Row[]; machines: Row[]; facts: Fact[] },
  first: string,
  now: number,
): string[] {
  const read = digestsFromRows(digests);
  const projects = Object.entries(read.digests)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([project, d]) => {
      const why = [below("pins", d.release, first), below("runs", d.running, first)].filter(Boolean);
      const at = Date.parse(String(d.at));
      const age = Number.isNaN(at) ? "undated" : `${ageOf(now - at)} old`;
      return why.length ? [`${project} (${why.join(", ")}; its digest ${age})`] : [];
    });
  const tenders = new Map(facts.filter((f) => f.kind === "tender").map((f) => [f.machine, f.fact]));
  const names = [...new Set([...machines.map((m) => m.key), ...tenders.keys()])].sort();
  const hosts = names.flatMap((name) => {
    const tender = tenders.get(name);
    const why = !tenders.has(name)
      ? "publishes nothing now"
      : (below("runs", tender?.release, first) ??
        (tender?.scanAgeMs > SCAN_OLD_MS ? `last scanned its machine ${ageOf(tender.scanAgeMs)} ago` : null));
    return why ? [`${name}'s state tender (${why})`] : [];
  });
  const checkouts = facts
    .filter((f) => f.kind === "dispatcher")
    .flatMap(({ machine, fact }) => {
      const pins: (string | null)[] = [fact.pin, ...(fact.worktrees ?? []).map((w: Pinned) => w.pin)];
      const why = [
        fact.store === null ? "its config doesn't load, so what it pins can't be told" : null,
        fact.pin ? below("pins", fact.pin, first) : null,
        // Each on its own, whichever a command would follow: outside a checkout the link's release runs.
        fact.linked || pins.includes(null) ? below("has a risa link that runs", fact.linked, first) : null,
        fact.up ? below("runs", fact.release, first) : null,
        ...(fact.worktrees
          ? fact.worktrees.map((w: Pinned) => {
              const old = w.pin ? below("pins", w.pin, first) : null;
              return old && `its worktree ${w.name} ${old}`;
            })
          : ["its worktrees' pins can't be told"]),
      ].filter(Boolean);
      return why.length ? [`${fact.project} on ${machine} (${why.join(", ")})`] : [];
    });
  const digested = new Set(digests.map((d) => d.key));
  const configured = facts.flatMap((f) =>
    f.kind === "dispatcher" && f.fact.store ? [String(f.fact.project)] : [],
  );
  const silent = [...new Set(configured)]
    .filter((project) => !digested.has(project))
    .sort()
    .map((project) => `${project} (no digest of it is on the hub: its dispatcher publishes one)`);
  return [...projects, ...read.problems, ...silent, ...checkouts.sort(), ...hosts];
}

/** What the marker's clear can't see, for whoever runs it to check by hand; FIRST: the first release without it. */
const byHand = (first: string) => [
  `check by hand first, as a release before ${first} goes back to the store's files without the marker:`,
  "  - a branch with no worktree now that pins one: put its trunk's pin on that branch before it is resumed",
  "  - a worktree made since the last scan, moved by hand, or outside the checkouts the machine config lists",
  "  - a risa command run from a checkout by its path, or by another link than ~/.local/bin/risa",
  "to put the marker back afterwards: revert the commit that removed it, in the store's repo",
];

/**
 * Remove KIND's files from STORE in one commit. Refuses, removing nothing, unless each holds, read fresh in this
 * order: FIRST is a version; the store's remote answers (then a fetch); the hub answers (HUB: a function
 * connecting to it); a project has a digest there; nothing is tooOld. DRYRUN lists the files; the marker's says what to check by hand (byHand) either way. Needs no
 * dispatcher stopped; safe to run twice. The exit code: 0 cleared or nothing to clear, 1 refused or the write
 * failed (nothing written), 2 an unknown kind.
 */
export async function clear({
  store,
  kind,
  dryRun = false,
  hub,
  first = FIRST_HUB_ONLY_RELEASE,
  now = Date.now(),
  out = console.log,
  err = console.error,
}: {
  store: Store;
  kind: string;
  dryRun?: boolean;
  hub: () => Promise<any>;
  first?: string;
  now?: number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}): Promise<number> {
  const refuse = (why: string) => {
    err(`db clear ${kind}: refused, nothing cleared: ${why}`);
    return 1;
  };
  if (!Object.hasOwn(CLEAR_KINDS, kind)) {
    err(`db clear: no kind ${JSON.stringify(kind)} (${Object.keys(CLEAR_KINDS).join(", ")})`);
    return 2;
  }
  if (!isVersion(first))
    return refuse(
      `the code that reads the records on the hub only is in no release yet (its first release is ${JSON.stringify(first)}): ship it, then rerun`,
    );
  if (store.head() === null) return refuse("the store can't be reached (its remote doesn't answer)");
  if (!store.renew()) return refuse("the store couldn't be fetched, so what is left in it can't be told");

  let runs: Parameters<typeof tooOld>[0];
  try {
    const db = await hub();
    try {
      const facts = await OPS["facts.list"](db, {});
      runs = {
        digests: await OPS["records.list"](db, { kind: "digest" }),
        machines: await OPS["records.list"](db, { kind: "machine" }),
        // A tender's scan age is of its publish: the time since is added, by the hub's clock.
        facts: facts.rows.map((f) => ({
          ...f,
          fact:
            f.kind === "tender" && typeof f.fact?.scanAgeMs === "number"
              ? {
                  ...f.fact,
                  scanAgeMs: f.fact.scanAgeMs + Date.parse(String(facts.at)) - Date.parse(f.seenAt),
                }
              : f.fact,
        })),
      };
      if (!facts.ready) throw new HubDown("it has no facts table yet (risa db migrate)");
    } finally {
      await db
        .end()
        .catch((e: unknown) =>
          err(
            `db clear ${kind}: the hub's connection didn't close: ${redact(e instanceof Error ? e.message : String(e))}`,
          ),
        );
    }
  } catch (e) {
    if (!(e instanceof HubDown || e instanceof HubOld)) throw e;
    return refuse(
      `the hub is down or too old, so what each project and machine runs can't be read from it: ${redact(e.message)}`,
    );
  }
  if (!runs.digests.length)
    return refuse("the hub holds no project's digest, so what the projects run can't be told");
  if (!runs.machines.length && !runs.facts.some((f) => f.kind === "tender"))
    return refuse("no machine is on the hub, so what the machines run can't be told");
  const old = tooOld(runs, first, now);
  if (old.length)
    return refuse(
      `every project and machine must run ${first} or later, the first release that reads none of these files: ${old.join(", ")}`,
    );

  let files: string[];
  try {
    files = CLEAR_KINDS[kind](store);
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    return refuse(e.message);
  }
  const none = `${kind}: nothing to clear (no such file in the store)`;
  if (!files.length) {
    out(none);
    return 0;
  }
  const what = `${files.length} ${kind} file${files.length === 1 ? "" : "s"}: ${files.join(", ")}`;
  if (kind === "marker") for (const line of byHand(first)) out(line);
  if (dryRun) {
    out(`would clear ${what}`);
    out("dry run: nothing cleared");
    return 0;
  }
  let commit;
  try {
    commit = store.writeFiles(
      files,
      () => Object.fromEntries(files.map((f) => [f, REMOVE])),
      `fleet: ${kind === "marker" ? "the marker" : `${kind}'s files`} cleared (risa db clear)`,
      // By name alone: what a leftover file says is never read, so one git can't read still goes.
      { unread: true },
    );
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    err(`db clear ${kind}: ${e.message}`);
    return 1;
  }
  out(commit ? `cleared ${what} (they remain in the store's history)` : none);
  if (commit && kind === "marker") out(`the commit to revert, to put it back: ${commit}`);
  return 0;
}
