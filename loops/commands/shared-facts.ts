// Whether a checkout's project shares the main backlog chat (config's shared-backlog.ts), its facts read here for
// the commands. The dispatcher reads the same ones once a tick (dispatch's step-shared.ts).
import { asksDirOf, onHub } from "../attention/door.ts";
import { configIn, loadConfig } from "../config/config.ts";
import { sharedBacklog, wantsShared } from "../config/shared-backlog.ts";
import type { SharedBacklog } from "../config/shared-backlog.ts";
import { reposWithTool } from "../config/tool-repo.ts";
import { mailMoved } from "../messaging/door.ts";
import { hubConfigured } from "../store/hub-outage.ts";

type Env = Record<string, string | undefined>;
type Config = ReturnType<typeof loadConfig>["config"];

/** Whether the project whose main checkout is MAIN is shared, by that checkout's config as it is now. Throws when it can't be told. */
export function sharedOf(main: string, env: Env = process.env): SharedBacklog {
  const path = configIn(main);
  return path ? sharedBy(path, main, env) : { on: false };
}

/** sharedOf by the config PATH; one that isn't there throws. */
const sharedBy = (path: string, main: string, env: Env): SharedBacklog =>
  sharedIn(loadConfig({ path, env }).config, main, env);

/** Whether the project whose main checkout is MAIN is shared, by its CONFIG as read before. */
export function sharedIn(config: Config, main: string, env: Env = process.env): SharedBacklog {
  // The key off, as in most projects: nothing else is read.
  if (!wantsShared(config)) return { on: false };
  return sharedBacklog({
    config,
    hub: hubConfigured(env as NodeJS.ProcessEnv),
    onHub: onHub(asksDirOf(main, env)) && mailMoved(main),
    repos: reposWithTool(env),
  });
}

/**
 * sharedOf's yes or no for a checkout that has a config. One gone for a moment, as while the checkout is updated, is
 * an answer nobody has, never a no: it throws.
 */
export function sharesNow(main: string, env: Env = process.env): boolean {
  // Looked for once: gone after this, its load throws.
  const path = configIn(main);
  if (!path) throw new Error(`no project config in ${main}`);
  return sharedBy(path, main, env).on;
}
