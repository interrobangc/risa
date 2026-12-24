// What a close is judged on beside the pick's facts (cut from commands/close-verdict.ts, RISA-5020).
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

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
    { cwd: main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const owner = branchKinds().branch("prd", topic);
  return JSON.parse(out)
    .filter((i: { status: string; owner?: string }) => i.status === "in-progress" && i.owner === owner)
    .map((i: { id: string }) => i.id);
}
