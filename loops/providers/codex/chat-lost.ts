// The answers a launch's conversation file (chat-file.ts) couldn't be given at once: a small file each, beside it, that
// the driver leaves at the first failed write, so that one is told as missing whoever dies. sessions reads them and
// removes each it has noted. Where none can be left there, it goes in a folder of its own beside that one.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { LostAnswer } from "../transcripts.ts";
import type { Unsaved } from "./chat-file.ts";

const EXT = ".lost-";
const PART = ".part";

/** The folder for what can't be left in FILE's own: a fault of that one is none of its. */
const elsewhere = (file: string) => join(dirname(dirname(file)), ".chat-lost");

/** Leaves word of LOST, an answer in the thread CONVERSATION, beside FILE; the same one twice is one. */
export function noteLost(file: string, conversation: string, lost: Unsaved): void {
  const name = `${basename(file)}${EXT}${createHash("sha256").update(lost.id).digest("hex").slice(0, 16)}`;
  const leaveIn = (folder: string) => {
    const to = join(folder, name);
    writeFileSync(`${to}${PART}`, JSON.stringify({ conversation, ...lost }));
    renameSync(`${to}${PART}`, to);
  };
  try {
    leaveIn(dirname(file));
  } catch {
    // fallback: the other folder, whose own fault is thrown
    mkdirSync(elsewhere(file), { recursive: true });
    leaveIn(elsewhere(file));
  }
}

/** The files of FILE's lost answers in FOLDER, those half made too. */
function lostIn(folder: string, file: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (e) {
    // fallback: no folder, so none was left in it
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names.filter((n) => n.startsWith(`${basename(file)}${EXT}`)).map((n) => join(folder, n));
}
const lostFiles = (file: string) => [dirname(file), elsewhere(file)].flatMap((f) => lostIn(f, file));

/** The answers of FILE left. */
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
