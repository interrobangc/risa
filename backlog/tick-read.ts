// The dispatcher tick's backlog read (RISA-4473): what `backlog prd list --json --items
// [--fetch] [--digest]` prints, read in the caller's process, with no node child. The steps
// are the command's own: the filing queue filed first on the hub, then the rows and the items.
// Its git calls (the store's one fetch among them) stay children, each with its own limit. Its
// hub calls run on this process's hub thread (hub-worker.ts, RISA-4562), each with the hub's
// limit, on one connection closed as the read ends.
import * as home from "./backlog-home.ts";
import * as frozen from "./backlog-frozen.ts";
import * as inboxCommands from "./inbox-commands.ts";
import * as storeRead from "../loops/store/private-store-read.ts";
import * as storeWrite from "../loops/store/private-store-write.ts";
import * as planHome from "./plan-home.ts";
import * as queueing from "./backlog-queue.ts";
import { configPath, inboxStore, loadConfig, planningStore } from "../loops/config/config.ts";
import { newRun } from "./backlog-context.ts";
import { fileWaiting } from "./backlog-filing-queue.ts";
import { hubErrorLine } from "./backlog-store-io.ts";
import { withParseConfig } from "./parse-config.ts";
import { heldHub } from "../loops/store/hub-worker.ts";
import { listItems, listRows } from "./backlog-topics.ts";

/** How the caller sends a line to a role. */
type Send = (m: { main: string; project: string; text: string; session: string }) => string;

/**
 * MAIN's registry rows, open items and blocked count; with DIGEST the digest's fields and the
 * closed ids too; with FETCH the store fetched first. A moved project whose hub is down, too
 * old or not configured throws HubDown, its message the command's line, `backlog` set. A
 * read's warnings are dropped, as the tick dropped a successful child's stderr. SEND carries the
 * word of a refused entry or a drifted frozen file.
 */
export function tickRead(
  main: string,
  {
    digest = false,
    fetch = false,
    env = process.env,
    send,
  }: { digest?: boolean; fetch?: boolean; env?: NodeJS.ProcessEnv; send: Send },
) {
  // MAIN's config, as the command run there finds it, not that of the folder the tick started in.
  const { config, path: configFile } = loadConfig({ path: configPath(env, main), env });
  const planning = planningStore(config) !== null;
  const held = heldHub();
  try {
    const run = newRun(config, env, {
      configFile,
      here: main,
      warn: () => {},
      loaded: {
        store: inboxStore(config) ? { ...inboxCommands, ...storeRead, ...storeWrite } : null,
        home: planning ? home : null,
        planHome: planning ? planHome : null,
        queueing: planning ? queueing : null,
        frozen: planning ? { ...frozen, send } : null,
      },
    });
    if (planning) {
      // The URL is looked up at the first call: a project not on the hub needs none.
      let call: typeof run.hub;
      run.hub = (op, args) => (call ??= home.hubOf(config, env, undefined, held.call))(op, args);
    }
    // The parsers on this config too, not the one the dispatcher started with (RISA-4578).
    return withParseConfig(config, () => {
      fileWaiting(run, { send, landed: null });
      const { b, rows } = listRows(run, { fetch });
      return { rows, ...listItems(run, b, { digest }) };
    });
  } catch (e) {
    const line = hubErrorLine(e, config);
    if (line) throw Object.assign(new Error(line, { cause: e }), { name: "HubDown", backlog: true });
    throw e;
  } finally {
    held.drop();
  }
}
