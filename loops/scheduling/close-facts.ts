// What a close is judged on beside the pick's facts (cut from commands/close-verdict.ts, RISA-5020).
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/** How long the backlog command may take: it reads the hub. */
const LIST_MS = 120_000;

/** The ids of those of ITEMS that TOPIC's prd/ branch has claimed: in progress, and owned by it. */
export function claimedOf(items: { id: string; status: string; owner?: string }[], topic: string): string[] {
  const owner = branchKinds().branch("prd", topic);
  return items.filter((i) => i.status === "in-progress" && i.owner === owner).map((i) => i.id);
}

/** The ids of TOPIC's items in-progress under its prd/ branch (`backlog list`); throws when unreadable. */
export function claimedItems(main: string, topic: string) {
  const out = execFileSync(
    "node",
    [
      ...TS_HOOK_ARGS,
      join(import.meta.dirname, "..", "commands", "backlog-front.ts"),
      "list",
      "--all",
      "--prd",
      topic,
      "--json",
    ],
    {
      cwd: main,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: LIST_MS,
      killSignal: "SIGKILL",
    },
  );
  return claimedOf(JSON.parse(out), topic);
}
