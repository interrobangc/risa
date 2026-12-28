// The act of a finish decision (finish.ts): the sessions ended, the worktree removed, one report filed; and
// the keys of the reports filed, in the dispatcher's state.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { asksDirOf } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import type { FinishDecision } from "./finish.ts";
import { pathsOf, readStateFile, updateStateFile } from "./lock-holder.ts";
import { run } from "./run.ts";
import type { DispatchState } from "./state.ts";
import { removalLimit, runLimit } from "./worktrees.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Applies an act or report decision: ends the sessions, runs commands/rm.sh, files the
 * report; one past its limit is killed and has failed (RISA-5585). Returns what it did: OK is the act's, FILED its report's. opts.name: the worktree's name for rm.
 */
export function applyFinish(
  d: FinishDecision,
  { main, env = process.env, name = d.topic }: { main: string; env?: NodeJS.ProcessEnv; name?: string },
) {
  const bash = (script: string, args: string[], timeout = runLimit()) => {
    const r = run("bash", [join(HERE, script), ...args], { cwd: main, env, timeout });
    return { ok: r.ok, lines: `${r.out}\n${r.err}`.split("\n").filter((l) => l.trim()) };
  };
  const ended: string[] = [];
  let text: string[];
  let ok = true;
  if (d.kind === "act") {
    let failed: string | null = null;
    let failLines: string[] = [];
    for (const s of d.end) {
      const r = bash("sessions/end-session.sh", [s]);
      if (!r.ok) {
        failed = s;
        failLines = r.lines;
        break;
      }
      ended.push(s);
    }
    if (failed) {
      ok = false;
      text = [
        `${toolCmd.prd} finish ${d.topic}: kept it: couldn't end ${failed}${ended.length ? ` (ended ${ended.join(", ")})` : ""}:`,
        ...failLines.map((l) => `  ${l}`),
      ];
    } else {
      const rm = bash("commands/rm.sh", [name], removalLimit());
      ok = rm.ok;
      text = [
        `${toolCmd.prd} finish ${d.topic}: ${ended.length ? `ended ${ended.join(", ")}; ` : ""}${rm.ok ? `removed ${name}` : `${toolCmd.prd} rm ${name} failed`}:`,
        ...rm.lines.map((l) => `  ${l}`),
      ];
    }
  } else if (d.kind === "report") {
    text = [
      `${toolCmd.prd} finish ${d.topic}: kept it, nothing ended:`,
      ...d.reasons.map((r) => `- ${r.why}${r.line ? ` (${r.line})` : ""}`),
    ];
  } else return { ok, ended, report: null, filed: false };
  const report = text.join("\n");
  return { ok, ended, report, filed: fileReport(d.topic, report, { main, env }) };
}

/** Files TEXT as TOPIC's report from finish; whether it did, within the limit. */
export function fileReport(
  topic: string,
  text: string,
  { main, env = process.env }: { main: string; env?: NodeJS.ProcessEnv },
): boolean {
  const front = join(HERE, "commands", "ask-front.ts");
  const args = [front, "ask", "--topic", topic, "--session", "finish", "--report", text];
  const r = run(process.execPath, args, {
    cwd: main,
    env: { ...env, RISA_ASKS_DIR: asksDirOf(main, env) },
  });
  if (!r.ok) console.error(`finish: couldn't file the report: ${r.err}`);
  return r.ok;
}

/** Says on stderr that WHAT couldn't be read. */
const unread = (what: string) => (e: Error) => console.error(`finish: couldn't read ${what}: ${e.message}`);
const keysIn = (s: DispatchState | null) => {
  const keys = s?.finish?.reported;
  return Array.isArray(keys) ? keys : [];
};

/** The report keys filed so far: the dispatcher's `finish.reported`, [] when unreadable. */
export function readReported(main: string, say = unread("the reported keys")) {
  const s = readStateFile<DispatchState>(pathsOf(main).state, say);
  return keysIn(s).filter((k) => typeof k === "string");
}

/** Adds KEY to the dispatcher's `finish.reported`; one it has is no write. */
export function addReported(main: string, key: string) {
  if (readReported(main, () => {}).includes(key)) return;
  updateStateFile<DispatchState>(
    pathsOf(main).state,
    (s) => void (s.finish = { ...s.finish, reported: [...keysIn(s), key] }),
    unread("the dispatch state"),
  );
}
