// What counts as work a quiet session waits on (cut from dispatch-stuck.ts, RISA-5075): a busy command or a
// background one under it, a running job of its topic or of one of its slices. Pure, given what was read.
import { toldOf } from "../messaging/door.ts";
import { runsPrdCommand } from "./dispatch-context.ts";
import type { CommandOf } from "./dispatch-context.ts";
import { jobState, liveWait as live } from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import { topicOfName } from "../roles/door.ts";
import { expands, plainWords, scriptIn, SUBSTITUTES, unquote, withoutComments } from "./shell-text.ts";

const WAIT_CALL =
  /(?:\bprd(?:\.sh)?|\brisa|\bcli\.ts)\s+(?:(?:watch|ask|messages)\b[^;&|]*\s--wait\b|wait\s+any\b)/;
/** A lone `&`, which puts what stands before it in the background: not a redirect's (`2>&1`, `&>`), nor `|&`'s. */
const LONE = /(?<![<>&|])&(?![>&])/.source;
/** What ends a command and lets another follow, a lone `&` (RISA-5391) and a pipe too. */
const NEXT = `(?:&&|\\|[|&]?|;|\\n|${LONE})`;
const WAIT = new RegExp(`${WAIT_CALL.source}(?![^'"]*${NEXT}\\s*[^\\s'"])`);

/**
 * The first command chained after a wait, when it only prints or sets the exit code (`; echo "exit $?"`, `|| true`).
 * Its words are matched whole (the lookahead and its \2), never cut back to a quote inside them.
 */
const TRIVIAL = new RegExp(
  `^((?:[<>]&|&>|[^'"&;|\\n])*)${NEXT}\\s*(?:true|:|exit|echo)(?![\\w-])` +
    `(?=((?:"[^"]*"|'[^']*'|[<>]&|[^'"&;|\\n])*))\\2(?=$|${NEXT}|['"])`,
);

/**
 * A pipe into what only reads or keeps the output: any other command piped to is work beside the wait, one whose own
 * program can run a command (`awk`, `sed`) too.
 */
