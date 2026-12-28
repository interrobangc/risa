// The answers a launch's conversation file (chat-file.ts) couldn't be given at once: a small file each, beside it, that
// the driver leaves at the first failed write, so that one is told as missing whoever dies. sessions reads them and
// removes each it has noted.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { LostAnswer } from "../transcripts.ts";
import type { Unsaved } from "./chat-file.ts";

const EXT = ".lost-";
const PART = ".part";

/** Leaves word of LOST, an answer in the thread CONVERSATION, beside FILE; the same one twice is one. */
export function noteLost(file: string, conversation: string, lost: Unsaved): void {
  const to = `${file}${EXT}${createHash("sha256").update(lost.id).digest("hex").slice(0, 16)}`;
  writeFileSync(`${to}${PART}`, JSON.stringify({ conversation, ...lost }));
  renameSync(`${to}${PART}`, to);
}

/** The files left beside FILE, those half made too. */
function lostFiles(file: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dirname(file));
  } catch (e) {
    // fallback: no folder, so none was left in it
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names.filter((n) => n.startsWith(`${basename(file)}${EXT}`)).map((n) => join(dirname(file), n));
}

/** The answers left beside FILE. */
export const lostBeside = (file: string): LostAnswer[] =>
  lostFiles(file)
    .filter((f) => !f.endsWith(PART))
    .map((f) => {
      const { conversation, turnId, id, said, at } = JSON.parse(readFileSync(f, "utf8")) as Unsaved & {
        conversation: string;
      };
      return { conversation, turn: turnId, id, said, at, noted: () => rmSync(f, { force: true }) };
    });

export function dropLost(file: string): void {
  for (const f of lostFiles(file)) rmSync(f, { force: true });
}
