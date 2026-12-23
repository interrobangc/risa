// A slice's hand-off, written (RISA-912). A headless slice's own Stop hook does it (launch-facts.ts
// ownStop adds it for kind `slice`). At the end of each turn it writes the turn's last message to
// the slice's hand-off file, which the orchestrator's watch wakes on:
//
//   <main checkout>/.loops/.handoffs/<topic>/<n>.json
//     { at, head, sessionId, text, final }
//   at         when the turn ended (ISO)
//   head       the worktree's HEAD (`git -C <cwd> rev-parse HEAD`), or null
//   text       the turn's last assistant message
//   final      whether it is the slice's hand-off: one of its first five non-blank
//              lines is `Hand-off: slice <n>`, a note after it allowed (handoff.ts isFinal)
//
// It acts only for a headless slice's own event (`slice-<topic>-<n>`; sessions' hookSession, by its
// conversation). A non-final turn never overwrites a final hand-off newer than the slice's last commit.
// A final turn that replaces a final hand-off with the same `head` keeps the earlier one's
// `{ at, text }` in `earlier`, newest first, at most three (RISA-3010: a later "nothing
// changed since my hand-off" no longer hides the real one). The file is written
// atomically (a temp file, then rename). It never fails the hook: any error exits 0, said on stderr.
//
// A subagent slice (RISA-1352: one the orchestrator runs with its Agent tool) has no
// Stop hook of its own: its end is the orchestrator's SubagentStop, which the
// orchestrator's context hook hands to `handoff-hook.ts subagent` (runSubagentHandoff). A background agent's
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
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { adapterFor, hookInput } from "../providers/door.ts";
import type { AgentRun } from "../providers/door.ts";
import { namesTopic, sliceOfPrompt, topicOfName } from "../roles/door.ts";
import { hookSession } from "../sessions/door.ts";
import { handoffPath, handoffSlice, isFinal, readHandoff, sliceOfName } from "./handoff.ts";
import { markWriter, unmarkWriter } from "./handoff-writer.ts";
import { sliceWorktree } from "./slice-name.ts";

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

/** subagentSlice (WORKTREE) or ownSlice (not): agent roles tells whose prompt a text is. Pure. */
function promptSlice({ prompt, briefs }: AgentRun, topic: string, worktree: boolean) {
  if (!prompt || !topic) return null;
  for (const said of [prompt, ...briefs]) {
    const n = sliceOfPrompt(said, topic, worktree);
    if (n !== null) return n;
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
 * final, from its own transcript. RAW: the event, which must be the recorded
 * orchestrator's, by its process. Returns the file written, or null (not a SubagentStop,
 * not an orchestrator, not a slice's agent, no report). Throws on unreadable input.
 */
export function runSubagentHandoff(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
): string | null {
  const stop = subagentStop(raw, env);
  return stop && writeStop(stop, now);
}

/** A hand-off written this long after its writer's start came after its hook had stopped waiting (context.ts). */
const LATE_MS = 5000;

/** What a late writer finds when its hand-off is no longer the slice's newest word. */
class Overtaken extends Error {}

/**
 * The same as a process of its own, started at STARTED, whose hook may stop waiting for it: marked while it
 * writes (handoff-writer.ts), and writing nothing over what came after its start.
 */
export function runSubagentWriter(raw: string, env: NodeJS.ProcessEnv, started: number): string | null {
  const stop = subagentStop(raw, env);
  if (!stop) return null;
  const writer = { mainDir: stop.mainDir, topic: stop.topic, agent: stop.event.agent };
  const mark = { pid: process.pid, at: started };
  markWriter(writer, mark);
  try {
    const file = writeStop(stop, started, started);
    const took = Date.now() - started;
    if (file && took > LATE_MS)
      markWriter(writer, { ...mark, said: `written late, after ${Math.round(took / 1000)} s` });
    else unmarkWriter(writer);
    return file;
  } catch (e) {
    markWriter(writer, { ...mark, said: `not written: ${e instanceof Error ? e.message : String(e)}` });
    if (e instanceof Overtaken) return null;
    throw e;
  }
}

/** The stop RAW is of, when it is a subagent's of the recorded orchestrator; else null. */
function subagentStop(raw: string, env: NodeJS.ProcessEnv) {
  const input = JSON.parse(raw);
  const event = hookInput(input);
  if (event?.event !== "SubagentStop") return null;
  const session = hookSession(input, env, "process");
  if (session?.kind !== "prd") return null;
  const topic = session.topic ?? topicOfName(session.name, "prd");
  if (!topic || !/^[\w-]+$/.test(event.agent)) return null;
  return { input, event, session, topic, mainDir: dirname(dirname(session.sessions)) };
}

/**
 * Writes the hand-off of STOP at NOW, or null when it is none. SINCE: throws Overtaken when a hand-off or a
 * commit of the slice is newer than that.
 */
function writeStop(
  { input, event, session, topic, mainDir }: NonNullable<ReturnType<typeof subagentStop>>,
  now: number,
  since?: number,
): string | null {
  const { wrote } = adapterFor(session.record);
  const transcript = wrote.agentLog(event);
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
  const n = subagentSlice(run, topic) ?? (namesTopic(run.prompt, topic) ? handoffSlice(report.text) : null);
  if (n === null) return null;
  const tree = sliceWorktree(mainDir, topic, n);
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
  if (since !== undefined) {
    if (Date.parse(String(old?.at)) > since) throw new Overtaken("a later stop wrote one first");
    if (committedAt(tree) > since) throw new Overtaken("the slice has a newer commit");
  }
  writeAtomic(file, {
    at,
    head,
    sessionId: event.agent,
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
  const committed = committedAt(tree);
  const at = Date.parse(String(old.at));
  return Number.isFinite(committed) && at < committed;
}

/** When TREE's last commit was made (ms); 0 with none. */
const committedAt = (tree: string) => Number(git(tree, ["log", "-1", "--format=%ct", "HEAD"])) * 1000;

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
  const input = JSON.parse(raw);
  const session = hookSession(input, env, "conversation");
  if (session?.kind !== "slice" || !session.headless) return null;
  const slice = sliceOfName(session.name, session.topic);
  if (!slice) return null;
  const event = hookInput(input);
  const text = typeof input.last_assistant_message === "string" ? input.last_assistant_message : "";
  const cwd = event?.cwd || process.cwd();
  const final = isFinal(text, slice.n);
  const mainDir = dirname(dirname(session.sessions));
  const file = handoffPath(mainDir, slice.topic, slice.n);
  if (!final && !staleFinal(mainDir, slice.topic, slice.n, cwd)) return null;
  const head = git(cwd, ["rev-parse", "HEAD"]);
  const body = {
    at: new Date(now).toISOString(),
    head,
    sessionId: event?.sessionId,
    text,
    final,
    ...earlierOf(readHandoff(mainDir, slice.topic, slice.n), final, head),
  };
  writeAtomic(file, body);
  return file;
}
