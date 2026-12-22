#!/usr/bin/env node
// A headless slice's hand-off writer (RISA-912): its Stop hook (launch-facts.ts ownStop
// adds it for kind `slice`). At the end of each turn it writes the turn's last message to
// the slice's hand-off file, which the orchestrator's watch wakes on:
//
//   <main checkout>/.loops/.handoffs/<topic>/<n>.json
//     { at, head, sessionId, text, final }
//   at         when the turn ended (ISO)
//   head       the worktree's HEAD (`git -C <cwd> rev-parse HEAD`), or null
//   text       the turn's last assistant message
//   final      whether it is the slice's hand-off: one of its first five non-blank
//              lines is `Hand-off: slice <n>`, a note after it allowed (isFinal)
//
// It acts only for the record of RISA_SESSION_NAME in RISA_SESSIONS_DIR when that is a
// headless slice (`slice-<topic>-<n>`) whose `sessionId` is the input's `session_id`. A
// non-final turn never overwrites a final hand-off newer than the slice's last commit.
// A final turn that replaces a final hand-off with the same `head` keeps the earlier one's
// `{ at, text }` in `earlier`, newest first, at most three (RISA-3010: a later "nothing
// changed since my hand-off" no longer hides the real one). The file is written
// atomically (a temp file, then rename). It never fails the hook: any error exits 0, said on stderr.
//
// A subagent slice (RISA-1352: one the orchestrator runs with its Agent tool) has no
// Stop hook of its own: its end is the orchestrator's SubagentStop, which the
// orchestrator's context hook hands to runSubagentHandoff. A background agent's
// SubagentStop also fires on each interim stop (a turn ended to wait on its own
// background work), and the stops of every other subagent: a stall skeptic's or a
// helper's brief names the slice's worktree too. The agent's slice comes from its
// run (providers' door; subagentSlice: the generated prompt, a hand-written one naming `slice <n>
// of the <topic> PRD` or its worktree, or the brief file it points at and the agent
// reads), else from its report's own `Hand-off: slice <n>` line when its prompt names the
// topic (handoffSlice; RISA-3186). Its report (reportOf) is its SubagentHandback call's
// `message` when that ended the run (`via: "handback"`), else the input's
// `last_assistant_message`, else its last assistant text (`via: "text"`).
// One rule marks it `final` (RISA-1484): the report carries its own hand-off line
// (isFinal), and a text report has no background work still out (`waiting`: a
// background command, a Monitor or an async agent with no task notification yet;
// RISA-1411). No commit, check result or SubagentHandback makes a report final without it:
// a skeptic's verdict, a helper's audit, a proposal or an interim stop is none.
// A non-final report is written only for the slice's own agent (ownSlice: the slice
// prompt or `prompt slice <topic> <n>`, never a worktree alone), and never over a final
// hand-off newer than the slice's last commit, as for a headless slice.
// `head` is the slice worktree's (<main>/.loops/<topic>-<n>), `sessionId` the agent's id,
// `firstFinalAt` the `at` of the slice's first final hand-off, kept by later writes
// (RISA-2666: the watch counts a mark after it as an act on a hand-off).
//
//   node slice-handoff.ts      the hook (stdin: the Stop hook's input)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { adapterFor, hookInput } from "../providers/door.ts";
import type { AgentRun } from "../providers/door.ts";
import { readRecord } from "./sessions.ts";
import { readName, topicOfName } from "../roles/door.ts";

/** How many non-blank lines isFinal reads for the hand-off line (RISA-2464). */
const HEADER_LINES = 5;

/** TEXT's first five non-blank lines, as headerLine reads them. Pure. */
const headerLines = (text: string) =>
  text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(0, HEADER_LINES)
    .map(headerLine);

/** The number in a header LINE that is a hand-off line (`hand-off: slice <n>`), or null. Pure. */
const lineSlice = (line: string) => {
  const m = /^hand-off: slice (\d+)(?:$|[^\w.-])/.exec(line);
  return m ? m[1] : null;
};

/**
 * Whether TEXT is slice N's final hand-off: a line `Hand-off: slice <n>` (heading marks,
 * bold, case and trailing punctuation aside) among its first five non-blank lines, so a
 * short preamble before it still counts (RISA-2464). A note after the number counts too
 * (`Hand-off: slice 6 (CI fix)`, a fix round's; RISA-3389), not more of a number or name
 * (`slice 22`, `slice 2-1`). Pure.
 */
export function isFinal(text: unknown, n: number | string) {
  if (typeof text !== "string") return false;
  const want = String(n).trim();
  return headerLines(text).some((l) => lineSlice(l) === want);
}

/**
 * The slice number TEXT's own hand-off line names (the first `Hand-off: slice <n>` among
 * its first five non-blank lines, as isFinal reads them), or null (RISA-3186). Pure.
 */
export function handoffSlice(text: unknown) {
  if (typeof text !== "string") return null;
  for (const l of headerLines(text)) {
    const n = lineSlice(l);
    if (n !== null) return Number(n);
  }
  return null;
}

