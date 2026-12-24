// What a prd/ branch's row in the registry makes its landing (RISA-4567, RISA-4689): `standing` (the row's
// flag: a fix topic), `builder` (that flag and `builder` too: a fix topic one builder builds, whose landing
// has a code review as a topic's has), `topic` (no such flag, no registry or no row) or `unread`, with why.
//
//   node landing/code-row.ts <topic> <exit> <stderr's file>    `prd show <topic> --json`'s, its stdout on stdin;
//       prints the row, then why it is unread: codex-type.sh's code_row_read, for pr.sh and review.sh
import { readFileSync } from "node:fs";

import { isMain } from "../shared/is-main.mjs";
import type { Row } from "./pr-ready.ts";

export type CodeRow = { row: Row; why: string };

const NONE = [/ doesn't exist \(is .* checked out there\?\)$/m, /has no ".+" table$/m];

/** What `prd show <TOPIC> --json` said: its exit and both its streams. */
export function codeRow(topic: string, r: { code: number; out: string; err: string }): CodeRow {
  if (r.code !== 0) {
    if (r.err.includes(`no PRD row "${topic}"`) || NONE.some((none) => none.test(r.err)))
      return { row: "topic", why: "" };
    return { row: "unread", why: (r.err || `exit ${r.code}`).split("\n")[0] ?? "" };
  }
  try {
    const { flags } = (JSON.parse(r.out) ?? {}) as { flags?: unknown };
    const has = (flag: string) => Array.isArray(flags) && flags.includes(flag);
    return { row: !has("standing") ? "topic" : has("builder") ? "builder" : "standing", why: "" };
  } catch {
    // fallback: an answer that isn't JSON is a row that couldn't be read
    return { row: "unread", why: "its JSON didn't parse" };
  }
}

if (isMain(import.meta.url)) {
  const [topic = "", code = "", errors = ""] = process.argv.slice(2);
  const read = codeRow(topic, {
    code: Number(code),
    out: readFileSync(0, "utf8"),
    err: readFileSync(errors, "utf8").trimEnd(),
  });
  console.log(`${read.row}\n${read.why}`);
}
