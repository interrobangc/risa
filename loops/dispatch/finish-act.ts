// The act of a finish decision (finish.ts): the sessions ended, the worktree removed, one report filed; and
// the keys of the reports filed, in the dispatcher's state.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { asksDirOf } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { holdStart, releasePending, sessionsDirFor } from "../sessions/door.ts";
import type { FinishDecision } from "./finish.ts";
import { pathsOf, readStateFile, updateStateFile } from "./lock-holder.ts";
import { run } from "./run.ts";
import type { DispatchState } from "./state.ts";
import { removalLimit, runLimit } from "./worktrees.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

type Finished = { ok: boolean; ended: string[]; report: string | null; filed: boolean; kept: boolean };

/**
 * applyFinish, an act with the start of the topic's session, and of each it ends, held from before the first end to
 * the last removal (RISA-5882): none opens in a worktree that is going, and none that took the name of one judged
 * idle is ended for it. Where one did, or is on its way up, nothing is done and no report is filed: `kept`.
 */
export function applyFinish(d: FinishDecision, opts: ApplyOpts): Finished {
  if (d.kind !== "act") return applyHeld(d, opts);
  const { main, env = process.env } = opts;
  const dir = sessionsDirFor(main, env);
  const held: string[] = [];
  try {
    for (const name of new Set([`prd-${d.topic}`, ...d.end])) {
      const why = holdStart(dir, name, process.pid, { judged: d.pids?.[name] ?? null });
      if (why) {
        const report = `${toolCmd.prd} finish ${d.topic}: kept it, nothing ended: ${why}`;
        return { ok: true, ended: [], report, filed: false, kept: true };
      }
      held.push(name);
    }
    return applyHeld(d, opts);
  } finally {
    for (const name of held) releasePending(dir, name, process.pid);
  }
}

type ApplyOpts = { main: string; env?: NodeJS.ProcessEnv; name?: string };

/**
 * Applies an act or report decision: ends the sessions, runs commands/rm.sh, files the
 * report; one past its limit is killed and has failed (RISA-5585). Returns what it did. opts.name: the worktree's name for rm.
 */
function applyHeld(d: FinishDecision, { main, env = process.env, name = d.topic }: ApplyOpts): Finished {
  const bash = (script: string, args: string[], timeout = runLimit()) => {
    const held = { ...env, RISA_RM_HELD_BY: String(process.pid) };
    const r = run("bash", [join(HERE, script), ...args], { cwd: main, env: held, timeout });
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
