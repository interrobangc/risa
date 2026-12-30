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
  names: (opts?: { fetch?: boolean }) => string[];
  writeFiles: Function;
};
type FilesOf = (store: Pick<Store, "names">) => string[];

const named =
  (file: string): FilesOf =>
  (store) =>
    store.names({ fetch: false }).filter((f) => f === file);
const endingIn =
  (suffix: string): FilesOf =>
  (store) =>
    store.names({ fetch: false }).filter((f) => f.endsWith(suffix) && f !== suffix);

/** The kinds `risa db clear` takes, each with its files. */
export const CLEAR_KINDS: Record<string, FilesOf> = {
  claims: named(CLAIMS_FILE),
  messages: endingIn(QUEUE_SUFFIX),
  digests: endingIn(STATUS_SUFFIX),
  machines: endingIn(MACHINE_SUFFIX),
  answers: endingIn(ANSWERS_SUFFIX),
  marker: named(MARKER_FILE),
};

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
type Fact = { machine: string; kind: string; fact: any };

/**
 * What may still run a release before FIRST, one phrase each: by the DIGESTS' rows each project whose pin
 * (`release`) or whose dispatcher's own release (`running`, null from a checkout) is below it or missing, with
 * its digest's age at NOW, and each digest that doesn't read; by the MACHINES' records and the tender FACTS each
 * machine whose tender is below it, names no release or isn't there to say. Pure.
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
    const why = tenders.has(name)
      ? below("runs", tenders.get(name)?.release, first)
      : "publishes nothing now";
    return why ? [`${name}'s state tender (${why})`] : [];
  });
  return [...projects, ...read.problems, ...hosts];
}

/**
 * Remove KIND's files from STORE in one commit. Refuses, removing nothing, unless each holds, read fresh in this
 * order: FIRST is a version; the store's remote answers (then a fetch); the hub answers (HUB: a function
 * connecting to it); a project has a digest there; nothing is tooOld. DRYRUN lists the files. Needs no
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
  store.names({ fetch: true });

  let runs: Parameters<typeof tooOld>[0];
  try {
    const db = await hub();
    try {
      const facts = await OPS["facts.list"](db, {});
      runs = {
        digests: await OPS["records.list"](db, { kind: "digest" }),
        machines: await OPS["records.list"](db, { kind: "machine" }),
        facts: facts.rows,
      };
      if (!facts.ready) throw new HubDown("it has no facts table yet (risa db migrate)");
    } finally {
      await db.end().catch(() => {});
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

  const files = CLEAR_KINDS[kind](store);
  const none = `${kind}: nothing to clear (no such file in the store)`;
  if (!files.length) {
    out(none);
    return 0;
  }
  const what = `${files.length} ${kind} file${files.length === 1 ? "" : "s"}: ${files.join(", ")}`;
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
    );
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    err(`db clear ${kind}: ${e.message}`);
    return 1;
  }
  out(commit ? `cleared ${what} (they remain in the store's history)` : none);
  return 0;
}
