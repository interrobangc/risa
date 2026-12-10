// `risa db cutover` (fleet-state, RISA-1325; messages: fleet-state-2, RISA-1329; digests,
// machines, answers: fleet-state-2-2, RISA-1344): moves one kind of fleet state between git
// (the inbox store's files) and the hub, and back. KINDS holds each kind: `claims` (the
// store's claims file), `messages` (every project's `<project>.messages.json` queue),
// `digests` (every `<project>.status.json`), `machines` (every `<machine>.machine.json`) and
// `answers` (every `<project>.answers.json`), each with the first release that reads it on
// the hub. The last three are one-way (no `export`: `--back` refuses, naming the kind) and
// need `claims` on the hub first (`needs`): a forward run refuses while the marker lacks
// it, and `claims --back` refuses while the marker lists one of them.
//
// cutover({ store, kind, back, dryRun, digests, hub, dispatcherLive, … }) returns the exit
// code (0 done or nothing to do, 1 refused or failed, 2 an unknown kind); OUT and ERR take
// one line each.
//
// - Forward: refuses, changing nothing, while a dispatcher runs on this machine
//   (dispatcherLive: the main checkouts whose `.loops/.dispatch.lock` holds a live pid),
//   while the kind's first release isn't a version (its code is in no release yet), while
//   any project's digest pins a release below it, names none, or names one that isn't a
//   version (each project named, with its pin), while the pins or the other machines'
//   records can't be read off a hub that is down or too old (digestsNow, machinesNow,
//   through RECORDS: { hub, env, log }), while the hub
//   doesn't answer (HUB: a function connecting to it) or has pending migrations. Then it
//   imports the kind's git files into the hub (claims.import: every claim a new fence;
//   messages.sync: every queued record, those the hub lacks; records.import: every digest
//   or machine record; answers.import: every answers file, its n and seq kept) and adds the kind to the
//   marker (live-backend.mjs) in one store write, which also checks the git files are
//   still what was imported (else: a dispatcher or sender wrote one; stop it and rerun;
//   the marker isn't written, so git stays live). The git files are left as they are.
// - Back (--back): refuses while a dispatcher runs here or the hub can't serve; exports the
//   hub's rows into the git files (claims: the claims file; messages: each project's
//   untaken records, replacing its queue) and drops the kind from the marker, in one store
//   write.
// - Already where asked (forward with the kind listed, back without): says so, changes
//   nothing. --dry-run checks as the real run does, prints the plan and changes neither side.
//
// clear({ store, kind, dryRun, hub, … }) (`risa db clear <kind>`, fleet-state-3-5): removes a
// kind the marker lists from the store's files (KINDS[kind].files) in one commit, after the
// checks its own comment names; the exit code as cutover's.
//
// Each run names the other machines with a live record (fleet-machine.mjs machinesNow):
// their dispatchers must be stopped first. The hub is reached directly (connect, OPS): this
// module is the command, not a caller.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REMOVE, StoreError } from "../../backlog/inbox-store.mjs";
import { digestsNow } from "../fleet-budget.mjs";
import type { Claims } from "../fleet-claims.mjs";
import { CLAIMS_FILE, parseClaims, renderClaims } from "../fleet-claims.mjs";
import { parseAnswers } from "../fleet-asks.mjs";
import { STATUS_SUFFIX, parseDigest } from "../fleet-digest.mjs";
import { MACHINE_SUFFIX, machinesNow, parseMachineRecord } from "../fleet-machine.mjs";
import { ANSWERS_SUFFIX } from "../fleet.mjs";
import { HubDown, HubOld, LOWEST_SCHEMA, migrationFiles, redact, schemaOf, versionBelow } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { FIRST_MARKER_RELEASE, MARKER_FILE, markerText, parseMarker, thisMachine } from "./live-backend.mjs";
import { parseQueue, renderQueue, storeFileFor } from "../messages.mjs";