const READER =
  /(?<!\|)\|&?\s*(?:\/(?:usr\/)?bin\/)?(?:tee|cat|head|tail|grep|jq|sort|uniq|wc|cut|tr|nl|column|fold)(?![\w-])(?:[<>]&|&>|[^&;|\n(])*(?=$|[&;|\n])/g;

/** A group's close with what ends its last command (`; }`, `& }`, `&)`): the `}` is no command (RISA-5390). */
const CLOSE = new RegExp(`(?:;|\\n|${LONE})\\s*(?:\\}(?=\\s*(?:$|[;\\n&|)]|\\d*[<>]))|(?=\\)))`, "g");

/**
 * The shell's own `wait` for the wait just put in the background, straight after it or after a word printed: `$!`, or,
 * when nothing else is in the background (ALONE), bare or `%1`.
 */
const awaited = (alone: boolean) =>
  new RegExp(
    `^((?:[<>]&|&>|[^'"&;|\\n])*)${LONE}\\s*(?:echo(?![\\w-])[^'"&;|\\n]*[;\\n]\\s*)*` +
      `wait(?:\\s+\\$!|${alone ? "\\s+%1|" : "(?!)"})\\s*(?=$|\\)|${NEXT})`,
  );

/** A heredoc's text, QUOTED or not, with what follows its mark on the line kept: it is the wait's input, no command. */
const heredoc = (quoted: boolean) =>
  new RegExp(`<<-?[ ]*${quoted ? `(['"])` : "()"}(\\w+)\\1([^\\n]*)\\n(?:[^\\n]*\\n)*?\\s*\\2(?=\\n|$)`, "g");

/**
 * COMMAND without its heredocs' text and its comments, whatever quotes are in them (RISA-5334). A `#` inside a
 * quoted word is none. A heredoc whose text runs a command counts as one chained there.
 */
const withoutText = (command: string): string =>
  withoutComments(
    command
      .replace(heredoc(true), "$3")
      .replace(heredoc(false), (all, _quote, _mark, rest) => (expands(all) ? `${rest}; $(:)` : rest)),
  ).trimEnd();

/** TAIL, a wait's call and what follows it, without the trivial commands chained after it. */
function withoutTrivial(tail: string): string {
  while (TRIVIAL.test(tail)) tail = tail.replace(TRIVIAL, "$1");
  return tail;
}

/**
 * COMMAND from its wait's call on, without what says nothing (its text, trivial commands), or "" with no wait. It is
 * read with its quoted words plain, so nothing in a question ends it and nothing after one hides (RISA-5333); one
 * that expands a command first is no wait. A wait inside a quoted script (`bash -c '…'`) is read the same way, as
 * the script's own shell reads it (RISA-5362), then what the outer shell expands in it and what follows it, but for
 * the wrapper's own `pwd`.
 */
function waitOf(command: string): string {
  const text = withoutText(command).replace(/\bwait "\$!"/g, "wait $!");
  const plain = plainWords(text);
  const own = plain.search(WAIT_CALL);
  const inner = own < 0 ? scriptIn(text, (script) => !!waitOf(script)) : null;
  if (own < 0 && !(inner && onlyWaits(inner.script))) return "";
  const after = plainWords(inner ? ` ${inner.word}${inner.rest}` : "").replace(/&&\s*pwd\b/, "&& true");
  const tail = inner ? `risa wait any${after}` : plain.slice(own);
  const before = inner
    ? plainWords(text.slice(0, text.length - inner.rest.length - inner.word.length))
    : plain.slice(0, own);
  if (SUBSTITUTES.test(tail)) return "";
  const read = tail.replace(/>\|/g, ">").replace(READER, "").replace(CLOSE, "");
  return withoutTrivial(read.replace(awaited(!new RegExp(LONE).test(before)), "$1"));
}

/**
 * Whether a command only waits (`watch … --wait`, `ask … --wait`, `messages … --wait`, `wait any`), with nothing
 * chained after the wait but what only prints or sets the exit code.
 */
export const onlyWaits = (command: string | null | undefined): boolean =>
  WAIT.test(waitOf((command ?? "").replace(/\\\n/g, " ")));

/**
 * Whether the last turn of the session whose own heartbeat OWN is began and never ended cleanly. Claude Code fires
 * no Stop for a turn that died on a refused login, a limit or the network, so its session would read idle while it
 * can do nothing about it (2026-12-24: four lanes for 81 minutes): the stuck check's to report. No stop known is an
 * open turn. One inside a call is alive.
 */
export const turnOpen = (own: any) =>
  !Object.keys(own.running ?? {}).length &&
  (!own.stoppedAt || Date.parse(own.busyAt ?? "") > Date.parse(own.stoppedAt));

/** The word Claude Code's shell evals, the session's command quoted, with what its wrapper chains after it. */
const EVALED =
  /&&\s*eval ((?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s'"\\;&|<>])+)\s*(?:<\s*\/dev\/null\s*)?&&\s*pwd\b/;

/**
 * The command a process's ARGS run, as the session wrote it: macOS's ps prints a line's end as `\012` (RISA-5333), and
 * Claude Code's shell evals it as one quoted word. Any other process's args keep their quotes.
 */
function commandOf(args: string): string {
  const lines = args.replace(/\\012/g, "\n");
  const word = EVALED.exec(lines)?.[1];
  return word ? unquote(word) : lines;
}

/** A wait as the front door's own process runs it: no shell, so a `;` in its question is only text. */
const OWN_WAIT = /^(?:(?:watch|ask|messages)\b.*\s--wait\b|wait\s+any\b)/;

/** Whether a process command line is a tool or backlog command that isn't only a wait. */
export const busyCommand = (args: string, commandLineArgs: CommandOf) =>
  runsPrdCommand(args, commandLineArgs) &&
  !OWN_WAIT.test(commandLineArgs(args) ?? "") &&
  !onlyWaits(commandOf(args));

/**
 * Whether a process under PID (never PID itself) is busy (busyCommand).
 */
export const busyUnder = (
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
  commandLineArgs: CommandOf,
) => under(pid, table).some((p) => busyCommand(table.get(p)?.args ?? "", commandLineArgs));

/** The processes under PID (never PID itself). */
function under(pid: number, table: Map<number, { ppid: number; args: string }>) {
  const children: Map<number, number[]> = new Map();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const out: number[] = [];
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    todo.push(...(children.get(p) ?? []));
  }
  return out;
}

/** A command line with quotes and backslashes stripped: Claude Code's shell re-quotes it. */
const unquoted = (t: string) =>
  String(t ?? "")
    .replace(/["'\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
/** A background command's match key: unquoted, on one line, its first 60 characters. */
const bare = (t: string) => unquoted(t).slice(0, 60);

/**
 * Whether a background command of session PID's heartbeats BEATS (its own or an agent's;
 * other pids' are stale) still runs (RISA-1641, RISA-2261, RISA-2603): a `background`
 * entry that isn't only a wait (onlyWaits) whose text (on one line, quotes and backslashes
 * stripped, its first 60 characters) a process under PID's args contain. One whose
 * process is gone doesn't count, its notification come or not. Pure.
 */
export function liveBackground(
  beats: any[],
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
) {
  const keys = beats
    .filter((h) => h?.pid === pid)
    .flatMap((h) => Object.values<any>(h.background ?? {}))
    .map((b) => String(b?.command ?? ""))
    .filter((c) => c && !onlyWaits(c))
    .map(bare)
    .filter(Boolean);
  if (!keys.length) return false;
  const args = under(pid, table).map((p) => unquoted(table.get(p)?.args ?? ""));
  return keys.some((k) => args.some((a) => a.includes(k)));
}

/**
 * The sessions with a background command still running (liveBackground): each of SESSIONS
 * (the watched ones) and each live headless `slice-<topic>-<n>` of a watched topic. An
 * unreadable TABLE (null) holds every one. Pure.
 */
export function backgroundSessions(
  watched: { name: string; pid: number; topic?: string }[],
  all: { name: string; pid: number; live?: boolean }[],
  heartbeats: any[],
  table: Map<number, { ppid: number; args: string }> | null,
) {
  const topics = watched.map((s) => s.topic).filter((t): t is string => !!t);
  const slice = (n: string) => topics.includes(topicOfName(n, "slice") ?? "");
  const candidates = [...watched, ...all.filter((s) => s.live && slice(s.name))];
  const out = new Set<string>();
  for (const s of candidates)
    if (
      !table ||
      liveBackground(
        heartbeats.filter((h) => h.session === s.name),
        s.pid,
        table,
      )
    )
      out.add(s.name);
  return out;
}

/**
 * Job records (jobs/door.ts) with their state read: a `waiting` or `running` one whose runner
 * (ALIVE, tests' stand-in for looking) is gone reads `lost` (jobState). A wait (RISA-1708) carries its
 * `watch` (condition and role) and reads `running` while it is live (jobs'
 * `liveWait`), also `lost` between its runner's death and the tick's re-arm; one stamped
 * `watch.stopAsked` is dropped. Pure, given ALIVE.
 */
export const liveJobs = (
  records: JobRecord[],
  alive?: (record: JobRecord) => boolean,
): {
  id: string;
  owner?: string;
  label?: string;
  topic?: string;
  state: string;
  watch?: { condition: string; tell: string; named: boolean };
}[] =>
  records
    .filter((r) => !r.watch?.stopAsked)
    .map((r) => {
      const state = jobState(r, alive?.(r));
      const topic = r.data?.topic;
      return {
        id: String(r.id ?? ""),
        owner: r.owner,
        label: r.label,
        topic: typeof topic === "string" ? topic : undefined,
        state: r.watch && live(r, state) ? "running" : state,
        ...(r.watch
          ? { watch: { condition: r.watch.condition, tell: toldOf(r).tell ?? "", named: !!namedOf(r) } }
          : {}),
      };
    });

/**
 * The two names of a wait by order (RISA-5239), as `job watch` keeps them in RECORD's data: the
 * blocked step and the other work under way. Null without both, an older record's included.
 */
export function namedOf(record: JobRecord): { blocked: string; meanwhile: string } | null {
  const n = record.data?.named as { blocked?: unknown; meanwhile?: unknown } | undefined;
  const [blocked, meanwhile] = [n?.blocked, n?.meanwhile].map((t) => (typeof t === "string" ? t.trim() : ""));
  return blocked && meanwhile ? { blocked, meanwhile } : null;
}

/** How long a wait with no time of its own holds a dead session's reopen, from its declaration. */
export const WAIT_HOLD_MS = 24 * 60 * 60_000;

/**
 * Each topic with a live named wait, for the pick's reopen (RISA-5225), with the line naming the
 * wait: it holds a dead session's reopen while it is inside its own time, a `time:` wait's time, any
 * other WAIT_HOLD_MS from its declaration (a commit that never comes holds no topic for ever). Past
 * that it is `over`: the reopen goes ahead and says the hold ran out (a record with no readable start
 * is over at once). The pick holds only a session that ended itself. A bare wait is left out. Pure.
 */
export function waitHolds(records: JobRecord[], now: number, alive?: (record: JobRecord) => boolean) {
  const out: Record<string, { line: string; over?: boolean }> = {};
  for (const r of records) {
    const named = namedOf(r);
    const topic = r.data?.topic;
    if (!named || typeof topic !== "string" || !r.watch || r.watch.stopAsked) continue;
    if (!live(r, jobState(r, alive?.(r)))) continue;
    const condition = String(r.watch.condition ?? "");
    const at = condition.startsWith("time:") ? Date.parse(condition.slice(5)) : Number.NaN;
    const until = Number.isNaN(at) ? Date.parse(String(r.started ?? "")) + WAIT_HOLD_MS : at;
    const held = now < until;
    if (out[topic] && (!out[topic].over || !held)) continue;
    out[topic] = held
      ? {
          line: `its wait ${r.id} (${condition}) holds it: blocked on ${named.blocked}, with ${named.meanwhile} under way`,
        }
      : { line: `the hold of its wait ${r.id} (${condition}) ran out`, over: true };
  }
  return out;
}

/** One live declared wait of a topic. `over`: past its hold; `timed`: its own time passed, so it has ended. */
export type LaneWait = { id: string; topic: string; line: string; over?: boolean; timed?: boolean };

/**
 * Every live wait of a topic, a bare one too (RISA-5240): to an idle lane a declared wait is a wait, with its two
 * names or without. Only the stuck alarm and a dead session's reopen ask for the names (waitHolds). Pure.
 */
export function laneWaits(
  records: JobRecord[],
  now: number,
  alive?: (record: JobRecord) => boolean,
): LaneWait[] {
  return records.flatMap((r) => {
    const topic = r.data?.topic;
    if (typeof topic !== "string" || !r.watch || !live(r, jobState(r, alive?.(r)))) return [];
    const condition = String(r.watch.condition ?? "");
    const at = condition.startsWith("time:") ? Date.parse(condition.slice(5)) : Number.NaN;
    const timed = !Number.isNaN(at);
    const over = now >= (timed ? at : Date.parse(String(r.started ?? "")) + WAIT_HOLD_MS);
    return [
      {
        id: String(r.id),
        topic,
        line: `its wait ${r.id} (${condition})`,
        ...(over ? { over, ...(timed ? { timed } : {}) } : {}),
      },
    ];
  });
}

/** Whether TOPIC has a live wait by order: one with its two names (RISA-5239). Pure. */
export const namedWait = (topic: string, jobs: ReturnType<typeof liveJobs>) =>
  jobs.some((j) => j.state === "running" && !!j.watch?.named && j.topic === topic);

/**
 * A live wait of orchestrator S's topic that lacks the two names, as the stall's question says it
 * (RISA-5126), or "": it quiets nothing, and whoever reads the question learns why. A planner's
 * stall gets none: the wait is its topic's orchestrator's. Pure.
 */
export const bareWait = (s: { kind?: string; topic?: string }, jobs: ReturnType<typeof liveJobs>) => {
  const topic = s.kind === "plan" ? "" : (s.topic ?? "");
  const j = jobs.find((x) => x.state === "running" && x.watch && !x.watch.named && x.topic === topic);
  return j
    ? `; its wait ${j.id} (${j.watch?.condition}) names no blocked step and other work, so it quiets nothing (declare it again with --blocked and --meanwhile)`
    : "";
};

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A `running` job of session S's topic (RISA-1469), or null: its `topic`, its owner
 * (the session's name, which its slice agents share), its id (named after the topic's
 * worktree, `<topic>[-<n>]-<yyyymmdd>-<hhmmss>-<hex>`) or its label (the topic as a
 * whole word) names it. A wait (one with `watch`) counts by its `topic` alone, whoever
 * declared it: a planner's or the backlog's wait quiets no orchestrator (RISA-1708); and only
 * with its two names (namedOf, RISA-5239): a bare wait is no reason to be quiet. Pure.
 */
export function topicJob(s: { name: string; topic?: string }, jobs: ReturnType<typeof liveJobs>) {
  const topic = s.topic ?? "";
  if (!topic) return null;
  const t = escapeRe(topic);
  const id = new RegExp(`^${t}(?:-\\d+)?-\\d{8}-\\d{6}-[0-9a-f]+$`);
  const label = new RegExp(`(?:^|[^\\w-])${t}(?![\\w-])`);
  return (
    jobs.find(
      (j) =>
        j.state === "running" &&
        (j.watch
          ? j.topic === topic && j.watch.named
          : j.topic === topic || j.owner === s.name || id.test(j.id) || label.test(String(j.label ?? ""))),
    ) ?? null
  );
}

/**
 * A `running` job of one of TOPIC's slices (RISA-1496), or null: its id is named after
 * the slice's worktree (`<topic>-<n>-<yyyymmdd>-<hhmmss>-<hex>`). A wait counts only with its two
 * names (RISA-5239). Pure.
 */
export function sliceJob(topic: string, jobs: ReturnType<typeof liveJobs>) {
  if (!topic) return null;
  const id = new RegExp(`^${escapeRe(topic)}-\\d+-\\d{8}-\\d{6}-[0-9a-f]+$`);
  return jobs.find((j) => j.state === "running" && id.test(j.id) && (!j.watch || j.watch.named)) ?? null;
}
