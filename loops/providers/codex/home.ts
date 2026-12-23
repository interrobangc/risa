// Codex's home folder: its account, its logs and its settings are there.
import { homedir } from "node:os";
import { join } from "node:path";

/** Its id, and its command. */
export const CODEX = "codex";

/** Codex's home folder: CODEX_HOME, else ~/.codex. */
export const codexHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
