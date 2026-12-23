// The text of the backlog items a reviewer is told of, who can't read the hub: each as `backlog show`
// prints it now, by a process of its own, so what asks for none loads no backlog.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { ItemText } from "../review/door.ts";
import { backlogIds, loadConfig } from "../config/config.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const BACKLOG = join(import.meta.dirname, "backlog-front.ts");

/** Each of IDS once, with its text, or why it can't be read. */
export const itemTexts = (ids: string[]): ItemText[] =>
  [...new Set(ids)].map((id) => {
    const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, "show", id], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status === 0 && r.stdout.trim()) return { id, text: r.stdout };
    return { id, why: (r.stderr || r.error?.message || `exit ${r.status}`).trim().split("\n")[0]! };
  });

/** Every backlog item TEXT names anywhere, its text beside it. */
export function itemsNamed(text: string): ItemText[] {
  const { lookupPattern, normalize } = backlogIds(loadConfig().config);
  return itemTexts((text.match(new RegExp(`\\b${lookupPattern}\\b`, "g")) ?? []).map(normalize));
}
