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
// Each run names the other machines with a live record (fleet-machine.mjs machinesNow):
// their dispatchers must be stopped first. The hub is reached directly (connect, OPS): this
// module is the command, not a caller.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { digestsNow } from "./fleet-budget.mjs";
import { CLAIMS_FILE, parseClaims, renderClaims } from "./fleet-claims.mjs";
import { parseAnswers } from "./fleet-asks.mjs";
import { STATUS_SUFFIX, parseDigest } from "./fleet-digest.mjs";
import { MACHINE_SUFFIX, machinesNow, parseMachineRecord } from "./fleet-machine.mjs";
import { ANSWERS_SUFFIX } from "./fleet.mjs";
import { HubDown, HubOld, LOWEST_SCHEMA, migrationFiles, redact, schemaOf, versionBelow } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { FIRST_MARKER_RELEASE, MARKER_FILE, markerText, parseMarker, thisMachine } from "./live-backend.mjs";
import { parseQueue, renderQueue, storeFileFor } from "./messages.mjs";

/**
 * The first release that reads messages on the hub (the outbox, pickup from the hub): the
 * release shipping fleet-state-2's slices 1 to 6; the orchestrator sets it to the one that
 * actually ships them.
 */
export const FIRST_MESSAGES_RELEASE = "0.7.0";

/**
 * The first release that reads digests, machine records and answers on the hub: the word
 * `unreleased` until `risa ship` stamps the version it ships into it (a cutover refuses
 * while it isn't a version).
 */
export const FIRST_RECORDS_RELEASE = "unreleased";

/** Whether RELEASE reads as a version. @param {unknown} release */
const isVersion = (release) => /^v?\d+\.\d+\.\d+/.test(String(release));

/** Whether PID is a live process (EPERM: alive, someone else's). */
const pidAlive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/**
 * The main checkouts in MAINS whose dispatcher runs: a live pid in `.loops/.dispatch.lock`.
 * @param {string[]} mains @param {{ alive?: (pid: number) => boolean }} [probes]
 * @returns {string[]}
 */
export function dispatchersHere(mains, { alive = pidAlive } = {}) {
  return [...new Set(mains)].filter((main) => {
    try {
      const pid = Number(readFileSync(join(main, ".loops", ".dispatch.lock"), "utf8").trim());
      return Number.isInteger(pid) && pid > 0 && alive(pid);
    } catch {
      return false;
    }
  });
}

/**
 * The projects whose digest doesn't pin FIRST or later (default: the first release that
 * reads the marker), one phrase each.
 * @param {Record<string, { release?: string | null }>} digests
 * @param {string} [first]
 * @returns {string[]}
 */
export function tooOld(digests, first = FIRST_MARKER_RELEASE) {
  return Object.entries(digests)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([project, d]) => {
      const release = d?.release;
      if (!release) return [`${project} (no release in its digest)`];
      if (!isVersion(release)) return [`${project} (pins ${JSON.stringify(release)}, not a version)`];
      return versionBelow(release, first) ? [`${project} (pins ${release})`] : [];
    });
}

/** The migration files the hub hasn't applied. */
async function pendingOf(/** @type {any} */ db) {
  const done = new Set();
  if (await schemaOf(db))
    for (const r of await db.query("select n from schema_migrations")) done.add(Number(r.n));
  return migrationFiles().filter((f) => !done.has(f.n));
}

const plural = (/** @type {number} */ n, /** @type {string} */ what) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** A kind's git side as read for a forward run: the count, the files read and what to import. */
/** @typedef {{ n: number, texts: Record<string, string | null>, value: any }} GitSide */

/**
 * The kinds a cutover moves, by name. Each has the first release that reads it on the hub
 * (`firstRelease`, `reads` saying what that release reads), the word for one row (`noun`),
 * and its two moves: `read(store)` the git side (a GitSide; throws on a file it can't
 * parse), `import(db, value)` it onto the hub, `imported(db)` what the done line adds,
 * `shown(texts)` the git files named in the lines, and `export(db, store)` the hub's rows
 * as the git files' new texts ({ n, files }); a kind with no `export` is one-way. `needs`
 * names the kinds the marker must list first; `writer` what still writes its files.
 */
