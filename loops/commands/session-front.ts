#!/usr/bin/env node
// `risa session` (routes.ts): sessions' own command (session-command.ts), handed the reader of a topic's
// plan, which says whether a task's plan edit is already there, the send that tells the coordinator, and the report filed where there is no hub. Exits 2 on a bad call, 1 on a failure.
import { toolCmd } from "../config/config.ts";
import { isRequestError, sessionCommand } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { prdRows } from "./card-facts.ts";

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

/** A report filed as `risa ask --report` does, in SESSION's name, once under the key ONCE. */
async function report(session: string, text: string, once: string): Promise<void> {
  const { asksDirOf, createAsk } = await import("../attention/door.ts");
  const main = process.env.RISA_MAIN || process.cwd();
  const dir = process.env.RISA_ASKS_DIR || asksDirOf(main, process.env);
  createAsk(dir, { kind: "report", topic: "backlog", session, text, once });
}

/** The project whose backlog chat MAIN's shares; null: it has its own. Throws when it can't be told. */
async function chat(main: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const shared = (await import("./shared-facts.ts")).sharedOf(main, env);
  return shared.on ? shared.main : null;
}

/** The names of the project's topics, in its registry. */
const topics = () => prdRows(process.env.RISA_MAIN || process.cwd()).map((row) => row.topic);

if (isMain(import.meta.url)) {
  sessionCommand(process.argv.slice(2), { plans, send, report, topics, chat }).catch((e) => {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(isRequestError(e) ? 2 : 1);
  });
}
