#!/usr/bin/env node
// A slice start's backlog reads in one process and one store fetch (RISA-4554): commands/new.sh
// ran `prd list --json`, `plans show` and `plans pull`, and the slice prompt `list --prd`, each a
// backlog command of its own that loaded the config, fetched the store and started a hub child.
//
//   node start-read.ts read <topic> --out <dir>   (run in the main checkout)
//       fetches the store once, then writes into DIR, each only when it could be read:
//         rows.json    `prd list --json`'s rows (the replan check)
//         plan.md      the store's plan, for a store topic only (a repo topic's plan is git's)
//         items.json   `list --prd <topic> --json --notes`'s rows (the slice prompt)
//       A read that fails leaves its file out and the others stand: its caller does what it did
//       when that command failed. Files an earlier read left in DIR go first.
//   node start-read.ts pull <topic> --dir <dir>
//       `plans pull` into the new worktree from the copy `read` fetched: no fetch of its own.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configPath, inboxStore, loadConfig, planningStore } from "../loops/config/config.ts";
import { send } from "../loops/asks/message.ts";
import { isMain } from "../loops/shared/is-main.mjs";
import { heldHub } from "../loops/store/hub-worker.ts";
import { newRun } from "./backlog-context.ts";
import { fileWaiting } from "./backlog-filing-queue.ts";
import * as home from "./backlog-home.ts";
import * as queueing from "./backlog-queue.ts";
import { listedItems } from "./backlog-read.ts";
import { listRows } from "./backlog-topics.ts";
import * as inboxCommands from "./inbox-commands.ts";
import * as storeRead from "../loops/store/private-store-read.ts";
import * as storeWrite from "../loops/store/private-store-write.ts";
import { pull } from "./plan-copy.ts";
import * as planHome from "./plan-home.ts";

/** What a start reads; null: couldn't be read (for `plan`, also not a store topic). */
export interface StartRead {
  rows: ReturnType<typeof listRows>["rows"] | null;
  plan: string | null;
  items: ReturnType<typeof listedItems> | null;
}

/** FN's answer, or null when it fails: the caller goes on as when that backlog command failed. */
function orNull<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    // fallback: each read is best effort, as the command it replaces was for its caller
    return null;
  }
}

/** TOPIC's start reads in the main checkout MAIN, from one fetch of the store. */
export function startRead(main: string, topic: string, env: NodeJS.ProcessEnv = process.env): StartRead {
  const { config, path: configFile } = loadConfig({ path: configPath(env, main), env });
  const planning = planningStore(config) !== null;
  const held = heldHub();
  try {
    // The one fetch: the plan's home asks first, and every later read takes that copy.
    const plan = planning
      ? orNull(() =>
          planHome.planHome(config, topic, { env }) === "store"
            ? planHome.planText(config, main, topic, "plan", { env, fetch: false })
            : null,
        )
      : null;
    const run = newRun(config, env, {
      configFile,
      here: main,
      warn: () => {},
      loaded: {
        store: inboxStore(config) ? { ...inboxCommands, ...storeRead, ...storeWrite } : null,
        home: planning ? home : null,
        planHome: planning ? planHome : null,
        queueing: planning ? queueing : null,
        frozen: null,
      },
    });
    if (planning) {
      run.storeFetched = true;
      let call: typeof run.hub;
      run.hub = (op, args) => (call ??= home.hubOf(config, env, undefined, held.call))(op, args);
    }
    orNull(() => fileWaiting(run, { send, landed: null }));
    return {
      plan,
      rows: orNull(() => listRows(run).rows),
      items: orNull(() => listedItems(run, { prd: topic })),
    };
  } finally {
    held.drop();
  }
}

if (isMain(import.meta.url)) {
  const [cmd, topic, flag, dir, ...rest] = process.argv.slice(2);
  const wants = cmd === "read" ? "--out" : cmd === "pull" ? "--dir" : null;
  if (!topic || !wants || flag !== wants || !dir || rest.length) {
    console.error("usage: start-read.ts read <topic> --out <dir> | pull <topic> --dir <dir>");
    process.exit(2);
  }
  if (cmd === "read") {
    for (const f of ["rows.json", "plan.md", "items.json"]) rmSync(join(dir, f), { force: true });
    const r = startRead(process.cwd(), topic);
    if (r.rows) writeFileSync(join(dir, "rows.json"), JSON.stringify(r.rows));
    if (r.plan !== null) writeFileSync(join(dir, "plan.md"), r.plan);
    if (r.items) writeFileSync(join(dir, "items.json"), JSON.stringify(r.items));
  } else {
    try {
      const { config } = loadConfig({ path: configPath() });
      const r = pull(config, topic, dir, { fetch: false });
      for (const line of r.lines) console.log(line);
      process.exitCode = r.code;
    } catch (e) {
      console.error(`backlog: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    }
  }
}