export const KINDS = {
  claims: {
    firstRelease: FIRST_MARKER_RELEASE,
    reads: MARKER_FILE,
    noun: "claim",
    read(/** @type {any} */ store) {
      const text = store.read(CLAIMS_FILE, { fetch: false });
      const value = parseClaims(text);
      return { n: value.claims.length, texts: { [CLAIMS_FILE]: text ?? null }, value };
    },
    import: (/** @type {any} */ db, /** @type {any} */ value) => OPS["claims.import"](db, value),
    async imported(/** @type {any} */ db) {
      const fenced = (await OPS["claims.list"](db)).claims;
      return fenced.length
        ? ` (${fenced.map((c) => `${c.project}/${c.topic} fence ${c.fence}`).join(", ")})`
        : "";
    },
    shown: () => CLAIMS_FILE,
    async export(/** @type {any} */ db) {
      const exported = await OPS["claims.export"](db);
      return { n: exported.claims.length, files: { [CLAIMS_FILE]: renderClaims(exported) } };
    },
  },
  messages: {
    firstRelease: FIRST_MESSAGES_RELEASE,
    reads: "messages on the hub",
    noun: "message",
    read(/** @type {any} */ store) {
      /** @type {Record<string, string | null>} */
      const texts = {};
      const records = [];
      for (const file of queueFiles(store)) {
        const text = store.read(file, { fetch: false });
        texts[file] = text ?? null;
        records.push(...parseQueue(text, file));
      }
      return { n: records.length, texts, value: records };
    },
    import: (/** @type {any} */ db, /** @type {any[]} */ records) =>
      OPS["messages.sync"](db, { entries: records }),
    imported: async () => "",
    shown: (/** @type {Record<string, string | null>} */ texts) => filesShown("queue files", texts),
    async export(/** @type {any} */ db, /** @type {any} */ store) {
      const projects = new Set(queueFiles(store).map((f) => f.slice(0, -QUEUE_SUFFIX.length)));
      for (const r of await db.query("select distinct to_project from messages where taken_at is null"))
        projects.add(r.to_project);
      /** @type {Record<string, string>} */
      const files = {};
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
    read: (/** @type {any} */ store) =>
      recordsSide(store, STATUS_SUFFIX, (text, file) => {
        const d = parseDigest(text, file);
        return { record: d, at: d.at };
      }),
    import: (/** @type {any} */ db, /** @type {any[]} */ rows) =>
      OPS["records.import"](db, { kind: "digest", rows }),
    imported: async () => "",
    shown: (/** @type {Record<string, string | null>} */ texts) => filesShown("digest files", texts),
  },
  machines: {
    firstRelease: FIRST_RECORDS_RELEASE,
    reads: "machine records on the hub",
    noun: "machine record",
    needs: ["claims"],
    writer: "dispatcher",
    read: (/** @type {any} */ store) =>
      recordsSide(store, MACHINE_SUFFIX, (text, file) => {
        const r = parseMachineRecord(text, file);
        return { record: r, at: r.at };
      }),
    import: (/** @type {any} */ db, /** @type {any[]} */ rows) =>
      OPS["records.import"](db, { kind: "machine", rows }),
    imported: async () => "",
    shown: (/** @type {Record<string, string | null>} */ texts) => filesShown("machine record files", texts),
  },
  answers: {
    firstRelease: FIRST_RECORDS_RELEASE,
    reads: "answers on the hub",
    noun: "answer",
    needs: ["claims"],
    writer: "risa fleet answer",
    read(/** @type {any} */ store) {
      /** @type {Record<string, string | null>} */
      const texts = {};
      const files = [];
      let n = 0;
      for (const file of filesOf(store, ANSWERS_SUFFIX)) {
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
    import: (/** @type {any} */ db, /** @type {any[]} */ files) => OPS["answers.import"](db, { files }),
    imported: async () => "",
    shown: (/** @type {Record<string, string | null>} */ texts) => filesShown("answers files", texts),
  },
};

/** The store's files ending in SUFFIX, from the last fetched copy. @param {any} store @param {string} suffix @returns {string[]} */
const filesOf = (store, suffix) =>
  store.names({ fetch: false }).filter((/** @type {string} */ f) => f.endsWith(suffix) && f !== suffix);

/** WHAT with the files read named: "digest files (a.status.json, …)". */
const filesShown = (/** @type {string} */ what, /** @type {Record<string, string | null>} */ texts) =>
  `${what} (${Object.keys(texts).join(", ") || "none"})`;

/**
 * The git side of a records kind: every store file ending in SUFFIX, parsed by PARSE (which
 * throws naming the file), as records.import's rows keyed by the file's name less SUFFIX.
 * @param {any} store @param {string} suffix
 * @param {(text: string, file: string) => { record: any, at?: unknown }} parse
 * @returns {GitSide}
 */
function recordsSide(store, suffix, parse) {
  /** @type {Record<string, string | null>} */
  const texts = {};
  const rows = [];
  for (const file of filesOf(store, suffix)) {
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

/** The store's queue files, from the last fetched copy. @param {any} store @returns {string[]} */
const queueFiles = (store) => filesOf(store, QUEUE_SUFFIX);

/**
 * Run one cutover; the exit code.
 * @param {{
 *   store: { read: Function, names: Function, writeFiles: Function },
 *   kind: string, back?: boolean, dryRun?: boolean,
 *   digests?: Record<string, { release?: string | null }>,
 *   hub: () => Promise<any>, hubShown?: string,
 *   dispatcherLive?: string[] | boolean,
 *   machine?: string, now?: number, first?: string,
 *   records?: { hub?: (op: string, args?: any) => any, env?: NodeJS.ProcessEnv, log?: (line: string) => void },
 *   out?: (line: string) => void, err?: (line: string) => void,
 * }} opts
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
}) {
  const verb = `db cutover ${kind}${back ? " --back" : ""}`;
  const refuse = (/** @type {string} */ why) => {
    err(`${verb}: refused, nothing changed: ${why}`);
    return 1;
  };
  if (!Object.hasOwn(KINDS, kind)) {
    err(`db cutover: no kind ${JSON.stringify(kind)} (${Object.keys(KINDS).join(", ")})`);
    return 2;
  }
  /** @type {Record<string, any>} */
  const table = KINDS;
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
  const unserved = (/** @type {unknown} */ e, /** @type {string} */ what) => {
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
    const lacking = (K.needs ?? []).filter((/** @type {string} */ k) => !kinds.includes(k));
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
          `the hub has ${plural(pending.length, "pending migration")} (${pending.map((f) => f.file).join(", ")}): run risa db migrate first`,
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
        (/** @type {Record<string, string | null>} */ texts) => ({
          ...files,
          [MARKER_FILE]: markerText(parseMarker(texts[MARKER_FILE]).kinds.filter((k) => k !== kind)),
        }),
        `fleet: ${kind} back to git (risa db cutover --back)`,
      );
      out(`moved ${plural(n, K.noun)} to ${shown}: ${kind} is live on git again`);
      return 0;
    }

    /** @type {GitSide} */
    let side;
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
        (/** @type {Record<string, string | null>} */ texts) => {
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
      `moved ${plural(side.n, K.noun)} to the hub${await K.imported(db)}: ${kind} is live on the hub; ${shown} ${read.length === 1 ? "stays" : "stay"} as ${read.length === 1 ? "it was" : "they were"}`,
    );
    return 0;
  } finally {
    await db.end().catch(() => {});
  }
}