/**
 * The first release that reads messages on the hub (the outbox, pickup from the hub, signed
 * rows verified at pickup): the word `unreleased` until `risa ship` stamps the version it
 * ships into it (a cutover refuses while it isn't a version), so no cutover runs before a
 * release signs messages (the user, a1648; RISA-2537).
 */
export const FIRST_MESSAGES_RELEASE = "0.16.0";

/**
 * The first release that reads digests, machine records and answers on the hub: the word
 * `unreleased` until `risa ship` stamps the version it ships into it (a cutover refuses
 * while it isn't a version).
 */
export const FIRST_RECORDS_RELEASE = "0.6.8";

/** Whether RELEASE reads as a version. */
const isVersion = (release: unknown) => /^v?\d+\.\d+\.\d+/.test(String(release));

/** Whether PID is a live process (EPERM: alive, someone else's). */
const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * The main checkouts in MAINS whose dispatcher runs: a live pid in `.loops/.dispatch.lock`.
 */
export function dispatchersHere(
  mains: string[],
  { alive = pidAlive }: { alive?: (pid: number) => boolean } = {},
): string[] {
  return [...new Set(mains)].filter((main) => {
    try {
      const pid = Number(readFileSync(join(main, ".loops", ".dispatch.lock"), "utf8").trim());
      return Number.isInteger(pid) && pid > 0 && alive(pid);
    } catch {
      return false;
    }
  });
}

