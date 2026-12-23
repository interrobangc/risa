// The backlog reads made in a caller's process, with no node child: the dispatcher tick's
// (RISA-4473), what `backlog prd list --json --items [--fetch] [--digest]` prints, and a slice
// start's (RISA-4554), `prd list --json`'s rows with `list --prd <topic> --json --notes`'s. The
// steps are the command's own: the filing queue filed first on the hub, then the rows and the
// items. Their git calls (the store's one fetch among them) stay children, each with its own
// limit. Their hub calls run on this process's hub thread (hub-worker.ts, RISA-4562), each with
// the hub's limit, on one connection closed as the read ends.
import { configPath, loadConfig, planningStore } from "../loops/config/config.ts";
import { newRun } from "./backlog-context.ts";
import { fileWaiting } from "./storage/drain.ts";
import { listedItems } from "./backlog-read.ts";
import { current } from "./storage/homes.ts";
import { hubErrorLine, hubOf } from "./storage/hub-home.ts";
import { heldHub } from "../loops/store/hub-worker.ts";
import { listItems, listRows } from "./backlog-topics.ts";
import type { Notice } from "./notices.ts";
import type { BacklogRun, Handed as Facts } from "./backlog-context.ts";

/** What each read is handed: what the backlog can't know (backlog-context.ts). */
type Handed = Facts & { env?: NodeJS.ProcessEnv };

/**
 * FN on a run of MAIN's own config, as the command run there finds it, not that of the folder the
 * caller started in (RISA-4578). A read's warnings are dropped, as a
 * caller dropped a successful child's stderr. DRIFT: a fetch checks the frozen files. Beside FN's
 * answer, `notices`: what the caller must send (notices.ts).
 */
function reading<T extends object>(
  main: string,
  { env = process.env, planned, areas, drift = false }: Handed & { drift?: boolean },
  fn: (run: BacklogRun) => T,
): T & { notices: Notice[] } {
  const { config, path: configFile } = loadConfig({ path: configPath(env, main), env });
  const planning = planningStore(config) !== null;
  const held = heldHub();
  try {
    const run = newRun(config, env, {
      configFile,
      here: main,
      warn: () => {},
      planned,
      areas,
      checkDrift: planning && drift,
    });
    if (planning) {
      // The URL is looked up at the first call: a project not on the hub needs none.
      let call: typeof run.hub;
      run.hub = (op, args) => (call ??= hubOf(config, env, undefined, held.call))(op, args);
    }
    return { ...fn(run), notices: run.notices };
  } catch (e) {
    const line = hubErrorLine(e, config);
    if (line) throw Object.assign(new Error(line, { cause: e }), { name: "HubDown", backlog: true });
    throw e;
  } finally {
    held.drop();
  }
}

/**
 * MAIN's registry rows, open items and blocked count; with DIGEST the digest's fields and the
 * closed ids too; with FETCH the store fetched first. A moved project whose hub is down, too
 * old or not configured throws HubDown, its message the command's line, `backlog` set.
 */
export function tickRead(
  main: string,
  { digest = false, fetch = false, ...handed }: { digest?: boolean; fetch?: boolean } & Handed,
) {
  return reading(main, { ...handed, drift: true }, (run) => {
    fileWaiting(run, { landed: null });
    const { b, copy, rows } = listRows(run, { fetch });
    return { rows, ...listItems(run, b, copy, { digest }) };
  });
}

/** FN's answer, or null when it fails. */
function orNull<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    // fallback: each read is best effort, as the command it replaces was for its caller
    return null;
  }
}

/**
 * MAIN's registry rows and TOPIC's items for a slice's start, each null when it couldn't be
 * read. The caller has fetched the store: every read takes that copy.
 */
export function sliceRead(main: string, topic: string, handed: Handed) {
  return reading(main, handed, (run) => {
    orNull(() => fileWaiting(run, { landed: null }));
    const copy = orNull(() => current(run, { fetch: false }));
    if (!copy) return { rows: null, items: null };
    return {
      rows: orNull(() => listRows(run, { copy, fetchPlans: false }).rows),
      items: orNull(() => listedItems(run, { prd: topic }, copy)),
    };
  });
}
