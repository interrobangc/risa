// The act of a finish decision (finish.ts): the sessions ended, the worktree removed, one report filed; and
// the keys of the reports filed, in the dispatcher's state.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { asksDirOf } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import type { FinishDecision } from "./finish.ts";
import { pathsOf, readStateFile, updateStateFile } from "./lock-holder.ts";
import type { DispatchState } from "./state.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Applies an act or report decision: ends the sessions, runs commands/rm.sh, files the
 * report. Returns what it did. opts.name: the worktree's name for rm.
 */
export function applyFinish(
  d: FinishDecision,
  { main, env = process.env, name = d.topic }: { main: string; env?: NodeJS.ProcessEnv; name?: string },
) {
  const bash = (script: string, args: string[]) => {
    const r = spawnSync("bash", [join(HERE, script), ...args], { cwd: main, env, encoding: "utf8" });
    sessionsMayHaveChanged();
    return {
      ok: r.status === 0,
      lines: `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim()),
    };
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
      const rm = bash("commands/rm.sh", [name]);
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
  const r = spawnSync(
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
    ],
    {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_ASKS_DIR: asksDirOf(main, env) },
    },
  );
  if (r.status !== 0) console.error(`finish: couldn't file the report: ${(r.stderr || "").trim()}`);
  return { ok: ok && r.status === 0, ended, report: text.join("\n"), filed: r.status === 0 };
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
