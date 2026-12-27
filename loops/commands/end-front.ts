#!/usr/bin/env node
// What end-session.sh reads before it ends a session: sessions' own answer (sessions/session-end.ts, whose
// head says what it takes and prints), handed the waiting ids of a topic's row and whether the topic is at
// rest (rest-facts.ts), both from one read of the backlog's rows.
import { type EndGiven, endCommand } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { backlogOn } from "./backlog-child.ts";
import { restHere } from "./rest-facts.ts";

/** The longest the read of the rows may hold an end. */
const ROWS_LIMIT_MS = 60_000;

/** What the end is handed; the rows are read once, on the first ask. */
export function endGiven(): EndGiven {
  let rows: any[] | null | undefined;
  /** MAIN's rows now, or null: an unreadable backlog. */
  const rowsOf = (main: string) => {
    if (rows !== undefined) return rows;
    rows = null;
    const r = backlogOn(main, ["prd", "list", "--json"], ROWS_LIMIT_MS);
    const list: unknown = r?.status === 0 ? JSON.parse(r.stdout) : null;
    rows = Array.isArray(list) ? list : null;
    return rows;
  };
  return {
    waitingIds(main, topic) {
      const row = rowsOf(main)?.find((x) => x.topic === topic);
      return Array.isArray(row?.waitingIds) ? row.waitingIds : null;
    },
    rest: (main, ending) => restHere(main, ending, rowsOf(main)),
  };
}

if (isMain(import.meta.url)) endCommand(process.argv.slice(2), endGiven());
