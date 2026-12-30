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
 * report; one past its limit is killed and has failed (RISA-5585). Returns what it did; `kept`: nothing removed, for a session that opened meanwhile, and no report. opts.name: the worktree's name for rm.
 */
export function applyFinish(
  d: FinishDecision,
  { main, env = process.env, name = d.topic }: { main: string; env?: NodeJS.ProcessEnv; name?: string },
) {
  const bash = (script: string, args: string[], timeout = runLimit()) => {
    const r = run("bash", [join(HERE, script), ...args], { cwd: main, env, timeout });
    return { ok: r.ok, code: r.code, lines: `${r.out}\n${r.err}`.split("\n").filter((l) => l.trim()) };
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
      const rm = bash("commands/rm.sh", [name, "--no-session"], removalLimit());
      // A session opened since the facts: it is at work there, so the topic is kept, and no failure (RISA-5882).
      if (rm.code === 3)
        return {
          ...{ ok: true, ended, filed: false, kept: true },
          report: `${toolCmd.prd} finish ${d.topic}: kept it: ${rm.lines.at(-1)?.replace(/^rm: /, "") ?? "a session is starting there"}`,
        };
      ok = rm.ok;
      text = [
        `${toolCmd.prd} finish ${d.topic}: ${ended.length ? `ended ${ended.join(", ")}; ` : ""}${rm.ok ? `removed ${name}` : `${toolCmd.prd} rm ${name} failed`}:`,
        ...rm.lines.map((l) => `  ${l}`),
      ];
    }
  } else if (d.kind === "report") {
    text = [
      `${toolCmd.prd} finish ${d.topic}: kept it, nothing ended (at ${d.key.split("\t")[2]?.slice(0, 9)}):`,
      ...d.reasons.map((r) => `- ${r.why}${r.line ? ` (${r.line})` : ""}`),
    ];
  } else return { ok, ended, report: null, filed: false, kept: false };
  const r = run(
    process.execPath,
    [
      join(HERE, "commands", "ask-front.ts"),
      "ask",
      "--topic",
      d.topic,
      "--session",
      "finish",
      "--report",
      text.join("\n"),
      // Tried again after a limit that ended it once it was filed, it is no second one: a kept topic's names its tip,
      // so another tip's is (RISA-5585).
      "--unless-same",
    ],
    {
      cwd: main,
      env: { ...env, RISA_ASKS_DIR: asksDirOf(main, env) },
    },
  );
  if (!r.ok) console.error(`finish: couldn't file the report: ${r.err}`);
  return { ok: ok && r.ok, ended, report: text.join("\n"), filed: r.ok, kept: false };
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
