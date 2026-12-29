#!/usr/bin/env node
// `risa session` (routes.ts): sessions' own command (session-command.ts), handed the reader of a topic's
// plan, which says whether a task's plan edit is already there, and the send that tells the coordinator. Exits 2 on a bad call, 1 on a failure.
import { toolCmd } from "../config/config.ts";
import { isRequestError, sessionCommand } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";

/**
 * Reads a topic's plan through the project's config (planText: the store's current copy for a store
 * topic). A failure (no config that loads, an unreachable store, a git error) throws from the reader,
 * so the filing names it and goes on.
 */
async function plans(): Promise<(topic: string) => string | null> {
  try {
    const { loadConfig } = await import("../config/config.ts");
    const { planText } = await import("../planning/door.ts");
    const { config } = loadConfig();
    const main = process.env.RISA_MAIN || process.cwd();
    return (topic) => planText(config, main, topic, "plan");
  } catch (e) {
    // fallback: no config that loads, so every read throws its error for the filing to name
    return () => {
      throw e;
    };
  }
}

/** The messages' send, loaded only when the coordinator is told of a request: it stops on a broken config. */
const send = async () => (await import("./message-send.ts")).send;

if (isMain(import.meta.url)) {
  sessionCommand(process.argv.slice(2), { plans, send }).catch((e) => {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(isRequestError(e) ? 2 : 1);
  });
}
