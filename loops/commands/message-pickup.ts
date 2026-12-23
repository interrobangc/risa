// The message pickup's command: the watcher, one pickup pass, or the removal of an ended session's
// empty mailbox folder. What each does is messaging's (loops/messaging/PAGE.md); the facts it needs
// of the sessions, the home and the dispatcher come from pickup-facts.ts. Messaging starts the
// watcher by this file's path, and knows a running one by its name (any release's, any folder's).
//
//   node message-pickup.ts watch --main <main> [--away | --auto]
//   node message-pickup.ts pass --main <main>
//   node message-pickup.ts drop-mailbox --main <main> <name>
import "../config/config-or-exit.ts";
import { dropEmptyMailbox, pickupPass, watch } from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { pickupFacts } from "./pickup-facts.ts";

if (isMain(import.meta.url)) {
  const [verb, ...rest] = process.argv.slice(2);
  // A session's end (end-session.sh): its mailbox folder goes when empty.
  //   node message-pickup.ts drop-mailbox --main <main> <name>
  if (verb === "drop-mailbox") {
    const [flag, at, name, ...more] = rest;
    if (flag !== "--main" || !at || !name || more.length) {
      console.error("usage: message-pickup.mjs drop-mailbox --main <main> <name>");
      process.exit(2);
    }
    dropEmptyMailbox(at, name);
    process.exit(0);
  }
  // One pickup for a reader that can't wait for it (the session hook starts it detached).
  if (verb === "pass") {
    const [flag, at, ...more] = rest;
    if (flag !== "--main" || !at || more.length) {
      console.error("usage: message-pickup.mjs pass --main <main>");
      process.exit(2);
    }
    await pickupPass({ main: at, facts: pickupFacts });
    process.exit(0);
  }
  const away = rest.includes("--away");
  const auto = rest.includes("--auto");
  const args = rest.filter((a: string) => a !== "--away" && a !== "--auto");
  const at = args.indexOf("--main");
  const main = at >= 0 ? args[at + 1] : undefined;
  if (verb !== "watch" || !main || args.length !== 2 || (away && auto)) {
    console.error("usage: message-pickup.mjs watch --main <main> [--away | --auto]");
    process.exit(2);
  }
  await watch({ main, facts: pickupFacts, away, auto });
  process.exit(0);
}
