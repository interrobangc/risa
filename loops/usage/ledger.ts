// The ledger on the hub (hub-cost.ts holds its operations): whether this machine has a hub for it,
// whether that serves it, and the words when it can't.
import { HUB_VAR } from "../config/machine.ts";
import { hubEnv } from "../store/live-backend.ts";
import { costTopics } from "./hub-cost.ts";
import type { HubFn } from "./hub-cost.ts";

/**
 * Whether ENV configures a hub: RISA_HUB_URL, else the machine config's hub.url
 * (hubEnv). With neither (the git-only mode) the ledger isn't recorded.
 */
export const hubConfigured = (env: NodeJS.ProcessEnv = process.env) => !!hubEnv(env)[HUB_VAR];

/**
 * Checks the hub serves PROJECT's cost rows (one cost.topics call): throws HubDown or
 * HubOld when it can't.
 */
export function checkHub(
  project: string,
  { env = process.env, hub }: { env?: NodeJS.ProcessEnv; hub?: HubFn } = {},
) {
  costTopics(project, { env: hubEnv(env), hub });
}

/**
 * The line a command fails with when the hub can't serve the cost rows (E, a HubDown or
 * HubOld): DONE says what didn't happen ("nothing was imported").
 */
export const hubDownLine = (e: unknown, done = "nothing was done") =>
  `cost: the hub is ${(e as any)?.name === "HubOld" ? "too old" : "down"}, and ${done}: the cost rows are kept on it (${e instanceof Error ? e.message : String(e)})`;

/** Whether E is the hub not serving the cost rows: down, or too old. */
export const hubFault = (e: unknown) => ["HubDown", "HubOld"].includes((e as any)?.name);
