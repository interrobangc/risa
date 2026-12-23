#!/usr/bin/env node
// The inbox recorder (offload-last-hop-4): the hook a Claude session whose kind's settings carry
// no hooks of their own (hotfix, recovery, coordinator, tender) runs as its RISA_CONTEXT_HOOK
// (launch-facts.ts launchOf), on UserPromptSubmit, PostToolUse and Stop. It records the session's
// inbox socket in its record, and its pid after a restart (inbox-socket.ts recordInbox), and on UserPromptSubmit and PostToolUse
// starts the message watcher when none runs (messaging's hookStartWatch), and does nothing else: no size
// reminder, guard or heartbeat. It never fails the call: it prints nothing and exits 0, an error
// said in one stderr line.
//
//   node inbox-record.ts hook    the hook (stdin: the hook input)
import { readFileSync } from "node:fs";
import { hookStartWatch } from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { recordInbox } from "./inbox-socket.ts";

/** The hook for RAW, its input: records the socket, then starts a watcher when its event does. */
export function runInboxHook(raw: string, env: NodeJS.ProcessEnv = process.env, now: number = Date.now()) {
  let input: any = null;
  try {
    input = JSON.parse(raw);
  } catch (e) {
    console.error(
      `inbox-record: the hook input isn't JSON, so no message watcher was started: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  try {
    recordInbox(env, input);
  } finally {
    if (input && env.RISA_SESSIONS_DIR) hookStartWatch(input, env.RISA_SESSIONS_DIR, env, now);
  }
}

if (isMain(import.meta.url)) {
  try {
    if (process.argv[2] !== "hook") throw new Error("usage: inbox-record.ts hook");
    runInboxHook(readFileSync(0, "utf8"));
  } catch (e) {
    console.error(
      `inbox-record: the inbox socket wasn't recorded: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  process.exit(0);
}
