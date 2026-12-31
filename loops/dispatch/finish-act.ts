// The act of a finish decision (finish.ts): the sessions ended, the worktree removed, one report filed; and
// the keys of the reports filed, in the dispatcher's state.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmRules } from "../build/door.ts";
import { toolCmd } from "../config/config.ts";
import { nameOf } from "../roles/door.ts";
import type { FinishDecision } from "./finish.ts";
import { fileReport, keepUnfiled } from "./finish-unfiled.ts";
import { pathsOf, readStateFile, updateStateFile } from "./lock-holder.ts";
import { run } from "./run.ts";
import type { DispatchState } from "./state.ts";
import { removalLimit, runLimit } from "./worktrees.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

/** What a finish did. kept: nothing, a session having come up there since it was decided (RISA-5882); no failure, and no report is filed. */
type Finished = { ok: boolean; ended: string[]; report: string | null; filed: boolean; kept: boolean };

/**
 * D's act, as one run of commands/rm.sh (RISA-5882): it holds the start of the topic's session before anything else,
 * ends those judged idle, each that very process alone, and removes the worktree, all by its own pid, so a finish
 * killed meanwhile leaves no removal going on under a session that has just opened.
 */
function closeTopic(d: FinishDecision & { kind: "act" }, name: string, bash: Bash) {
  const judged = [nameOf("prd", d.topic), ...d.judged].map((s) => `--judged=${s}`);
  const rm = bash("commands/rm.sh", [name, ...judged, `--end-within=${runLimit() / 1000}`], removalLimit());
  const ended = d.end.filter((s) => rm.lines.includes(`rm: ended ${s}, judged idle`));
  const kept = rm.code === rmRules().RM_KEPT;
  const how = kept
    ? `kept ${name} for its session`
    : rm.ok
      ? `removed ${name}`
      : `${toolCmd.prd} rm ${name} failed`;
  const text = [
    `${toolCmd.prd} finish ${d.topic}: ${ended.length ? `ended ${ended.join(", ")}; ` : ""}${how}:`,
    ...rm.lines.map((l) => `  ${l}`),
  ];
  return { ok: rm.ok, kept, ended, text };
}

type Bash = (
  script: string,
  args: string[],
  timeout?: number,
) => { ok: boolean; code: number | null; lines: string[] };

/**
 * Applies an act or report decision: closes the topic (closeTopic) and files the report; a run past its limit is
 * killed and has failed (RISA-5585). An act's report that can't be filed is kept, as nothing would make it again
 * (finish-unfiled.ts, RISA-5675). Returns what it did. opts.name: the worktree's name for rm; TIP: its branch's tip.
 */
export function applyFinish(
  d: FinishDecision,
  {
    main,
    env = process.env,
    name = d.topic,
    tip,
  }: { main: string; env?: NodeJS.ProcessEnv; name?: string; tip?: string | null },
): Finished {
  const bash: Bash = (script, args, timeout = runLimit()) => {
    const r = run("bash", [join(HERE, script), ...args], { cwd: main, env, timeout });
    return { ok: r.ok, code: r.code, lines: `${r.out}\n${r.err}`.split("\n").filter((l) => l.trim()) };
  };
  let ended: string[] = [];
  let text: string[];
  let ok = true;
  if (d.kind === "act") {
    const did = closeTopic(d, name, bash);
    if (did.kept)
      return { ok: true, ended: did.ended, report: did.text.join("\n"), filed: false, kept: true };
    ({ ok, ended, text } = did);
    // A failure at another tip is another one.
    if (!ok && tip) text.push(`  (at ${tip.slice(0, 9)})`);
  } else if (d.kind === "report") {
    text = [
      `${toolCmd.prd} finish ${d.topic}: kept it, nothing ended (at ${d.key.split("\t")[2]?.slice(0, 9)}):`,
      ...d.reasons.map((r) => `- ${r.why}${r.line ? ` (${r.line})` : ""}`),
    ];
  } else return { ok, ended, report: null, filed: false, kept: false };
  const report = { topic: d.topic, text: text.join("\n") };
  const r = fileReport(report, { main, env });
  if (!r.ok) console.error(`finish: couldn't file the report: ${r.err}`);
  if (!r.ok && d.kind === "act")
    try {
      keepUnfiled(pathsOf(main).loops, report);
    } catch (e) {
      // The caller says the whole text, which is then in its log alone.
      console.error(`finish: the report couldn't be kept either: ${(e as Error).message}`);
    }
  return { ok: ok && r.ok, ended, report: report.text, filed: r.ok, kept: false };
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
