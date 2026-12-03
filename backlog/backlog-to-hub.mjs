// The move (fleet-backlog slice 7): `risa backlog to-hub`, run by the user once per
// project, copies the project's backlog and archive from the inbox store into the hub's
// rows, checks the copy, and writes the switch file (backlog-home.mjs ON_HUB) beside them.
// The two git files stay where they are, frozen (backlog-frozen.mjs).
//
// moveToHub refuses, writing no switch, while: the backlog isn't in the inbox store; this
// machine has no hub; the hub is down or too old; the command isn't run from an installed
// release; the project's digest is missing, or says nothing of what its dispatcher runs, or
// names an older release than this one (the digest's `running`, never its `release`, which
// for a project with no pin is the checkout's version); either file isn't in normal form.
// Then one store write over the backlog, the archive and the switch file, whose edit, on
// each tip it is given, imports the files (backlog.import, which leaves the rows not live),
// reads them back, renders them and compares them byte for byte with the tip's: a
// difference refuses, naming the first item or topic that differs. A push that loses the
// race runs the edit again on the new tip, so the switch is only written over the files
// copied and checked. Last, backlog.confirm makes the project live. A crash before the
// switch leaves rows nothing reads (the next run replaces them); after it, the first write
// or a rerun confirms. No local lock: the store's push check orders the writers.
//
// refreeze writes the frozen files' new hashes into the switch file, after the user has
// applied by hand what an older release wrote there. It copies nothing.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planningStore, storeNameOf } from "../loops/config.mjs";
import { digestsNow } from "../loops/fleet-budget.mjs";
import { MACHINE_SUFFIX } from "../loops/fleet-machine.mjs";
import { versionBelow } from "../loops/hub-db.mjs";
import { listRecords } from "../loops/hub-records.mjs";
import { runningRelease } from "../loops/pin.mjs";
import { hashOf } from "./backlog-frozen.mjs";
import { hubOf, rowsOf, switchPath } from "./backlog-home.mjs";
import { changes, normal, toRows, toTexts } from "./backlog-rows.mjs";
import { storeFor } from "./inbox-store.mjs";

/** The tool's folder: an installed release's, or a checkout. */
const TOOL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A refusal: the move stops, nothing more written. */
class Refused extends Error {}

/**
 * @typedef {(op: string, args?: any) => any} Hub
 * @typedef {{ moved: { items: number, archived: number, topics: number }, unchecked: string[] }
 *   | { already: true } | { refused: string }} MoveResult
 */

/** A hub error's refusal, or null for any other error. @param {any} e */
function hubRefusal(e) {
  if (e?.name === "HubDown") return `the hub is down (${e.message})`;
  if (e?.name === "HubOld") return "the hub's schema is older than this release (risa db migrate)";
  return null;
}

/** The switch file's text. */
const switchText = (/** @type {Record<string, any>} */ value) => `${JSON.stringify(value)}\n`;

/**
 * Whether the move may go ahead on this release: null, or why not.
 * @param {string | null} running this command's release
 * @param {Record<string, any> | undefined} digest the project's digest
 * @param {string} project
 */
function releaseRefusal(running, digest, project) {
  if (!running) return `run it from an installed release (this is ${TOOL_ROOT}, a checkout)`;
  if (!digest)
    return `no digest for ${project}: its dispatcher hasn't published one (start it on ${running} or later)`;
  const machine = digest.machine || "an unnamed machine";
  if (!digest.running)
    return `the dispatcher on ${machine} doesn't say what release it runs (a release before ${running}, or a checkout): run it from ${running} or later`;
  if (versionBelow(String(digest.running), running))
    return `the dispatcher on ${machine} runs ${digest.running}, older than ${running}: run it from ${running} or later`;
  return null;
}

/**
 * The machines the hub knows (its machine records; the store's files while they live in
 * git), by name.
 * @param {ReturnType<typeof storeFor>} store @param {Record<string, string | undefined>} env
 */
function knownMachines(store, env) {
  const listed = listRecords({
    store,
    markerKind: "machines",
    kind: "machine",
    env: /** @type {NodeJS.ProcessEnv} */ (env),
  });
  if ("rows" in listed) return listed.rows.map((r) => r.key);
  return store
    .names({ fetch: false })
    .filter((n) => n.endsWith(MACHINE_SUFFIX))
    .map((n) => n.slice(0, -MACHINE_SUFFIX.length));
}

/**
 * The first item or topic where the hub's read-back rows differ from the copied ones.
 * @param {import("./backlog-rows.mjs").Rows} copied @param {import("./backlog-rows.mjs").Rows} back
 */
function firstDiffering(copied, back) {
  const d = changes(copied, back);
  if (d.put.length) return d.put[0].id;
  if (d.drop.length) return copied.items.find((r) => r.n === d.drop[0])?.id ?? `item ${d.drop[0]}`;
  if (d.topics) {
    const key = (/** @type {any} */ t) => JSON.stringify(t);
    const was = new Set(copied.topics.map(key));
    return (
      d.topics.find((t) => !was.has(key(t)))?.topic ??
      copied.topics.find((t) => !d.topics?.some((u) => key(u) === key(t)))?.topic ??
      "the topic table"
    );
  }
  return "the preamble";
}

/**
 * Move CONFIG's backlog to the hub. Synchronous.
 * @param {Record<string, any>} config a valid config
 * @param {{ env?: Record<string, string | undefined>, hub?: Hub, running?: string | null,
 *   digests?: Record<string, any>, machines?: string[], now?: number }} [opts] `hub` injects
 *   the hub (default: hubCall with this machine's hub URL); `running` this command's release
 *   (default: pin.mjs runningRelease of the tool's folder); `digests` by project (default:
 *   fleet-budget.mjs digestsNow); `machines` the names the hub knows (default: its machine
 *   records)
 * @returns {MoveResult}
 */
