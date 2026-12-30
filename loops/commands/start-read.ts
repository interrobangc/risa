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
import { sliceRead } from "../../backlog/door.ts";
import { sendNotices } from "./backlog-notices.ts";
import { configPath, loadConfig, planningStore } from "../config/config.ts";
import { areasIn } from "../context-map.ts";
import { planHome, planText, pullPlan, storeTopics } from "../planning/door.ts";
import { orderItems } from "./order-facts.ts";
import { isMain } from "../shared/is-main.mjs";

/** What a start reads; null: couldn't be read (for `plan`, also not a store topic). */
export type StartRead = Omit<ReturnType<typeof sliceRead>, "notices"> & { plan: string | null };

/** TOPIC's plan in the store, fetched first; null: a repo topic, or one that couldn't be read. */
function storePlan(
  config: Record<string, any>,
  main: string,
  topic: string,
  env: NodeJS.ProcessEnv,
): string | null {
  if (planningStore(config) === null) return null;
  try {
    return planHome(config, topic, { env }) === "store"
      ? planText(config, main, topic, "plan", { env, fetch: false })
      : null;
  } catch {
    // fallback: best effort, as the command it replaces was for its caller
    return null;
  }
}

/** TOPIC's start reads in the main checkout MAIN, from one fetch of the store. */
export function startRead(main: string, topic: string, env: NodeJS.ProcessEnv = process.env): StartRead {
  const loaded = loadConfig({ path: configPath(env, main), env });
  // The one fetch: the plan's home asks first, and every later read takes that copy.
  const plan = storePlan(loaded.config, main, topic, env);
  const { notices, ...read } = sliceRead(loaded, main, topic, {
    env,
    planned: storeTopics,
    areas: areasIn,
    orderItems,
  });
  sendNotices(notices, () => {});
  return { plan, ...read };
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
      const r = pullPlan(config, topic, dir, { fetch: false });
      for (const line of r.lines) console.log(line);
      process.exitCode = r.code;
    } catch (e) {
      console.error(`backlog: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    }
  }
}