/** An age in its largest whole unit: 40 min, 5 h, 3 d. */
const ageOf = (ms: number) => {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} d`;
};

/**
 * The projects whose digest doesn't pin FIRST or later (default: the first release that
 * reads the marker), one phrase each; with NOW, each phrase adds its digest's age (from
 * its `at`).
 */
export function tooOld(
  digests: Record<string, { release?: string | null; at?: unknown }>,
  first: string = FIRST_MARKER_RELEASE,
  { now }: { now?: number } = {},
): string[] {
  return Object.entries(digests)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([project, d]) => {
      const at = Date.parse(String(d?.at));
      const age =
        now === undefined ? "" : `, its digest ${Number.isNaN(at) ? "undated" : `${ageOf(now - at)} old`}`;
      const release = d?.release;
      if (!release) return [`${project} (no release in its digest${age})`];
      if (!isVersion(release)) return [`${project} (pins ${JSON.stringify(release)}, not a version${age})`];
      return versionBelow(release, first) ? [`${project} (pins ${release}${age})`] : [];
    });
}

/** The migration files the hub hasn't applied. */
async function pendingOf(db: any) {
  const done = new Set();
  if (await schemaOf(db))
    for (const r of await db.query("select n from schema_migrations")) done.add(Number(r.n));
  return migrationFiles().filter((f: { n: number; file: string }) => !done.has(f.n));
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** A kind's git side as read for a forward run: the count, the files read and what to import. */
export type GitSide = { n: number; texts: Record<string, string | null>; value: any };

/**
 * The kinds a cutover moves, by name. Each has the first release that reads it on the hub
 * (`firstRelease`, `reads` saying what that release reads), the word for one row (`noun`),
 * and its two moves: `read(store)` the git side (a GitSide; throws on a file it can't
 * parse), `import(db, value)` it onto the hub, `imported(db)` what the done line adds,
 * `shown(texts)` the git files named in the lines, `files(store)` the kind's files at the
 * store's last fetched tip (what `read` reads and `clear` removes), and `export(db, store)` the hub's rows
 * as the git files' new texts ({ n, files }); a kind with no `export` is one-way. `needs`
 * names the kinds the marker must list first; `writer` what still writes its files.
 */
export const KINDS = {
  claims: {
    firstRelease: FIRST_MARKER_RELEASE,
    reads: MARKER_FILE,
    noun: "claim",
    files: (store: any) => (store.names({ fetch: false }).includes(CLAIMS_FILE) ? [CLAIMS_FILE] : []),
    read(store: any) {
      // Read even when absent (null): the write checks no claims file appeared meanwhile.
      const text = store.read(CLAIMS_FILE, { fetch: false });
      const value = parseClaims(text);
      return { n: value.claims.length, texts: { [CLAIMS_FILE]: text ?? null }, value };
    },
    import: (db: any, value: any) => OPS["claims.import"](db, value),
    async imported(db: any) {
      const fenced = (await OPS["claims.list"](db)).claims;
      return fenced.length
        ? ` (${fenced.map((c: { project: string; topic: string; fence: number }) => `${c.project}/${c.topic} fence ${c.fence}`).join(", ")})`
        : "";
    },
    shown: () => CLAIMS_FILE,
    async export(db: any) {
      const exported = await OPS["claims.export"](db);
      return { n: exported.claims.length, files: { [CLAIMS_FILE]: renderClaims(exported as Claims) } };
    },
  },
  messages: {
    firstRelease: FIRST_MESSAGES_RELEASE,
    reads: "messages on the hub",
    noun: "message",
    files: (store: any) => queueFiles(store),
    read(store: any) {
      const texts: Record<string, string | null> = {};
      const records = [];
      for (const file of queueFiles(store)) {
        const text = store.read(file, { fetch: false });
        texts[file] = text ?? null;
        records.push(...parseQueue(text, file));
      }
      return { n: records.length, texts, value: records };
    },
    import: (db: any, records: any[]) => OPS["messages.sync"](db, { entries: records, imported: true }),
    imported: async () => "",
    shown: (texts: Record<string, string | null>) => filesShown("queue files", texts),
    async export(db: any, store: any) {
      const projects = new Set(queueFiles(store).map((f) => f.slice(0, -QUEUE_SUFFIX.length)));
      for (const r of await db.query("select distinct to_project from messages where taken_at is null"))
        projects.add(r.to_project);
      const files: Record<string, string> = {};
      let n = 0;
      for (const project of [...projects].sort()) {
        const { records } = await OPS["messages.untaken"](db, { project });
        files[storeFileFor(project)] = renderQueue(records);
        n += records.length;
      }
      return { n, files };
    },
  },
  digests: {
    firstRelease: FIRST_RECORDS_RELEASE,
    reads: "digests on the hub",
    noun: "digest",
    needs: ["claims"],
    writer: "dispatcher",
    files: (store: any) => digestFiles(store),
    read: (store: any) =>
      recordsSide(store, digestFiles(store), STATUS_SUFFIX, (text, file) => {
        const d = parseDigest(text, file);
        return { record: d, at: d.at };
      }),
    import: (db: any, rows: any[]) => OPS["records.import"](db, { kind: "digest", rows }),
    imported: async () => "",
    shown: (texts: Record<string, string | null>) => filesShown("digest files", texts),
  },
  machines: {
    firstRelease: FIRST_RECORDS_RELEASE,
    reads: "machine records on the hub",
    noun: "machine record",
    needs: ["claims"],
    writer: "dispatcher",
    files: (store: any) => machineFiles(store),
    read: (store: any) =>
      recordsSide(store, machineFiles(store), MACHINE_SUFFIX, (text, file) => {
        const r = parseMachineRecord(text, file);
        return { record: r, at: r.at };
      }),
    import: (db: any, rows: any[]) => OPS["records.import"](db, { kind: "machine", rows }),
    imported: async () => "",
    shown: (texts: Record<string, string | null>) => filesShown("machine record files", texts),
  },
  answers: {
    firstRelease: FIRST_RECORDS_RELEASE,
    reads: "answers on the hub",
    noun: "answer",
    needs: ["claims"],
    writer: "risa fleet answer",
    files: (store: any) => answersFiles(store),
    read(store: any) {
      const texts: Record<string, string | null> = {};
      const files = [];
      let n = 0;
      for (const file of answersFiles(store)) {
        const text = store.read(file, { fetch: false });
        texts[file] = text ?? null;
        if (text === null || text === undefined) continue;
        const { seq, answers } = parseAnswers(text, file);
        for (const e of answers)
          if (!Number.isSafeInteger(e?.n) || Number.isNaN(Date.parse(e?.at)))
            throw new Error(`${file}: an entry without its n or time`);
        files.push({ project: file.slice(0, -ANSWERS_SUFFIX.length), seq, answers });
        n += answers.length;
      }
      return { n, texts, value: files };
    },
    import: (db: any, files: any[]) => OPS["answers.import"](db, { files }),
    imported: async () => "",
    shown: (texts: Record<string, string | null>) => filesShown("answers files", texts),
  },
};

/** The store's files ending in SUFFIX, from the last fetched copy. */
const filesOf = (store: any, suffix: string): string[] =>
  store.names({ fetch: false }).filter((f: string) => f.endsWith(suffix) && f !== suffix);

/** WHAT with the files read named: "digest files (a.status.json, …)". */
const filesShown = (what: string, texts: Record<string, string | null>) =>
  `${what} (${Object.keys(texts).join(", ") || "none"})`;

/**
 * The git side of a records kind: FILES (the store's files ending in SUFFIX), parsed by
 * PARSE (which throws naming the file), as records.import's rows keyed by the file's name
 * less SUFFIX.
 */
function recordsSide(
  store: any,
  files: string[],
  suffix: string,
  parse: (text: string, file: string) => { record: any; at?: unknown },
): GitSide {
  const texts: Record<string, string | null> = {};
  const rows = [];
  for (const file of files) {
    const text = store.read(file, { fetch: false });
    texts[file] = text ?? null;
    if (text === null || text === undefined) continue;
    const { record, at } = parse(text, file);
    const time = typeof at === "string" && !Number.isNaN(Date.parse(at)) ? at : undefined;
    rows.push({ key: file.slice(0, -suffix.length), record, ...(time ? { at: time } : {}) });
  }
  return { n: rows.length, texts, value: rows };
}

const QUEUE_SUFFIX = storeFileFor("");

/** Each records kind's files, from the last fetched copy: what its `read` reads and `files` lists. */
const digestFiles = (store: any) => filesOf(store, STATUS_SUFFIX);
const machineFiles = (store: any) => filesOf(store, MACHINE_SUFFIX);
const answersFiles = (store: any) => filesOf(store, ANSWERS_SUFFIX);

/** The store's queue files, from the last fetched copy. */
const queueFiles = (store: any): string[] => filesOf(store, QUEUE_SUFFIX);

/**
 * Run one cutover; the exit code.
 */
export async function cutover({
  store,
  kind,
  back = false,
  dryRun = false,
  digests,
  hub,
  hubShown = "the hub",
  dispatcherLive = [],
  machine = thisMachine(),
  now = Date.now(),
  first,
  records = {},
  out = console.log,
  err = console.error,
}: {
  store: {
    read: (file: string, opts?: { fetch?: boolean; strict?: boolean }) => string | null;
    names: (opts?: { fetch?: boolean }) => string[];
    writeFiles: Function;
  };
  kind: string;
  back?: boolean;
  dryRun?: boolean;
  digests?: Record<string, { release?: string | null }>;
  hub: () => Promise<any>;
  hubShown?: string;
  dispatcherLive?: string[] | boolean;
  machine?: string;
  now?: number;
  first?: string;
  records?: { hub?: (op: string, args?: any) => any; env?: NodeJS.ProcessEnv; log?: (line: string) => void };
  out?: (line: string) => void;
  err?: (line: string) => void;
}) {
  const verb = `db cutover ${kind}${back ? " --back" : ""}`;
  const refuse = (why: string) => {
    err(`${verb}: refused, nothing changed: ${why}`);
    return 1;
  };
  if (!Object.hasOwn(KINDS, kind)) {
    err(`db cutover: no kind ${JSON.stringify(kind)} (${Object.keys(KINDS).join(", ")})`);
    return 2;
  }
  const table: Record<string, any> = KINDS;
  const K = table[kind];
  if (back && !K.export)
    return refuse(`${kind} is one-way: its cutover has no --back (move the hub whole instead)`);
  const live = Array.isArray(dispatcherLive) ? dispatcherLive : dispatcherLive ? ["this machine"] : [];
  if (live.length)
    return refuse(
      `the dispatcher runs here (${live.join(", ")}): stop it first (risa dispatch --stop), then rerun`,
    );

  let kinds;
  try {
    kinds = parseMarker(store.read(MARKER_FILE, { strict: true })).kinds;
  } catch (e) {
    return refuse(`the store's ${MARKER_FILE} can't be read: ${e instanceof Error ? e.message : e}`);
  }
  if (kinds.includes(kind) !== back) {
    out(`${kind} already live on ${back ? "git" : "the hub"} (${MARKER_FILE}): nothing to do`);
    return 0;
  }
  /** The refusal for a hub that can't serve WHAT, else E rethrown. */
  const unserved = (e: unknown, what: string) => {
    if (!(e instanceof HubDown || e instanceof HubOld)) throw e;
    return refuse(
      `the hub is down or too old, so ${what} could not be read from it: ${redact(e instanceof Error ? e.message : String(e))}`,
    );
  };
  if (back) {
    const after = kinds.filter((k) => table[k]?.needs?.includes(kind)).sort();
    if (after.length)
      return refuse(
        `${after.join(", ")} ${after.length === 1 ? "is" : "are"} on the hub and need${after.length === 1 ? "s" : ""} ${kind} there`,
      );
  } else {
    const lacking = (K.needs ?? []).filter((k: string) => !kinds.includes(k));
    if (lacking.length)
      return refuse(
        `${kind} needs ${lacking.join(", ")} on the hub first (risa db cutover ${lacking[0]}), and ${MARKER_FILE} doesn't list ${lacking.join(", ")}`,
      );
    const release = first ?? K.firstRelease;
    if (!isVersion(release))
      return refuse(
        `the code that reads ${K.reads} is not in a release yet (its first release is ${JSON.stringify(release)}): ship it, then rerun`,
      );
    let pins;
    try {
      pins = digests ?? digestsNow({ store, ...records });
    } catch (e) {
      return unserved(e, "the pins (the digests' releases)");
    }
    const old = tooOld(pins, release);
    if (old.length)
      return refuse(
        `every project must pin ${release} or later, the first release that reads ${K.reads}: ${old.join(", ")}`,
      );
  }

  let db;
  try {
    db = await hub();
  } catch (e) {
    if (!(e instanceof HubDown)) throw e;
    return refuse(`the hub can't be reached: ${redact(e.message)}`);
  }
  try {
    if (back) {
      const schema = await schemaOf(db);
      if (schema < LOWEST_SCHEMA)
        return refuse(`the hub's schema is ${schema}, below the ${LOWEST_SCHEMA} this release needs`);
    } else {
      const pending = await pendingOf(db);
      if (pending.length)
        return refuse(
          `the hub has ${plural(pending.length, "pending migration")} (${pending.map((f: { file: string }) => f.file).join(", ")}): run risa db migrate first`,
        );
    }

    let machines;
    try {
      machines = machinesNow({ store, now, ...records });
    } catch (e) {
      return unserved(e, "the other machines' records");
    }
    const others = Object.keys(machines)
      .filter((m) => m !== machine)
      .sort();
    if (others.length)
      out(
        `stop the dispatchers on ${others.join(", ")} first (risa dispatch --stop on each): one running there still writes ${kind} to ${back ? "the hub" : "git"}`,
      );

    if (back) {
      const { n, files } = await K.export(db, store);
      const shown = K.shown(files);
      out(
        `${dryRun ? "would move" : "moving"} ${plural(n, K.noun)} from ${hubShown} to the store's ${shown}, and drop ${kind} from ${MARKER_FILE}`,
      );
      if (dryRun) {
        out("dry run: nothing changed");
        return 0;
      }
      store.writeFiles(
        [...Object.keys(files), MARKER_FILE],
        (texts: Record<string, string | null>) => ({
          ...files,
          [MARKER_FILE]: markerText(parseMarker(texts[MARKER_FILE]).kinds.filter((k) => k !== kind)),
        }),
        `fleet: ${kind} back to git (risa db cutover --back)`,
      );
      out(`moved ${plural(n, K.noun)} to ${shown}: ${kind} is live on git again`);
      return 0;
    }

    let side: GitSide;
    try {
      side = K.read(store);
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    const shown = K.shown(side.texts);
    const read = Object.keys(side.texts);
    out(
      `${dryRun ? "would move" : "moving"} ${plural(side.n, K.noun)} from the store's ${shown} to ${hubShown}, and list ${kind} in ${MARKER_FILE}`,
    );
    if (dryRun) {
      out("dry run: nothing changed");
      return 0;
    }
    await K.import(db, side.value);
    try {
      store.writeFiles(
        [...read, MARKER_FILE],
        (texts: Record<string, string | null>) => {
          const moved = read.find((f) => (texts[f] ?? null) !== side.texts[f]);
          if (moved)
            throw new Error(
              `the store's ${moved} changed after the import: a ${K.writer ?? (kind === "claims" ? "dispatcher" : "sender")} still writes it; stop it and rerun`,
            );
          return {
            ...Object.fromEntries(read.map((f) => [f, null])),
            [MARKER_FILE]: markerText([...parseMarker(texts[MARKER_FILE]).kinds, kind]),
          };
        },
        `fleet: ${kind} live on the hub (risa db cutover)`,
      );
    } catch (e) {
      err(
        `${verb}: ${e instanceof Error ? e.message : e} (the hub holds the imported rows, unused: ${kind} stays live on git)`,
      );
      return 1;
    }
    out(
      `moved ${plural(side.n, K.noun)} to the hub${await K.imported(db)}: ${kind} is live on the hub; ${shown} ${read.length === 1 ? "stays" : "stay"} as ${read.length === 1 ? "it was" : "they were"} (risa db clear ${kind} removes them)`,
    );
    return 0;
  } finally {
    await db.end().catch(() => {});
  }
}

