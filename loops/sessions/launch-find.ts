// The session a failed launch left running (RISA-4610): a launch killed at its time limit may have
// started its session and never written the record, so nothing knows it is there. findLaunched
// looks for one working in the launch's folder, and gives the fields that put it in its record.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE, CODEX, defaultHome } from "../config/host.ts";
import { type AgentRow, adapterFor, recordFields } from "../providers/door.ts";
import { processOf, processTable } from "../shared/processes.ts";
import { type DriverSpec, type DriverState, codexFileOf } from "./codex-driver-files.ts";
import { accountDirs, headlessSettingsFile, stopDirs } from "./headless.ts";
import { claudeName, liveScan } from "./sessions.ts";

/** live: FIELDS are its record's; unknown: something may run there, so nothing may be removed. */
export type LaunchFound =
  | { state: "live"; pid: number; fields: Record<string, unknown> }
  | { state: "none" }
  | { state: "unknown"; cause: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const json = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;

/** The marks of an earlier end, cleared as session.sh clears them at a start. */
const STARTED = {
  ended: undefined,
  exit: undefined,
  bye: undefined,
  removing: undefined,
  selfEnded: undefined,
  rotating: undefined,
  lander: undefined,
  plain: undefined,
  headless: true,
};

/** The session NAME's launch in DIR (its worktree) left running, its records in SESSIONS. */
export function findLaunched(sessions: string, name: string, dir: string): LaunchFound {
  try {
    const table = processTable();
    // A Codex session is its driver, whose command line names the spec the launch wrote.
    const [specFile, state] = ["spec.json", "state.json"].map((ext) =>
      codexFileOf(join(sessions, ".headless"), name, ext),
    ) as [string, string];
    const driver = [...table].find(([, p]) => p.args.trim().endsWith(` ${specFile}`))?.[0];
    if (driver) {
      const proc = processOf(driver);
      const thread = existsSync(state) ? json<DriverState>(state) : null;
      if (!proc || thread?.pid !== driver || !thread.threadId)
        return { state: "unknown", cause: `its Codex driver (pid ${driver}) has no thread yet` };
      const spec = json<DriverSpec>(specFile);
      return {
        state: "live",
        pid: driver,
        fields: {
          ...STARTED,
          pid: driver,
          started: new Date(proc.startedMs).toISOString(),
          sessionId: thread.threadId,
          launchId: spec.env?.RISA_SESSION_ID,
          cli: CODEX,
          model: spec.model,
          dir,
        },
      };
    }
    const { live, unread } = liveScan(existsSync(dir) ? realpathSync(dir) : dir, {
      table,
      claude: claudeName(),
    });
    if (!live.length)
      return unread.length
        ? { state: "unknown", cause: `the folder of claude pid ${unread.join(", ")} couldn't be read` }
        : { state: "none" };
    // The daemon that runs it says which session it is; its account is whichever folder has its row.
    const failed: string[] = [];
    for (const home of stopDirs(process.env.CLAUDE_CONFIG_DIR, accountDirs(), defaultHome())) {
      let rows: AgentRow[];
      try {
        const read = adapterFor(CLAUDE).rows(home, { since: Date.now() });
        rows = Array.isArray(read) ? (read as AgentRow[]) : [];
      } catch (e) {
        // Another account may have the row; said in the cause when none does.
        failed.push(message(e));
        continue;
      }
      const row = rows.find((r) => r.kind === "background" && live.includes(r.pid as number));
      const proc = row && processOf(row.pid as number);
      if (!row || !proc) continue;
      const settingsFile = headlessSettingsFile(sessions, name);
      const launched = existsSync(settingsFile)
        ? json<{ env?: Record<string, string> }>(settingsFile).env?.RISA_SESSION_ID
        : undefined;
      return {
        state: "live",
        pid: row.pid as number,
        fields: {
          ...STARTED,
          ...recordFields(row, proc.startedMs, home),
          launchId: launched,
          settingsFile,
          cli: undefined,
          dir,
        },
      };
    }
    const why = failed.length ? ` (${failed.join("; ")})` : "";
    return {
      state: "unknown",
      cause: `claude pid ${live.join(", ")} works in ${dir}, with no background row${why}`,
    };
  } catch (e) {
    return { state: "unknown", cause: message(e) };
  }
}
