// `risa db cutover` (fleet-state, RISA-1325): moves one kind of fleet state between git
// (the inbox store's file) and the hub, and back. Only `claims` is a kind so far.
//
// cutover({ store, kind, back, dryRun, digests, hub, dispatcherLive, … }) returns the exit
// code (0 done or nothing to do, 1 refused or failed, 2 an unknown kind); OUT and ERR take
// one line each.
//
// - Forward: refuses, changing nothing, while a dispatcher runs on this machine
//   (dispatcherLive: the main checkouts whose `.loops/.dispatch.lock` holds a live pid),
//   while any project's digest pins a release below FIRST_MARKER_RELEASE, names none, or
//   names one that isn't a version (each project named, with its pin), while the hub
//   doesn't answer (HUB: a function connecting to it) or has pending migrations. Then it
//   imports the store's claims file into the hub (claims.import: every claim a new fence)
//   and adds the kind to the marker (live-backend.mjs) in one store write, which also
//   checks the claims file is still what was imported (else: a dispatcher wrote it; stop
//   it and rerun; the marker isn't written, so git stays live).
// - Back (--back): refuses while a dispatcher runs here or the hub can't serve; exports the
//   hub's claims into the store's claims file and drops the kind from the marker, in one
//   store write.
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
import { machinesNow } from "./fleet-machine.mjs";
import { HubDown, LOWEST_SCHEMA, migrationFiles, redact, schemaOf, versionBelow } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { FIRST_MARKER_RELEASE, MARKER_FILE, markerText, parseMarker, thisMachine } from "./live-backend.mjs";

/** The kinds a cutover moves. */
export const KINDS = ["claims"];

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
 * The projects whose digest doesn't pin a release that reads the marker, one phrase each.
 * @param {Record<string, { release?: string | null }>} digests
 * @returns {string[]}
 */
export function tooOld(digests) {
  return Object.entries(digests)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([project, d]) => {
      const release = d?.release;
      if (!release) return [`${project} (no release in its digest)`];
      if (!/^v?\d+\.\d+\.\d+/.test(String(release)))
        return [`${project} (pins ${JSON.stringify(release)}, not a version)`];
      return versionBelow(release, FIRST_MARKER_RELEASE) ? [`${project} (pins ${release})`] : [];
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

/**
 * Run one cutover; the exit code.
 * @param {{
 *   store: { read: Function, names: Function, writeFiles: Function },
 *   kind: string, back?: boolean, dryRun?: boolean,
 *   digests?: Record<string, { release?: string | null }>,
 *   hub: () => Promise<any>, hubShown?: string,
 *   dispatcherLive?: string[] | boolean,
 *   machine?: string, now?: number,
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
  out = console.log,
  err = console.error,
}) {
  const verb = `db cutover ${kind}${back ? " --back" : ""}`;
  const refuse = (/** @type {string} */ why) => {
    err(`${verb}: refused, nothing changed: ${why}`);
    return 1;
  };
  if (!KINDS.includes(kind)) {
    err(`db cutover: no kind ${JSON.stringify(kind)} (${KINDS.join(", ")})`);
    return 2;
  }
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
  if (!back) {
    const old = tooOld(digests ?? digestsNow({ store }));
    if (old.length)
      return refuse(
        `every project must pin ${FIRST_MARKER_RELEASE} or later, the first release that reads ${MARKER_FILE}: ${old.join(", ")}`,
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

    const others = Object.keys(machinesNow({ store, now }))
      .filter((m) => m !== machine)
      .sort();
    if (others.length)
      out(
        `stop the dispatchers on ${others.join(", ")} first (risa dispatch --stop on each): one running there still writes ${kind} to ${back ? "the hub" : "git"}`,
      );

    if (back) {
      const exported = await OPS["claims.export"](db);
      const n = exported.claims.length;
      out(
        `${dryRun ? "would move" : "moving"} ${plural(n, "claim")} from ${hubShown} to the store's ${CLAIMS_FILE}, and drop ${kind} from ${MARKER_FILE}`,
      );
      if (dryRun) {
        out("dry run: nothing changed");
        return 0;
      }
      store.writeFiles(
        [CLAIMS_FILE, MARKER_FILE],
        (/** @type {Record<string, string | null>} */ texts) => ({
          [CLAIMS_FILE]: renderClaims(exported),
          [MARKER_FILE]: markerText(parseMarker(texts[MARKER_FILE]).kinds.filter((k) => k !== kind)),
        }),
        `fleet: ${kind} back to git (risa db cutover --back)`,
      );
      out(`moved ${plural(n, "claim")} to ${CLAIMS_FILE}: ${kind} is live on git again`);
      return 0;
    }

    const claimsText = store.read(CLAIMS_FILE, { fetch: false });
    let claims;
    try {
      claims = parseClaims(claimsText);
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    const n = claims.claims.length;
    out(
      `${dryRun ? "would move" : "moving"} ${plural(n, "claim")} from the store's ${CLAIMS_FILE} to ${hubShown}, and list ${kind} in ${MARKER_FILE}`,
    );
    if (dryRun) {
      out("dry run: nothing changed");
      return 0;
    }
    await OPS["claims.import"](db, claims);
    try {
      store.writeFiles(
        [CLAIMS_FILE, MARKER_FILE],
        (/** @type {Record<string, string | null>} */ texts) => {
          if ((texts[CLAIMS_FILE] ?? null) !== (claimsText ?? null))
            throw new Error(
              `the store's ${CLAIMS_FILE} changed after the import: a dispatcher still writes it; stop it and rerun`,
            );
          return {
            [CLAIMS_FILE]: null,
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
    const fenced = (await OPS["claims.list"](db)).claims;
    out(
      `moved ${plural(n, "claim")} to the hub${n ? ` (${fenced.map((c) => `${c.project}/${c.topic} fence ${c.fence}`).join(", ")})` : ""}: ${kind} is live on the hub; ${CLAIMS_FILE} stays as it was`,
    );
    return 0;
  } finally {
    await db.end().catch(() => {});
  }
}
