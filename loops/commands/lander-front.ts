// The lander's front (RISA-5139, RISA-5134): `risa lander`'s program, and what the dispatcher's lander
// tick starts. What the lander acts by and only the commands can gather is handed to it here, so the
// lander imports nothing of commands and never reads the dispatcher's lock or state:
//
//   watch(topic, deps)        the watch's action per slice number, from build's reading over the
//                             watch's sources (watch-sources.ts); a failed reading is one line and {}
//   dispatcher(deps)          { running, why }: a live, ticking dispatcher on this machine
//   dispatcherRunning(env, now)   the same, on values
//   orders(deps)              the user's standing orders for a slice's review: this project's, and in Risa's
//                             own the other projects' about how Risa works (order-facts.ts)
//
// All are required: the lander's `main` throws without the first two, a slice's review without the last.
//
//   node lander-front.ts step <topic> | do <topic> <kind> | tick [--drain <state>] [--dry-run] | <seam command> …
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { reading } from "../build/door.ts";
import { configPath, loadConfig } from "../config/config.ts";
import { ordersText } from "../review/door.ts";
import { prefsText } from "../roles/door.ts";
import { otherOrders } from "./order-facts.ts";
import { isStuck, lockHolder, staleLimitS, stopText, tickAgeS } from "../dispatch/door.ts";
import { landerMain as main, type LanderDeps as Deps } from "../build/door.ts";
import { mainOrHere } from "../shared/checkout.ts";
import { isMain } from "../shared/is-main.mjs";

/** The watch's action per slice number, from its reading (none: {}). */
export async function watch(topic: string, deps: Pick<Deps, "env" | "now" | "log">) {
  try {
    const { watchSources: sources } = await import("./watch-sources.ts");
    const r = await reading({ topic, env: deps.env, now: deps.now(), sources });
    const by: Record<number, any> = {};
    for (const w of r.workers ?? [])
      if (w.action && w.action !== "none") by[Number(w.n)] = { action: w.action, since: w.since ?? null };
    return by;
  } catch (e) {
    deps.log(`lander: ${topic}'s watch reading failed: ${(e as Error).message}`);
    return {};
  }
}

const readJson = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // fallback: no file reads as none
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`lander: ${file} unreadable: ${(e as Error).message}`);
    return null;
  }
};

/**
 * Whether a dispatcher runs on this machine: a live pid in .loops/.dispatch.lock, .dispatch.json
 * not stopped, its ticks not stuck. A paused one still steps waves (RISA-2305). The folder is
 * RISA_SESSIONS_DIR's parent, else the main checkout's .loops.
 */
export function dispatcherRunning(
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
  { loopsDir }: { loopsDir?: string } = {},
): { running: boolean; why: string } {
  const loops =
    loopsDir ??
    (env.RISA_SESSIONS_DIR ? dirname(env.RISA_SESSIONS_DIR) : join(mainOrHere(process.cwd()), ".loops"));
  const lockFile = join(loops, ".dispatch.lock");
  if (!existsSync(lockFile)) return { running: false, why: "no dispatcher is running here (no lock)" };
  // The dispatcher writes its bare pid (dispatch/state.ts), not the tender's JSON (m1021).
  const pid = lockHolder(lockFile);
  if (!pid) return { running: false, why: "the dispatcher's lock names a dead pid" };
  const holder = { pid };
  const state = readJson(join(loops, ".dispatch.json")) ?? {};
  if (state.stopped && (state.stopped.pid == null || state.stopped.pid === holder.pid))
    return {
      running: false,
      why: `the dispatcher is stopped${state.stopped.why ? ` (${stopText(state.stopped)})` : ""}`,
    };
  if (isStuck(true, tickAgeS(state, now), staleLimitS(env)))
    return { running: false, why: `the dispatcher (pid ${holder.pid}) is alive but not ticking` };
  return { running: true, why: `the dispatcher runs (pid ${holder.pid})` };
}

/** Whether a dispatcher runs here, for the lander's DEPS. */
export const dispatcher = (deps: Pick<Deps, "env" | "now">) => dispatcherRunning(deps.env, deps.now());

/**
 * The user's standing orders, in the words the skeptics' briefs have. The project's own that can't be read
 * are named among the unread, so a review still goes out.
 */
export function orders(deps: Pick<Deps, "env" | "mainDir" | "config">): string {
  const config =
    deps.config ?? loadConfig({ path: configPath(deps.env, deps.mainDir), env: deps.env }).config;
  let own: string | null = null;
  const unread: { project: string; why: string }[] = [];
  try {
    own = prefsText(config, deps.mainDir, { env: deps.env });
  } catch (e) {
    unread.push({ project: config.name, why: (e as Error).message });
  }
  const others = otherOrders(config, own ?? "", deps.env);
  return ordersText(own, { ...others, unread: [...unread, ...others.unread] });
}

/** The lander's command line, with the three facts handed in: returns the exit. */
export const run = (argv: string[], over: Partial<Deps> = {}) =>
  main(argv, { watch, dispatcher, orders, ...over });

if (isMain(import.meta.url))
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`lander: ${e instanceof Error ? e.message : e}\n`);
      process.exit(1);
    },
  );
