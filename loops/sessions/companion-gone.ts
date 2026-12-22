// A Codex session whose companion (codex-companion.ts) kept dying goes on without its mail: its driver says so in
// its state, and sessions, which named the companion, reports it. The session's context hook looks at each turn's
// start and end, and starts this module as a process of its own, since the hook can't wait for a report:
//
//   node companion-gone.ts <record name> <driver pid> <mark file> <log file>
//       files it with `risa report`. The mark, beside the driver's files, says the driver is reported or being so.
//       A report that isn't filed (the hub down) is logged in the session's log, on a line of its own, and its
//       mark goes, so a later turn tries again.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { adapterFor, launchFiles } from "../providers/door.ts";
import { isMain } from "../shared/is-main.mjs";
import type { SessionRecord } from "./sessions.ts";

/** The hook events at which it looks. */
const EVENTS = new Set(["UserPromptSubmit", "Stop"]);
/** A try that hasn't said how it ended by then (killed midway) counts as failed, ms. */
const TRY_MS = 5 * 60_000;
/** The time limit on one `risa report`, ms: under TRY_MS, so two tries never overlap. */
const REPORT_MS = 2 * 60_000;

/** Whether MARK says the driver PID is reported, or is being so. */
function marked(mark: string, pid: number): boolean {
  if (!existsSync(mark)) return false;
  const [of, how] = readFileSync(mark, "utf8").trim().split(" ");
  return Number(of) === pid && (how === "filed" || Date.now() - statSync(mark).mtimeMs < TRY_MS);
}

/**
 * Starts the report of session NAME's gone companion (its RECORD, in SESSIONS) at a turn's EVENT, unless its driver
 * is reported; whether it did. Never throws: what fails is one line on stderr.
 */
export function reportGoneCompanion(
  event: string | null,
  record: SessionRecord,
  { sessions, name, env }: { sessions: string; name: string; env: NodeJS.ProcessEnv },
): boolean {
  if (!record.headless || !record.pid || !event || !EVENTS.has(event)) return false;
  try {
    const dir = join(sessions, ".headless");
    const files = launchFiles(dir, name);
    // Its launch wrote none: a program run with no driver has no companion to lose.
    if (!existsSync(files.specFile)) return false;
    const mark = join(dir, `${name}.companion-gone`);
    if (marked(mark, record.pid)) return false;
    const now = adapterFor(record).state({ ...record, specFile: files.specFile });
    if (now.state !== "live" || now.companion !== "gone") return false;
    writeFileSync(mark, `${record.pid} trying\n`);
    const args = [fileURLToPath(import.meta.url), name, String(record.pid), mark, files.log];
    const child = spawn(process.execPath, args, { env, stdio: "ignore", detached: true });
    child.on("error", () => {}); // no pid, said below
    child.unref();
    if (child.pid) return true;
    rmSync(mark, { force: true });
    throw new Error("its report didn't start");
  } catch (e) {
    console.error(
      `context: the companion's end wasn't reported: ${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }
}

/** Files the report, its outcome in MARK and LOG. */
function file(name: string, pid: string, mark: string, log: string) {
  const args = [
    "report",
    `Codex session ${name}: its companion kept dying, so no mail reaches it and its size and usage are no longer read`,
    "--evidence",
    `The driver (pid ${pid}) gave it up: "companion died" and "companion gone" in ${log}`,
    "--workaround",
    "the session's own hook still shows its mail while it works; stop and resume it for a fresh companion",
  ];
  const r = spawnSync("risa", args, {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
    timeout: REPORT_MS,
  });
  const error = r.status === 0 ? undefined : (r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`));
  if (error === undefined) writeFileSync(mark, `${pid} filed\n`);
  else rmSync(mark, { force: true });
  const event = error === undefined ? "gone companion reported" : "gone companion not reported";
  appendFileSync(
    log,
    `${JSON.stringify({ risa: "companion-gone", at: new Date().toISOString(), event, error })}\n`,
  );
}

if (isMain(import.meta.url)) {
  const [name, pid, mark, log] = process.argv.slice(2) as [string, string, string, string];
  file(name, pid, mark, log);
}
