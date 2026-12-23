#!/usr/bin/env node
// What end-session.sh reads before it ends a session: sessions' own answer (sessions/session-end.ts, whose
// head says what it takes and prints), handed the waiting ids of a topic's row.
import { endCommand } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { backlogOn } from "./backlog-child.ts";

/** The ids waiting on TOPIC's row now, or null: an unreadable backlog or no such row. */
export function waitingIds(main: string, topic: string): string[] | null {
  const r = backlogOn(main, ["prd", "list", "--json"]);
  if (r?.status !== 0) return null;
  const row = JSON.parse(r.stdout).find((x: { topic?: string }) => x.topic === topic);
  return Array.isArray(row?.waitingIds) ? row.waitingIds : null;
}

if (isMain(import.meta.url)) endCommand(process.argv.slice(2), { waitingIds });