/** LINE without its heading marks, bold and trailing punctuation, lower-cased. Pure. */
const headerLine = (line: string) =>
  line
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^(\*\*|__)(.*)\1$/, "$2")
    .trim()
    .replace(/[.!:;,]+$/, "")
    .trim()
    .toLowerCase();

/** Slice N's hand-off file in the main checkout MAINDIR. Pure. */
export const handoffPath = (mainDir: string, topic: string, n: number | string) =>
  join(mainDir, ".loops", ".handoffs", topic, `${n}.json`);

/** Slice N's hand-off, parsed, or null when there is none or it can't be read (which says so on stderr). */
export function readHandoff(mainDir: string, topic: string, n: number | string): any {
  const file = handoffPath(mainDir, topic, n);
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    if ((e as any)?.code !== "ENOENT")
      console.error(`slice-handoff: can't read ${file}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The topic and number of a slice record NAME (`slice-<topic>-<n>`), or null. Pure. */
export function sliceOfName(name: string, record: any = null) {
  const slice = readName(name);
  if (slice?.kind !== "slice") return null;
  return {
    topic: typeof record?.topic === "string" && record.topic ? record.topic : slice.topic,
    n: slice.n as number,
  };
}

/**
 * The slice number of topic TOPIC a subagent's RUN is the agent of, or
 * null: its first user message is the slice prompt (`You are the agent for slice <n> of
 * the "<topic>" PRD`, `Your worktree is …/.loops/<topic>-<n>`) or names it (`prompt slice
 * <topic> <n>`; a hand-written `agent for slice <n> of the <topic> PRD (worktree
 * …/.loops/<topic>-<n>)`, RISA-1352's m223). A first message that only points at a brief
 * file (`Your full brief is in the file /tmp/x.txt`, RISA-1352's m281) is matched by the
 * agent's Read of that file: its result holds the slice prompt. Pure.
 */
export function subagentSlice(run: AgentRun, topic: string) {
  return promptSlice(run, topic, true);
}

/**
 * The slice number of topic TOPIC whose own agent a subagent's RUN is,
 * or null: as subagentSlice, but by the slice prompt or `prompt slice <topic> <n>` only,
 * never by a worktree alone, which a skeptic's or a helper's brief names too (RISA-1484).
 * Pure.
 */
export function ownSlice(run: AgentRun, topic: string) {
  return promptSlice(run, topic, false);
}

/** TOPIC escaped for a RegExp. Pure. */
const escaped = (topic: string) => topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** subagentSlice (WORKTREE) or ownSlice (not). Pure. */
function promptSlice({ prompt, briefs }: AgentRun, topic: string, worktree: boolean) {
  if (!prompt || !topic) return null;
  const t = escaped(topic);
  const res = [
    new RegExp(`agent for slice (\\d+) of the "?${t}"? PRD`),
    ...(worktree ? [new RegExp(`[Ww]orktree(?: is|:)? \\S*/\\.loops/${t}-(\\d+)\\b`)] : []),
    new RegExp(`\\bprompt slice ${t} (\\d+)\\b`),
  ];
  for (const said of [prompt, ...briefs])
    for (const re of res) {
      const m = re.exec(said);
      if (m) return Number(m[1]);
    }
  return null;
}

/**
 * A subagent's report from its RUN, or null: the message it handed back when that ended the run
 * (`via: "handback"`), else LAST (the hook's last_assistant_message) or its last text (`via:
 * "text"`). Pure.
 */
export function reportOf(
  { handedBack, lastText }: AgentRun,
  last: unknown = "",
): { text: string; via: "handback" | "text" } | null {
  if (handedBack !== null) return { text: handedBack, via: "handback" };
  if (typeof last === "string" && last.trim()) return { text: last, via: "text" };
  return lastText === null ? null : { text: lastText, via: "text" };
}

/** Writes BODY to FILE atomically (a temp file, then rename). */
function writeAtomic(file: string, body: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * The orchestrator's SubagentStop (RISA-1352): writes a subagent slice's hand-off file,
 * final, from its own transcript. INPUT: the hook's input, parsed; RECORD: the calling
 * session's record (an orchestrator: kind `prd`), NAME its name. Returns the file written,
 * or null (not a SubagentStop, not an orchestrator, not a slice's agent, no report).
 */
export function runSubagentHandoff(
  input: any,
  record: any,
  name: string,
  sessions: string,
  now = Date.now(),
) {
  if (!input || typeof input !== "object" || input.hook_event_name !== "SubagentStop") return null;
  if (!record || record.kind !== "prd") return null;
  const topic = typeof record.topic === "string" && record.topic ? record.topic : topicOfName(name, "prd");
  const agent = typeof input.agent_id === "string" ? input.agent_id.replace(/^agent-/, "") : "";
  if (!topic || !/^[\w-]+$/.test(agent)) return null;
  const { wrote } = adapterFor(record);
  const transcript = wrote.agentLog(hookInput(input) as NonNullable<ReturnType<typeof hookInput>>);
  if (!transcript) return null;
  let run: AgentRun;
  try {
    run = wrote.agentRun(transcript);
  } catch (e) {
    if ((e as any)?.code !== "ENOENT")
      console.error(`slice-handoff: can't read ${transcript}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  const report = reportOf(run, input.last_assistant_message);
  if (!report) return null;
  // RISA-3186: a hand-written prompt the regexes miss still names the topic; its report's
  // own hand-off line names the slice.
  const t = escaped(topic);
  const n =
    subagentSlice(run, topic) ??
    (new RegExp(`\\.loops/${t}-\\d|"${t}" PRD`).test(run.prompt) ? handoffSlice(report.text) : null);
  if (n === null) return null;
  const mainDir = dirname(dirname(sessions));
  const tree = join(mainDir, ".loops", `${topic}-${n}`);
  const file = handoffPath(mainDir, topic, n);
  // RISA-1484: only the report's own hand-off line makes it final.
  const final = isFinal(report.text, n) && (report.via === "handback" || run.waiting.length === 0);
  // A non-final report is the slice's own agent's last turn, never a skeptic's or a helper's.
  if (!final && (ownSlice(run, topic) !== n || !staleFinal(mainDir, topic, n, tree))) return null;
  const at = new Date(now).toISOString();
  const old = readHandoff(mainDir, topic, n);
  const head = git(tree, ["rev-parse", "HEAD"]);
  // When the slice first handed off, kept across later stops: a watch mark after it is an
  // act on a hand-off, one before it isn't (RISA-2666).
  const firstFinalAt =
    (typeof old?.firstFinalAt === "string" && old.firstFinalAt) ||
    (old?.final === true && typeof old.at === "string" ? old.at : null) ||
    (final ? at : null);
  writeAtomic(file, {
    at,
    head,
    sessionId: agent,
    text: report.text,
    final,
    via: report.via,
    ...(firstFinalAt ? { firstFinalAt } : {}),
    ...earlierOf(old, final, head),
  });
  return file;
}

/** How many earlier hand-offs of the same head a hand-off file keeps (RISA-3010). */
const EARLIER = 3;

/**
 * The `earlier` key a final hand-off with HEAD keeps from the hand-off OLD it replaces
 * (RISA-3010): OLD's `{ at, text }` and its own `earlier`, newest first, at most three,
 * when both are final with the same head; else none. Pure.
 */
function earlierOf(old: any, final: boolean, head: string | null) {
  if (!final || old?.final !== true || !head || old.head !== head) return {};
  const kept = Array.isArray(old.earlier) ? old.earlier : [];
  return { earlier: [{ at: old.at ?? null, text: old.text ?? "" }, ...kept].slice(0, EARLIER) };
}

/** Whether slice N has no final hand-off newer than TREE's last commit (a non-final may write). */
function staleFinal(mainDir: string, topic: string, n: number | string, tree: string) {
  const old = readHandoff(mainDir, topic, n);
  if (old?.final !== true) return true;
  const committed = Number(git(tree, ["log", "-1", "--format=%ct", "HEAD"])) * 1000;
  const at = Date.parse(String(old.at));
  return Number.isFinite(committed) && at < committed;
}

const git = (cwd: string, args: string[]): string | null => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // fallback: a folder git can't read (no repo, no commit) has no head
    return null;
  }
};

