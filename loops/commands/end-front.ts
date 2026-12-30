#!/usr/bin/env node
// What end-session.sh reads before it ends a session: sessions' own answer (sessions/session-end.ts, whose
// head says what it takes and prints), handed the waiting ids of a topic's row and whether the topic is at
// rest (rest-facts.ts), both from one read of the backlog (rest-read.ts).
import { type EndGiven, comesBack, endCommand } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { onBacklog } from "./backlog-child.ts";
import { restHere } from "./rest-facts.ts";
import type { RestRead } from "./rest-read.ts";

/** The longest the read of the backlog may hold an end. */
const READ_LIMIT_MS = 60_000;

/** What the end is handed; the backlog is read once, on the first ask. */
export function endGiven(): EndGiven {
  let read: RestRead | null | undefined;
  /** What TOPIC's end reads of MAIN's backlog, or null: it can't be read. */
  const readOf = (main: string, topic: string) => {
    if (read !== undefined) return read;
    read = null;
    const r = onBacklog(main, "rest-read.ts", [topic], { timeout: READ_LIMIT_MS, says: true });
    if (r?.status === 0) read = JSON.parse(r.stdout) as RestRead;
    return read;
  };
  return {
    waitingIds: (main, topic) => readOf(main, topic)?.rows.find((r) => r.topic === topic)?.waitingIds ?? null,
    comesBack: (name) => comesBack(name, process.env),
    rest: (main, ending) => restHere(main, ending, readOf(main, ending.topic)),
  };
}

if (isMain(import.meta.url)) endCommand(process.argv.slice(2), endGiven());
