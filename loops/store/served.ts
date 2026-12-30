// Whether a project's records are on the hub: the one test of a hub-backed project, read by the
// landing line (landing/land-line.ts), the landing journal (landing/journal-store.ts), the session
// requests and the skeptic's records (review/record-store.ts).
import { loadConfig } from "../config/config.ts";
import { targetOf } from "../fleet/door.ts";

/**
 * Whether CONFIG's project keeps its records on the hub: it has a private store. A machine with no hub set is
 * one that can't reach it, never a project working alone. Throws on a config that can't be read.
 */
export const servedFromHub = ({
  config,
  env = process.env,
}: { config?: Record<string, any>; env?: NodeJS.ProcessEnv } = {}): boolean =>
  targetOf(config ?? loadConfig({ env }).config, env) !== null;
