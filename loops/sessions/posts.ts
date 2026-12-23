// Mail posted to a running session (offload-last-hop-4): what a session that takes it unattended needs, which
// its launch hands to the program (providers' `posts`), and what the hooks that note its socket read.
// Few imports: every hook loads this file (context.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Posts } from "../providers/door.ts";

/** The env mark of a session Risa started taking posts: only its hook records its inbox socket (context.ts recordInbox). */
export const INBOX_MARK = "RISA_INBOX_ACCEPT";

/** The hook events that record the inbox socket: a turn's start, each finished call, its end. */
export const INBOX_EVENTS: readonly string[] = ["UserPromptSubmit", "PostToolUse", "Stop"];

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The settings file that names the context watch's hooks, whose command the recorder runs by too. */
export const CONTEXT_SETTINGS = file("../context-settings.json");

/** The recorder, for a session with no hooks of its own: it notes the socket and does nothing else. */
export const RECORDER = file("./inbox-record.ts");

/** What a session needs to take posts. Reads context-settings.json, for its hooks' command (context-link.sh). */
export const takesPosts = (): Posts => ({
  vars: { [INBOX_MARK]: "1" },
  hook: {
    events: INBOX_EVENTS,
    command: JSON.parse(readFileSync(CONTEXT_SETTINGS, "utf8")).hooks.UserPromptSubmit[0].hooks[0].command,
    env: { RISA_CONTEXT_HOOK: RECORDER },
  },
});
