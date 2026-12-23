// What an orchestrator does with a slice the watch raised (RISA-5043): read its hand-off out, and mark
// what it did. Each says what to print and the exit.
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { toolCmd } from "../config/config.ts";
import { redoModel, rerunDuePath } from "../sessions/slice-redo.ts";
import { stackDownAtHandoff } from "./handoff-stack.ts";
import { readHandoff } from "./handoff.ts";
import { iso, MARKS, MIN, parseUntil, settingsFrom } from "./watch-settings.ts";
import { readMarks, readState, stateAfterRead, watchDirOf, writeMark, writeState } from "./watch-state.ts";

/**
 * What to print and the exit; REFUSED: why what was asked can't be read, for the usage; AFTER: what follows
 * once it is printed, for what may take a while.
 */
export type Said = { out: string; err: string; exit: number; refused?: string; after?: () => Said };

const refused = (why: string): Said => ({ out: "", err: "", exit: 2, refused: why });

/** The number of the slice NAMED so: `4`, or `<topic>-4`. */
const sliceIn = (named: string | undefined) => /^(?:.*-)?(\d+)$/.exec(named ?? "")?.[1];

/** The .loops folder and the main checkout the sessions folder in ENV is of. */
const placesOf = (env: NodeJS.ProcessEnv) => {
  const loops = dirname(env.RISA_SESSIONS_DIR ?? "");
  return { main: dirname(loops), watchDir: watchDirOf(loops, env) };
};

/**
 * The hand-off of the slice NAMED so, and what comes with it: the earlier ones of the same head it
 * replaced, newest first (RISA-3010); the rerun due when its check failed twice, whatever the hand-off
 * says (RISA-3285). A final one, once printed, takes the slice's stack down (RISA-3108), and only then
 * counts as read: no --wait returns on it again.
 */
export function readHandoffOut(topic: string, named: string, env: NodeJS.ProcessEnv): Said {
  const n = sliceIn(named);
  if (!n) return refused(`--handoff takes a slice number, not ${named || "nothing"}`);
  const { main, watchDir } = placesOf(env);
  const h = readHandoff(main, topic, n);
  if (!h) return { out: "", err: `watch: ${topic}-${n} has no hand-off\n`, exit: 1 };
  const final = h.final === true;
  let out = `hand-off of ${topic}-${n}${final ? "" : " (not final: its last turn)"}\nat: ${h.at ?? "?"}\nhead: ${h.head ?? "?"}\n\n${String(h.text ?? "").trimEnd()}\n`;
  for (const e of Array.isArray(h.earlier) ? h.earlier : [])
    out += `\nearlier hand-off (${e?.at ?? "?"})\n\n${String(e?.text ?? "").trimEnd()}\n`;
  const due = rerunDuePath(main, topic, n, env);
  if (existsSync(due) && !redoModel(main, topic, n, env)) {
    const starts = readFileSync(due, "utf8").split("\n").filter(Boolean).join(", ");
    out += `\nthe check failed twice (${starts}): run ${toolCmd.prd} slice ${topic} ${n} --redo check-failed-twice\n`;
  }
  if (!final) return { out, err: "", exit: 0 };
  const release = (): Said => {
    const { said, failed } = stackDownAtHandoff(main, topic, n);
    if (h.at) writeState(watchDir, topic, stateAfterRead(readState(watchDir, topic), n, String(h.at)));
    const line = said ? `\n${said}\n` : "";
    return { out: failed ? "" : line, err: failed ? line : "", exit: 0 };
  };
  return { out, err: "", exit: 0, after: release };
}

/**
 * Mark WHAT was done about the slice NAMED so. A slice is restarted once: a second `restarted` is refused
 * (exit 1). UNTIL: a `left` mark's recheck time; ASK: an `asked` one's id.
 */
export function markSlice(
  topic: string,
  [named, what]: (string | undefined)[],
  { until, ask, note }: { until?: string; ask?: string; note?: string },
  env: NodeJS.ProcessEnv,
  now = Date.now(),
): Said {
  const n = sliceIn(named);
  if (!n) return refused(`--mark takes a slice number, not ${named ?? "nothing"}`);
  if (!what || !MARKS.includes(what))
    return refused(`--mark takes ${MARKS.join(", ")}, not ${what ?? "nothing"}`);
  const left = what === "left";
  if (left && until && !parseUntil(until, now)) return refused(`--until ${until}: not a time`);
  if (ask && !/^[aq]\d+$/.test(ask)) return refused(`--ask ${ask}: not an ask id`);
  const { watchDir } = placesOf(env);
  const before = what === "restarted" && readMarks(watchDir, topic)[n]?.find((m) => m.mark === "restarted");
  if (before)
    return {
      out: "",
      err: `watch: ${topic}-${n} was restarted once already (${before.at}): a second restart is refused; leave it or ask\n`,
      exit: 1,
    };
  const recheck = left ? (parseUntil(until, now) ?? iso(now + settingsFrom(env).leftMin * MIN)) : null;
  writeMark(watchDir, topic, {
    slice: n,
    mark: what,
    at: iso(now),
    until: recheck,
    ask: what === "asked" ? (ask ?? null) : null,
    note: note ?? null,
  });
  return { out: `${topic}-${n}: ${what}${recheck ? ` until ${recheck}` : ""}\n`, err: "", exit: 0 };
}
