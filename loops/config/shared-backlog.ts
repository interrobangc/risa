// Whether a project shares the main backlog chat (agent-roles-2, RISA-1426): its config's `backlog.shared` is on
// and all it needs is there. A shared project keeps no backlog session of its own: Risa's own project's brings the
// user its questions, and mail for its backlog goes to its coordinator. On without what it needs it counts as
// off, and WHY says what is missing: half on would lose questions or mail.
import { inboxStore, storeNameOf } from "./config.ts";
import { toolRepo } from "./tool-repo.ts";
import type { ConfiguredRepo } from "./tool-repo.ts";

/** MAIN: the store name of the project whose backlog chat is the main one. WHY: the key is on and doesn't count. */
export type SharedBacklog = { on: true; main: string } | { on: false; why?: string };

/** Whether CONFIG's project asks to share it: what the rest is read for. */
export const wantsShared = (config: Record<string, any>): boolean => config.backlog?.shared === true;

/**
 * Whether CONFIG's project is shared. HUB: a hub is configured; REPOS: the machine config's; ONHUB: the project's
 * asks and its mailboxes are both on the hub. Pure.
 */
export function sharedBacklog({
  config,
  hub,
  repos,
  onHub,
}: {
  config: Record<string, any>;
  hub: boolean;
  repos: ConfiguredRepo[];
  onHub: boolean;
}): SharedBacklog {
  if (!wantsShared(config)) return { on: false };
  const off = (needs: string): SharedBacklog => ({
    on: false,
    why: `backlog.shared is set but counts as off: ${needs}`,
  });
  if (!hub) return off("no hub is configured on this machine");
  if (!inboxStore(config)) return off("the project has no inbox store (inbox.repo)");
  if (!onHub) return off("its questions and its mail aren't both on the hub yet");
  const main = toolRepo(repos);
  if (!main) return off("no repo in this machine's config sets tool.self, so no main backlog chat is known");
  // The main chat finds the projects that share it through its own project's store.
  if (inboxStore(main.config)?.repo !== inboxStore(config)?.repo)
    return off(
      `${storeNameOf(main.config)} has no inbox store, or another one (inbox.repo), so its chat can't find this project`,
    );
  return { on: true, main: storeNameOf(main.config) };
}