/**
 * Each kind's one read of its rows on the hub for `clear`: it answers, or throws HubDown or
 * HubOld (messages: the schema read the cutover's --back makes).
 */
const HUB_READS: Record<string, (db: any) => Promise<unknown>> = {
  claims: (db) => OPS["claims.list"](db),
  messages: async (db) => {
    const schema = await schemaOf(db);
    if (schema < LOWEST_SCHEMA) throw new HubOld(schema);
  },
  digests: (db) => OPS["records.list"](db, { kind: "digest" }),
  machines: (db) => OPS["records.list"](db, { kind: "machine" }),
  answers: (db) => OPS["answers.list"](db, {}),
};

/**
 * `risa db clear <kind>` (fleet-state-3-5, RISA-1407): removes a moved kind's files (what
 * its cutover imported, `KINDS[kind].files`) from the store in one commit; they stay in its
 * history. Refuses, removing nothing, unless each holds, read fresh in this order: the
 * store's remote answers (`store.head()`; then a fetch), its marker lists KIND, the hub
 * answers a read of KIND's rows (HUB: a function connecting to it), and no project's digest
 * (DIGESTS, else digestsNow through RECORDS) pins below the kind's first hub release (FIRST,
 * default its own) or names none: each such project named with its release and its digest's
 * age. No files: "nothing to clear". DRYRUN lists them. The write removes nothing if the
 * marker it reads in the same attempt no longer lists KIND (a --back meanwhile): refused.
 * Needs no dispatcher stopped; safe to run twice. The exit code: 0 cleared or nothing to
 * clear, 1 refused or the write failed (nothing written), 2 an unknown kind.
 */
