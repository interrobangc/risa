// The backlog reads made in a caller's process, with no node child: the dispatcher tick's
// (RISA-4473), what `backlog prd list --json --items [--fetch] [--digest]` prints, and a slice
// start's (RISA-4554), `prd list --json`'s rows with `list --prd <topic> --json --notes`'s. The
// steps are the command's own: the filing queue filed first on the hub, then the rows and the
// items. Their git calls (the store's one fetch among them) stay children, each with its own
// limit. Their hub calls run on this process's hub thread (hub-worker.ts, RISA-4562), each with
// the hub's limit, on one connection closed as the read ends.
import * as home from "./backlog-home.ts";
import * as frozen from "./backlog-frozen.ts";
import * as inboxCommands from "./inbox/inbox-commands.ts";
import * as storeRead from "../loops/store/private-store-read.ts";
import * as storeWrite from "../loops/store/private-store-write.ts";
import * as queueing from "./backlog-queue.ts";
import { configPath, inboxStore, loadConfig, planningStore } from "../loops/config/config.ts";
import { newRun } from "./backlog-context.ts";
import { fileWaiting } from "./backlog-filing-queue.ts";
import { listedItems } from "./backlog-read.ts";
import { hubErrorLine } from "./backlog-store-io.ts";
import { withParseConfig } from "./parse-config.ts";
import { heldHub } from "../loops/store/hub-worker.ts";
import { listItems, listRows } from "./backlog-topics.ts";
import type { BacklogRun, Planned } from "./backlog-context.ts";

/** How the caller sends a line to a role. */
type Send = (m: { main: string; project: string; text: string; session: string }) => string;

/**
 * What each read is handed: SEND carries the word of a refused entry or a drifted frozen file,
 * PLANNED says which topics have a plan in the store.
 */
type Handed = { env?: NodeJS.ProcessEnv; send: Send; planned: Planned };

/**
 * FN on a run of MAIN's own config, as the command run there finds it, not that of the folder the
 * caller started in; the parsers on it too (RISA-4578). A read's warnings are dropped, as a
 * caller dropped a successful child's stderr. DRIFT: a fetch checks the frozen files.
 */
function reading<T>(
  main: string,
  { env = process.env, send, planned, drift = false }: Handed & { drift?: boolean },
  fn: (run: BacklogRun) => T,
): T {
  const { config, path: configFile } = loadConfig({ path: configPath(env, main), env });
  const planning = planningStore(config) !== null;
  const held = heldHub();
  try {
    const run = newRun(config, env, {
      configFile,
      here: main,
      warn: () => {},
      planned,
      loaded: {
        store: inboxStore(config) ? { ...inboxCommands, ...storeRead, ...storeWrite } : null,
        home: planning ? home : null,
        queueing: planning ? queueing : null,
        frozen: planning && drift ? { ...frozen, send } : null,
      },
    });
    if (planning) {
      // The URL is looked up at the first call: a project not on the hub needs none.
      let call: typeof run.hub;
      run.hub = (op, args) => (call ??= home.hubOf(config, env, undefined, held.call))(op, args);
    }
    return withParseConfig(config, () => fn(run));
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
    fileWaiting(run, { send: handed.send, landed: null });
    const { b, rows } = listRows(run, { fetch });
    return { rows, ...listItems(run, b, { digest }) };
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
    if (run.PLANNING) run.storeFetched = true;
    orNull(() => fileWaiting(run, { send: handed.send, landed: null }));
    return {
      rows: orNull(() => listRows(run).rows),
      items: orNull(() => listedItems(run, { prd: topic })),
    };
  });
}
