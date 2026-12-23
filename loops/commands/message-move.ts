// `risa messages --move [--dry-run]`: the move of a checkout's mailboxes to the hub, which the
// messages command runs in a process of its own. The move is messaging's (moveMail); this hands it
// the release it runs and the sessions live here.
//
//   node message-move.ts --main <main> [--dry-run]
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, toolCmd } from "../config/config.ts";
import { MachineConfigError } from "../config/machine.ts";
import { moveLines, moveMail } from "../messaging/door.ts";
import type { MoveFacts, SessionHere } from "../messaging/door.ts";
import { releaseOf } from "../sessions/release-cycle.ts";
import { liveState, passProbe, readRecords } from "../sessions/sessions.ts";
import { isMain } from "../shared/is-main.mjs";

/** The folder of this release: its package.json names it. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** MAIN's recorded sessions that live here, or whose liveness can't be told, each with its pid and release. */
export function sessionsHere(main: string): SessionHere[] {
  const records = readRecords(join(main, ".loops", ".sessions"));
  const now = Date.now();
  const probe = passProbe(records, now);
  return records.flatMap(({ name, record }: { name: string; record: any }) => {
    const s = liveState(record, { now, probe });
    if (s.state === "dead") return [];
    const release = record?.release ? String(record.release) : undefined;
    return [{ name, pid: s.state === "live" ? s.pid : record?.pid, release }];
  });
}

/** The move's facts here; throws when this folder names no release. */
export function moveFacts(): MoveFacts {
  const release = releaseOf(ROOT);
  if (!release) throw new Error(`no version in the package.json of ${ROOT}`);
  return { release, sessions: sessionsHere };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const [flag, main, ...more] = argv.filter((a: string) => a !== "--dry-run");
  if (flag !== "--main" || !main || more.length) {
    console.error("usage: message-move.ts --main <main> [--dry-run]");
    process.exit(2);
  }
  try {
    const r = await moveMail({ main, facts: moveFacts(), dryRun });
    const { lines, code } = moveLines(r);
    if (dryRun && "refused" in r) lines.unshift(`messages: would move ${r.open} open messages`);
    for (const line of lines) console.log(line);
    process.exitCode = code;
  } catch (e) {
    if (!(e instanceof ConfigError || e instanceof MachineConfigError)) throw e;
    console.error(`${toolCmd.prd}: ${e.message.replace(/\n/g, "; ")}`);
    process.exitCode = 1;
  }
}