export async function clear({
  store,
  kind,
  dryRun = false,
  hub,
  digests,
  records = {},
  first,
  now = Date.now(),
  out = console.log,
  err = console.error,
}: {
  store: {
    head: () => string | null;
    read: (file: string, opts?: { fetch?: boolean; strict?: boolean }) => string | null;
    names: (opts?: { fetch?: boolean }) => string[];
    writeFiles: Function;
  };
  kind: string;
  dryRun?: boolean;
  hub: () => Promise<any>;
  digests?: Record<string, { release?: string | null; at?: unknown }>;
  records?: { hub?: (op: string, args?: any) => any; env?: NodeJS.ProcessEnv; log?: (line: string) => void };
  first?: string;
  now?: number;
  out?: (line: string) => void;
  err?: (line: string) => void;
}) {
  const refuse = (why: string) => {
    err(`db clear ${kind}: refused, nothing cleared: ${why}`);
    return 1;
  };
  if (!Object.hasOwn(KINDS, kind)) {
    err(`db clear: no kind ${JSON.stringify(kind)} (${Object.keys(KINDS).join(", ")})`);
    return 2;
  }
  const table: Record<string, any> = KINDS;
  const K = table[kind];

  if (store.head() === null) return refuse("the store can't be reached (its remote doesn't answer)");
  store.names({ fetch: true });
  let kinds;
  try {
    kinds = parseMarker(store.read(MARKER_FILE, { fetch: false })).kinds;
  } catch (e) {
    return refuse(`the store's ${MARKER_FILE} can't be read: ${e instanceof Error ? e.message : e}`);
  }
  if (!kinds.includes(kind))
    return refuse(`${kind} is not on the hub (${MARKER_FILE} doesn't list it): its files are live`);

  const unserved = (e: unknown, what: string) => {
    if (!(e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes((e as any)?.name)))
      throw e;
    return refuse(
      `the hub is down or too old, so ${what} could not be read from it: ${redact(e instanceof Error ? e.message : String(e))}`,
    );
  };
  try {
    const db = await hub();
    try {
      await HUB_READS[kind](db);
    } finally {
      await db.end().catch(() => {});
    }
  } catch (e) {
    return unserved(e, `${kind}`);
  }

  let pins;
  try {
    pins = digests ?? digestsNow({ store, ...records });
  } catch (e) {
    return unserved(e, "the pins (the digests' releases)");
  }
  const release = first ?? K.firstRelease;
  if (!isVersion(release))
    return refuse(
      `the code that reads ${K.reads} is not in a release yet (its first release is ${JSON.stringify(release)}): ship it, then rerun`,
    );
  const old = tooOld(pins, release, { now });
  if (old.length)
    return refuse(
      `every project must pin ${release} or later, the first release that reads ${K.reads}: ${old.join(", ")}`,
    );

  const files: string[] = K.files(store);
  if (!files.length) {
    out(`${kind}: nothing to clear (no ${kind} files in the store)`);
    return 0;
  }
  if (dryRun) {
    out(`would clear ${plural(files.length, `${kind} file`)}: ${files.join(", ")}`);
    out("dry run: nothing cleared");
    return 0;
  }
  let unlisted = false;
  let commit;
  try {
    commit = store.writeFiles(
      [...files, MARKER_FILE],
      (texts: Record<string, string | null>) => {
        let listed = false;
        try {
          listed = parseMarker(texts[MARKER_FILE]).kinds.includes(kind);
        } catch {
          // A marker that doesn't read lists nothing.
        }
        unlisted = !listed;
        return {
          ...Object.fromEntries(files.map((f) => [f, listed ? REMOVE : null])),
          // The marker as it is: null leaves it (never its text, which would write what was read).
          [MARKER_FILE]: null,
        };
      },
      `fleet: ${kind}'s files cleared (risa db clear)`,
    );
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    err(`db clear ${kind}: ${e.message}`);
    return 1;
  }
  if (unlisted)
    return refuse(`${MARKER_FILE} stopped listing ${kind} (a --back ran meanwhile): its files are live`);
  if (!commit) {
    out(`${kind}: nothing to clear (no ${kind} files in the store)`);
    return 0;
  }
  out(
    `cleared ${plural(files.length, `${kind} file`)}: ${files.join(", ")} (they remain in the store's history)`,
  );
  return 0;
}
