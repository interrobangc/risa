// Mail posted to a running session (offload-last-hop-4): what a session that takes it unattended needs, which
// its launch hands to the program (providers' `posts`), and what the hooks that note its socket read.
// Few imports: every hook loads this file (inbox-socket.ts).
import { fileURLToPath } from "node:url";
import type { Posts } from "../providers/door.ts";

/** The env mark of a session Risa started taking posts: only its hook records its inbox socket (inbox-socket.ts recordInbox). */
export const INBOX_MARK = "RISA_INBOX_ACCEPT";

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The settings file that names the context watch's hooks, whose command the recorder runs by too. */
export const CONTEXT_SETTINGS = file("../context-settings.json");

/** The recorder, for a session with no hooks of its own: it notes the socket and does nothing else. */
export const RECORDER = file("./inbox-record.ts");

/** What a session needs to take posts. */
export const takesPosts = (): Posts => ({
  vars: { [INBOX_MARK]: "1" },
  hook: { file: CONTEXT_SETTINGS, env: { RISA_CONTEXT_HOOK: RECORDER } },
});
