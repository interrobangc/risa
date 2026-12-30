// A console's message kept on this machine from the moment it is read until its send has answered (RISA-6081). The
// send reads the sessions, the claims and the lead first, which takes seconds and on a loaded machine far more, and
// one cut off there would leave nothing. The dispatcher's tick sends what was left (loops/commands/console-kept.ts).
//
//   keepConsole(main, raw)   keeps RAW, the console's signed JSON as read; gives the way to let it go
//   leftConsole(main)        what is kept with no send at work on it any more, oldest first
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processLive } from "../shared/live.ts";

/** A send older than this is none any more, whoever has its pid by now: the console itself waits ten minutes. */
export const SEND_MS = 15 * 60_000;

const keptDir = (main: string) => join(main, ".loops", ".console-kept");
const NAME = /^(\d+)-(\d+)-[0-9a-f]{12}\.json$/;

/** Keeps RAW in MAIN's folder for this process's send. The answer removes it: the send has answered, whatever it said. */
export function keepConsole(main: string, raw: string, now = Date.now()): () => void {
  const dir = keptDir(main);
  mkdirSync(dir, { recursive: true });
  const name = `${now}-${process.pid}-${createHash("sha256").update(raw).digest("hex").slice(0, 12)}.json`;
  const file = join(dir, name);
  // Straight under its name: it is read only once this process is gone, and one half written then is told.
  writeFileSync(file, raw, { mode: 0o600 });
  return () => rmSync(file, { force: true });
}

/** What MAIN's folder keeps of sends that were cut off, oldest first, each with its own id, when it was read and the way to let it go. */
export function leftConsole(
  main: string,
  now = Date.now(),
): { id: string; raw: string; at: string; drop: () => void }[] {
  const dir = keptDir(main);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const left = names.flatMap((name) => {
    const [, at, pid] = NAME.exec(name) ?? [];
    if (!at || (processLive(Number(pid)) && now - Number(at) < SEND_MS)) return [];
    return [{ id: name.replace(/\.json$/, ""), at: Number(at), file: join(dir, name) }];
  });
  return left
    .sort((a, b) => a.at - b.at)
    .flatMap(({ id, at, file }) => {
      try {
        return [
          {
            id,
            raw: readFileSync(file, "utf8"),
            at: new Date(at).toISOString(),
            drop: () => rmSync(file, { force: true }),
          },
        ];
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; // its send answered meanwhile
        throw e;
      }
    });
}
