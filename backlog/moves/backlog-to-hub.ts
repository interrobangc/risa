// The move (fleet-backlog slice 7): `risa backlog to-hub`, run by the user once per
// project, copies the project's backlog and archive from the inbox store into the hub's
// rows, checks the copy, and writes the switch file (storage/store-home.ts ON_HUB) beside them.
// The two git files stay where they are, frozen (storage/frozen.ts).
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
// Each import records its snapshot (the copied files' hashes, as the switch file holds
// them), and each confirm names the switch's: the hub makes the project live only over
// rows imported from the switch's files. Two machines moving while the backlog changes can
// import in either order, so a confirm the hub answers stale imports again from the tip's
// frozen files (checked against the switch's hashes, then byte for byte) and confirms again
// (storage/confirm.ts confirmMove; storage/hub-home.ts for the first write after a crash
// before the confirm). Once
// live, import is refused, so no later import replaces the rows.
//
// refreeze writes the frozen files' new hashes into the switch file, after the user has
// applied by hand what an older release wrote there. It copies nothing.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planningStore, storeNameOf } from "../../loops/config/config.ts";
import { versionBelow } from "../../loops/store/hub-db.ts";
import {
  MoveRefused as Refused,
  confirmMove,
  importChecked,
  snapshotOf,
  type Hub,
} from "../storage/confirm.ts";
import { hashOf } from "../storage/frozen.ts";
import { formOf } from "../form.ts";
import { hubOf } from "../storage/hub-home.ts";
import { switchPath } from "../storage/store-home.ts";
import { normal, type Texts } from "../storage/rows.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";

/** The tool's folder: an installed release's, or a checkout. */
const TOOL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

type Counts = { items: number; archived: number; topics: number };
export type MoveResult = { moved: Counts; unchecked: string[] } | { already: true } | { refused: string };

/** A hub error's refusal, or null for any other error. */
function hubRefusal(e: any) {
  if (e?.name === "HubDown") return `the hub is down (${e.message})`;
  if (e?.name === "HubOld") return "the hub's schema is older than this release (risa db migrate)";
  return null;
}

/** A switch file's value, {} when it can't be parsed. */
const switchValue = (text: string | null) => {
  try {
    const v = JSON.parse(String(text));
    return v && typeof v === "object" ? v : {};
  } catch {
    // fallback: the switch being there settles the move, readable or not; it is left untouched
    return {};
  }
};

/** The switch file's text. */
const switchText = (value: Record<string, unknown>) => `${JSON.stringify(value)}\n`;

/**
 * Whether the move may go ahead on this release: null, or why not. RUNNING is this
 * command's release, DIGEST the project's.
 */
function releaseRefusal(running: string | null, digest: Record<string, any> | undefined, project: string) {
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

/** What the move asks of other areas, each asked once it is needed (a HubDown from one is the move's refusal). */
export interface Releases {
  /** The release this command runs from; null: a checkout. */
  running(): string | null;
  /** The projects' digests by name: the machine each project's dispatcher is on, and the release it runs. */
  digests(): Record<string, any>;
  /** The names of the machines the hub knows. */
  machines(): string[];
}

/**
 * Move CONFIG's (a valid config's) backlog to the hub. Synchronous. `releases` is what other
 * areas know; `hub` injects the hub (default: hubCall with this machine's hub URL).
 */
export function moveToHub(
  config: Record<string, any>,
  opts: { releases: Releases; env: Record<string, string | undefined>; hub?: Hub; now?: number },
): MoveResult {
  const { releases, env, now = Date.now() } = opts;
  const planning = planningStore(config);
  if (!planning)
    return { refused: "the backlog is not in the inbox store (risa backlog to-store moves it there)" };
  const project = storeNameOf(config);
  const form = formOf(config);
  let call: Hub;
  try {
    call = hubOf(config, env, opts.hub);
  } catch (e) {
    if ((e as { name?: unknown } | null)?.name !== "NoHub") throw e;
    return { refused: "this machine has no hub configured (hub.url in ~/.risa/machine.json)" };
  }
  const store = storeFor(planning.repo, { env });
  const sw = switchPath(config) as string;
  try {
    /** The store's frozen files, as the clone's last fetch holds them. */
    const frozen = () => ({
      backlog: store.read(planning.backlog, { fetch: false }),
      archive: store.read(planning.archive, { fetch: false }),
    });
    // A fetched tip: the switch, the digests and the files are read from it.
    const onTip = store.read(sw, { fetch: true });
    if (onTip !== null) {
      confirmMove(form, call, project, snapshotOf(switchValue(onTip)), frozen);
      return { already: true };
    }
    // HubDown or HubOld before anything else is read.
    call("backlog.state", { project });
    const running = releases.running();
    const digest = releases.digests()[project];
    const why = releaseRefusal(running, digest, project);
    if (why) return { refused: why };
    const unchecked = releases
      .machines()
      .filter((m) => m !== digest?.machine)
      .sort();
    let moved: Counts | null = null;
    let already = false;
    /** The snapshot the switch on the pushed tip names, and that tip's frozen files. */
    let snapshot: string | undefined;
    let tipTexts: { backlog: string | null; archive: string | null } = { backlog: null, archive: null };
    store.writeFiles(
      [planning.backlog, planning.archive, sw],
      (tip) => {
        moved = null;
        already = tip[sw] != null;
        tipTexts = { backlog: tip[planning.backlog] ?? null, archive: tip[planning.archive] ?? null };
        if (already) {
          snapshot = snapshotOf(switchValue(tip[sw] ?? null));
          return {};
        }
        const texts = { backlog: tip[planning.backlog], archive: tip[planning.archive] ?? null };
        if (texts.backlog == null) throw new Refused(`the inbox store holds no ${planning.backlog}`);
        const ok = normal(form, texts as Texts);
        if (ok !== true)
          throw new Refused(
            `${planning.backlog} or its archive is not in normal form (first at ${ok.first}): run risa backlog doctor`,
          );
        const hashes = { backlog: hashOf(texts.backlog), archive: hashOf(texts.archive) };
        snapshot = snapshotOf(hashes);
        moved = importChecked(form, call, project, texts as Texts, snapshot);
        return {
          [sw]: switchText({
            v: 1,
            project,
            at: new Date(now).toISOString(),
            ...hashes,
          }),
          [planning.backlog]: texts.backlog,
          [planning.archive]: texts.archive,
        };
      },
      `backlog: ${project} moved to the hub; these files stay, frozen`,
      { log: () => {} },
    );
    confirmMove(form, call, project, snapshot, () => tipTexts);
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
 * project not moved. CONFIG is a valid config.
 */
export function refreeze(
  config: Record<string, any>,
  { env, now = Date.now() }: { env: Record<string, string | undefined>; now?: number },
): { frozen: string | null } | { refused: string } {
  const planning = planningStore(config);
  if (!planning) return { refused: "the backlog is not in the inbox store, so it was never moved" };
  const sw = switchPath(config) as string;
  let moved = true;
  const sha = storeFor(planning.repo, { env }).writeFiles(
    [planning.backlog, planning.archive, sw],
    (tip) => {
      moved = tip[sw] != null;
      if (!moved) return {};
      let value = {};
      try {
        value = JSON.parse(tip[sw] as string) ?? {};
      } catch {
        // fallback: an unreadable switch is still the switch: written whole again
      }
      const hashes = {
        backlog: hashOf(tip[planning.backlog] ?? null),
        archive: hashOf(tip[planning.archive] ?? null),
      };
      const v = value as Record<string, unknown>;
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
