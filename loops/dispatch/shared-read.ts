// Whether a project shares the main backlog chat (config's shared-backlog.ts), read from files alone: the dispatcher's
// tick (step-shared.ts) and the watchdog's incident (incident-facts.ts) ask it. Beside step-shared.ts, as the
// watchdog loads nothing that ends the process on a broken config.
import { onHub } from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import { sharedBacklog, wantsShared } from "../config/shared-backlog.ts";
import type { SharedBacklog } from "../config/shared-backlog.ts";
import { reposWithTool } from "../config/tool-repo.ts";
import { mailMoved } from "../messaging/door.ts";
import { hubConfigured } from "../store/hub-outage.ts";

/** Whether the project is shared now, by the facts this dispatcher reads itself. PATH: another project's config, else the environment's. */
export function readShared({
  p,
  env,
  path,
}: {
  p: { asks: string; main: string };
  env: NodeJS.ProcessEnv;
  path?: string;
}): SharedBacklog {
  const { config } = loadConfig({ env, ...(path ? { path, peer: true } : {}) });
  // The key off, as in most projects: nothing else is read.
  if (!wantsShared(config)) return { on: false };
  return sharedBacklog({
    config,
    hub: hubConfigured(env),
    onHub: onHub(p.asks) && mailMoved(p.main),
    repos: reposWithTool(env),
  });
}
