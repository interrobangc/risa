#!/usr/bin/env node
// The inbox recorder (offload-last-hop-4): the hook a Claude session whose kind's settings carry
// no hooks of their own (hotfix, recovery, coordinator, tender) runs as its RISA_CONTEXT_HOOK
// (headless.ts withInboxHook), on UserPromptSubmit, PostToolUse and Stop. It records the session's
// inbox socket in its record (context.ts recordInbox) and does nothing else: no size reminder,
// guard or heartbeat. It never fails the call: it prints nothing and exits 0, an error said in
// one stderr line.
//
//   node inbox-record.ts hook    the hook (stdin: the hook input, unread)
import { isMain } from "../shared/is-main.mjs";
import { recordInbox } from "./context.ts";

if (isMain(import.meta.url)) {
  try {
    if (process.argv[2] !== "hook") throw new Error("usage: inbox-record.ts hook");
    recordInbox(process.env);
  } catch (e) {
    console.error(
      `inbox-record: the inbox socket wasn't recorded: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  process.exit(0);
}