/**
 * The hook: writes the hand-off file for this Stop input, when it is the recorded
 * headless slice's own. Returns the file written, or null. Throws on unreadable input.
 */
export function runHandoffHook(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
): string | null {
  const name = env.RISA_SESSION_NAME;
  const sessions = env.RISA_SESSIONS_DIR;
  if (!name || !sessions) return null;
  const record: any = readRecord(sessions, name);
  if (!record || record.kind !== "slice" || (record.headless !== true && record.headless !== "true"))
    return null;
  const slice = sliceOfName(name, record);
  if (!slice) return null;
  const input = JSON.parse(raw);
  if (!input || typeof input !== "object") return null;
  const sessionId = typeof input.session_id === "string" ? input.session_id : "";
  if (!sessionId || sessionId !== record.sessionId) return null;
  const text = typeof input.last_assistant_message === "string" ? input.last_assistant_message : "";
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const final = isFinal(text, slice.n);
  const mainDir = dirname(dirname(sessions));
  const file = handoffPath(mainDir, slice.topic, slice.n);
  if (!final && !staleFinal(mainDir, slice.topic, slice.n, cwd)) return null;
  const head = git(cwd, ["rev-parse", "HEAD"]);
  const body = {
    at: new Date(now).toISOString(),
    head,
    sessionId,
    text,
    final,
    ...earlierOf(readHandoff(mainDir, slice.topic, slice.n), final, head),
  };
  writeAtomic(file, body);
  return file;
}

if (isMain(import.meta.url)) {
  // The hook can never hurt a session: exit 0 on any error.
  try {
    runHandoffHook(readFileSync(0, "utf8"));
  } catch (e) {
    console.error(`slice-handoff: the hook failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  process.exit(0);
}
