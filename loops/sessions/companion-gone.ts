// A Codex session whose companion (codex-companion.ts) kept dying goes on without its mail: its driver says so in
// its state, and sessions, which named the companion, reports it. The session's context hook looks at each turn's
// start and end, so a session is reported once it next works, and once for each driver (the record's
// `companionGone`, the driver's pid).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { adapterFor, launchFiles } from "../providers/door.ts";
import { writeRecord, type SessionRecord } from "./sessions.ts";

/** The hook events at which it looks. */
const EVENTS = new Set(["UserPromptSubmit", "Stop"]);

/**
 * Files the gone companion of session NAME (its RECORD, in SESSIONS) with `risa report`, at a turn's EVENT and once
 * a driver; whether it did. Never throws: what fails is one line on stderr.
 */
export function reportGoneCompanion(
  event: string | null,
  record: SessionRecord,
  { sessions, name, env }: { sessions: string; name: string; env: NodeJS.ProcessEnv },
): boolean {
  if (!record.headless || !event || !EVENTS.has(event) || record.companionGone === record.pid) return false;
  try {
    const files = launchFiles(join(sessions, ".headless"), name);
    // Its launch wrote none: a program run with no driver has no companion to lose.
    if (!existsSync(files.specFile)) return false;
    const now = adapterFor(record).state({ ...record, specFile: files.specFile });
    if (now.state !== "live" || now.companion !== "gone") return false;
    const args = [
      "report",
      `Codex session ${name}: its companion kept dying, so no mail reaches it and its size and usage are no longer read`,
      "--evidence",
      `The driver (pid ${record.pid}) started it no more: "companion died" and "companion gone" in ${files.log}`,
      "--workaround",
      "the session's own hook still shows its mail while it works; stop and resume it for a fresh companion",
    ];
    const r = spawn("risa", args, { env, stdio: "ignore", detached: true });
    r.on("error", () => {}); // no pid, said below
    r.unref();
    if (!r.pid) throw new Error("`risa report` didn't start");
    writeRecord(sessions, name, { companionGone: record.pid }, { ifPid: record.pid });
    return true;
  } catch (e) {
    console.error(
      `context: the companion's end wasn't reported: ${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }
}