export function moveToHub(config, opts = {}) {
  const { env = process.env, now = Date.now() } = opts;
  const planning = planningStore(config);
  if (!planning)
    return { refused: "the backlog is not in the inbox store (risa backlog to-store moves it there)" };
  const project = storeNameOf(config);
  /** @type {Hub} */
  let call;
  try {
    call = hubOf(config, env, opts.hub);
  } catch (e) {
    if (/** @type {any} */ (e)?.name !== "NoHub") throw e;
    return { refused: "this machine has no hub configured (hub.url in ~/.risa/machine.json)" };
  }
  const store = storeFor(planning.repo, { env });
  const sw = /** @type {string} */ (switchPath(config));
  try {
    // A fetched tip: the switch, the digests and the files are read from it.
    if (store.read(sw, { fetch: true }) !== null) {
      call("backlog.confirm", { project });
      return { already: true };
    }
    // HubDown or HubOld before anything else is read.
    call("backlog.state", { project });
    const running =
      opts.running === undefined ? runningRelease(TOOL_ROOT, env.HOME || homedir()) : opts.running;
    const digest = (opts.digests ?? digestsNow({ store, env: /** @type {NodeJS.ProcessEnv} */ (env) }))[
      project
    ];
    const why = releaseRefusal(running, digest, project);
    if (why) return { refused: why };
    const unchecked = (opts.machines ?? knownMachines(store, env))
      .filter((m) => m !== digest?.machine)
      .sort();
    /** @type {{ items: number, archived: number, topics: number } | null} */
    let moved = null;
    let already = false;
    store.writeFiles(
      [planning.backlog, planning.archive, sw],
      (tip) => {
        moved = null;
        already = tip[sw] != null;
        if (already) return {};
        const texts = { backlog: tip[planning.backlog], archive: tip[planning.archive] ?? null };
        if (texts.backlog == null) throw new Refused(`the inbox store holds no ${planning.backlog}`);
        const form = normal(/** @type {import("./backlog-rows.mjs").Texts} */ (texts));
        if (form !== true)
          throw new Refused(
            `${planning.backlog} or its archive is not in normal form (first at ${form.first}): run risa backlog doctor`,
          );
        const copied = toRows(/** @type {import("./backlog-rows.mjs").Texts} */ (texts));
        const r = call("backlog.import", { project, ...copied });
        if (r?.live) throw new Refused(`the hub already holds a live backlog for ${project}`);
        const read = call("backlog.read", { project, archived: true });
        if (!read) throw new Refused(`the hub holds no backlog for ${project} after the import`);
        const back = rowsOf(read);
        const out = toTexts(back);
        if (out.backlog !== texts.backlog || out.archive !== texts.archive)
          throw new Refused(
            `the hub's copy differs from the store's files (first at ${firstDiffering(copied, back)}); nothing is live`,
          );
        moved = {
          items: copied.items.filter((x) => !x.archived).length,
          archived: copied.items.filter((x) => x.archived).length,
          topics: copied.topics.length,
        };
        return {
          [sw]: switchText({
            v: 1,
            project,
            at: new Date(now).toISOString(),
            backlog: hashOf(texts.backlog),
            archive: hashOf(texts.archive),
          }),
          [planning.backlog]: texts.backlog,
          [planning.archive]: texts.archive,
        };
      },
      `backlog: ${project} moved to the hub; these files stay, frozen`,
      { log: () => {} },
    );
    call("backlog.confirm", { project });
    if (already || !moved) return { already: true };
    return { moved, unchecked };
  } catch (e) {
    if (e instanceof Refused) return { refused: e.message };
    const why = hubRefusal(e);
    if (why) return { refused: why };
    throw e;
  }
}

/**
 * Record the store tip's frozen files' hashes in a moved project's switch file: one store
 * write, the commit returned ({ frozen: null } when they already match); refused on a
 * project not moved.
 * @param {Record<string, any>} config a valid config
 * @param {{ env?: Record<string, string | undefined>, now?: number }} [opts]
 * @returns {{ frozen: string | null } | { refused: string }}
 */
export function refreeze(config, { env = process.env, now = Date.now() } = {}) {
  const planning = planningStore(config);
  if (!planning) return { refused: "the backlog is not in the inbox store, so it was never moved" };
  const sw = /** @type {string} */ (switchPath(config));
  let moved = true;
  const sha = storeFor(planning.repo, { env }).writeFiles(
    [planning.backlog, planning.archive, sw],
    (tip) => {
      moved = tip[sw] != null;
      if (!moved) return {};
      let value = {};
      try {
        value = JSON.parse(/** @type {string} */ (tip[sw])) ?? {};
      } catch {
        // an unreadable switch is still the switch: written whole again
      }
      const hashes = {
        backlog: hashOf(tip[planning.backlog] ?? null),
        archive: hashOf(tip[planning.archive] ?? null),
      };
      const v = /** @type {Record<string, any>} */ (value);
      if (v.backlog === hashes.backlog && (v.archive ?? null) === hashes.archive) return {};
      return {
        [sw]: switchText({
          v: 1,
          project: storeNameOf(config),
          ...value,
          refrozen: new Date(now).toISOString(),
          ...hashes,
        }),
      };
    },
    `backlog: ${storeNameOf(config)}'s frozen files' hashes recorded again`,
    { log: () => {} },
  );
  if (!moved) return { refused: `${storeNameOf(config)}'s backlog is not on the hub (risa backlog to-hub)` };
  return { frozen: sha };
}
