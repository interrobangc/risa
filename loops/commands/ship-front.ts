#!/usr/bin/env node
// `risa ship`: the arguments of a ship (landing/ship.ts runShip), and what landing may not know, handed in.
//
//   node ship-front.ts <version> [--dry-run] [--from <phase>] [--at <sha>] [--ci-wait <min>] [--no-link]
// [--by user|coordinator] [--for <id>]   (prd ship;
// prd.sh sets RISA_ASKS_DIR and RISA_SHIPS_DIR). --no-link sets RISA_NO_LINK=1 for every
// hook: a project's hook that relinks the machine's `risa` (Risa's own notify) skips it. Generic pre-checks before any hook: the version
// has the config's version shape, the config sets hooks.ship, no other ship of the
// project runs, the version's record isn't finished. Each phase prints a line as it
// starts, then the hook's output; a missing optional hook prints `skipped`. Exit 0
// shipped, 1 a phase failed, 2 refused (usage, a pre-check, finished, running). One
// report (topic ship) in the asks when the ship finishes or a phase fails; --dry-run
// runs only the check phase, writes no record and files no report.
import { fileURLToPath } from "node:url";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { URGENT_TOPIC } from "../scheduling/door.ts";
import { runShip } from "../landing/door.ts";
import { sharedChatLive } from "./main-chat-live.ts";
import { isMain } from "../shared/is-main.mjs";

const warn = (s: string) => process.stderr.write(`${s}\n`);

const USAGE =
  "usage: ship <version> [--dry-run] [--from <phase>] [--at <sha>] [--ci-wait <min>] [--no-link] [--by user|coordinator] [--for <id>]";

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let version: string | undefined;
  let from: string | undefined;
  let at: string | undefined;
  let by = "user";
  let forId: string | undefined;
  let dryRun = false;
  let ciWait: number | undefined;
  let bad = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--no-link") process.env.RISA_NO_LINK = "1";
    else if (a === "--from") {
      from = args[++i];
      if (!from) bad = "--from needs a phase";
    } else if (a === "--at") {
      at = args[++i];
      if (!at || at.startsWith("-")) bad = "--at needs a sha";
    } else if (a === "--by") {
      const w = args[++i];
      if (!w || w.startsWith("-")) bad = "--by needs a starter (user or coordinator)";
      else by = w;
    } else if (a === "--for") {
      forId = args[++i];
      if (!forId || forId.startsWith("-")) bad = "--for needs an item id";
    } else if (a === "--ci-wait") {
      const n = args[++i];
      if (!n || !/^\d+$/.test(n)) bad = "--ci-wait needs minutes (0 turns the wait off)";
      else ciWait = Number(n);
    } else if (a.startsWith("-")) bad = `unknown flag ${a}`;
    else if (version === undefined) version = a;
    else bad = `one version only, not ${a} too`;
  }
  if (!bad && version === undefined) bad = "which version?";
  if (bad) {
    warn(`ship: ${bad}\n${USAGE}`);
    process.exit(2);
  }
  process.exit(
    await runShip(version as string, {
      dryRun,
      from,
      at,
      ...(ciWait === undefined ? {} : { ciWait }),
      by,
      ...(forId ? { for: forId } : {}),
      handed: {
        asker: DISPATCH_SESSION,
        urgentTopic: URGENT_TOPIC,
        cli: fileURLToPath(new URL("./cli.ts", import.meta.url)),
        sharedChat: sharedChatLive,
        // On a call: only a release with a waiting project sends, and it stops on a broken config as it loads.
        send: async (m) => (await import("./message-send.ts")).send(m),
      },
    }),
  );
}
