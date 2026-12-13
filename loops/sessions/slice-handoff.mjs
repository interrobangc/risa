#!/usr/bin/env node
// A headless slice's hand-off writer (RISA-912): its Stop hook (headless.mjs settingsFor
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
// transcript (subagentSlice: the generated prompt, a hand-written one naming `slice <n>
// of the <topic> PRD` or its worktree, or the brief file it points at and the agent
// reads), else from its report's own `Hand-off: slice <n>` line when its prompt names the
// topic (handoffSlice; RISA-3186). Its report (reportOf) is its SubagentHandback call's
// `message` when that ended the run (`via: "handback"`), else the input's
// `last_assistant_message`, else its last assistant text (`via: "text"`).
// One rule marks it `final` (RISA-1484): the report carries its own hand-off line
// (isFinal), and a text report has no background work still out (backgroundOut: a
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
//   node slice-handoff.mjs     the hook (stdin: the Stop hook's input)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { readRecord } from "./sessions.mjs";

/** How many non-blank lines isFinal reads for the hand-off line (RISA-2464). */
const HEADER_LINES = 5;

/** TEXT's first five non-blank lines, as headerLine reads them. Pure. */
const headerLines = (/** @type {string} */ text) =>
  text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .slice(0, HEADER_LINES)
    .map(headerLine);

/** The number in a header LINE that is a hand-off line (`hand-off: slice <n>`), or null. Pure. */
const lineSlice = (/** @type {string} */ line) => {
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
export function isFinal(/** @type {unknown} */ text, /** @type {number | string} */ n) {
  if (typeof text !== "string") return false;
  const want = String(n).trim();
  return headerLines(text).some((l) => lineSlice(l) === want);
}

/**
 * The slice number TEXT's own hand-off line names (the first `Hand-off: slice <n>` among
 * its first five non-blank lines, as isFinal reads them), or null (RISA-3186). Pure.
 */
export function handoffSlice(/** @type {unknown} */ text) {
  if (typeof text !== "string") return null;
  for (const l of headerLines(text)) {
    const n = lineSlice(l);
    if (n !== null) return Number(n);
  }
  return null;
}

/** LINE without its heading marks, bold and trailing punctuation, lower-cased. Pure. */
const headerLine = (/** @type {string} */ line) =>
  line
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^(\*\*|__)(.*)\1$/, "$2")
    .trim()
    .replace(/[.!:;,]+$/, "")
    .trim()
    .toLowerCase();

/** Slice N's hand-off file in the main checkout MAINDIR. Pure. */
export const handoffPath = (
  /** @type {string} */ mainDir,
  /** @type {string} */ topic,
  /** @type {number | string} */ n,
) => join(mainDir, ".loops", ".handoffs", topic, `${n}.json`);

/** Slice N's hand-off, parsed, or null when there is none or it can't be read (which says so on stderr). */
export function readHandoff(
  /** @type {string} */ mainDir,
  /** @type {string} */ topic,
  /** @type {number | string} */ n,
) {
  const file = handoffPath(mainDir, topic, n);
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    if (/** @type {any} */ (e)?.code !== "ENOENT")
      console.error(`slice-handoff: can't read ${file}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The topic and number of a slice record NAME (`slice-<topic>-<n>`), or null. Pure. */
export function sliceOfName(/** @type {string} */ name, /** @type {any} */ record = null) {
  const m = /^slice-(.+)-(\d+)$/.exec(name);
  if (!m) return null;
  return { topic: typeof record?.topic === "string" && record.topic ? record.topic : m[1], n: Number(m[2]) };
}

/** The text of a transcript entry's content: a string, or its text blocks joined. Pure. */
const textOf = (/** @type {unknown} */ content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((b) => b && b.type === "text" && typeof b.text === "string")
          .map((b) => b.text)
          .join("\n")
      : "";

/**
 * A subagent transcript's (JSONL TEXT) entries, unreadable lines and the API request
 * records (`api-request…`: copies of messages sent, not new ones) skipped. Pure.
 */
const entriesOf = (/** @type {string} */ text) =>
  text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const v = JSON.parse(line);
      return v && typeof v === "object" && !String(v.type ?? "").startsWith("api-request") ? [v] : [];
    } catch {
      // fallback: a torn or foreign transcript line is skipped
      return [];
    }
  });

/**
 * The slice number of topic TOPIC a subagent transcript (JSONL TEXT) is the agent of, or
 * null: its first user message is the slice prompt (`You are the agent for slice <n> of
 * the "<topic>" PRD`, `Your worktree is …/.loops/<topic>-<n>`) or names it (`prompt slice
 * <topic> <n>`; a hand-written `agent for slice <n> of the <topic> PRD (worktree
 * …/.loops/<topic>-<n>)`, RISA-1352's m223). A first message that only points at a brief
 * file (`Your full brief is in the file /tmp/x.txt`, RISA-1352's m281) is matched by the
 * agent's Read of that file: its result holds the slice prompt. Pure.
 */
export function subagentSlice(/** @type {string} */ text, /** @type {string} */ topic) {
  return promptSlice(text, topic, true);
}

/**
 * The slice number of topic TOPIC whose own agent a subagent transcript (JSONL TEXT) is,
 * or null: as subagentSlice, but by the slice prompt or `prompt slice <topic> <n>` only,
 * never by a worktree alone, which a skeptic's or a helper's brief names too (RISA-1484).
 * Pure.
 */
export function ownSlice(/** @type {string} */ text, /** @type {string} */ topic) {
  return promptSlice(text, topic, false);
}

/** The first user message of a subagent transcript's ENTRIES, as text. Pure. */
const firstPrompt = (/** @type {any[]} */ entries) =>
  textOf(entries.find((e) => e.type === "user" || e.message?.role === "user")?.message?.content);

/** TOPIC escaped for a RegExp. Pure. */
const escaped = (/** @type {string} */ topic) => topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** subagentSlice (WORKTREE) or ownSlice (not). Pure. */
function promptSlice(
  /** @type {string} */ text,
  /** @type {string} */ topic,
  /** @type {boolean} */ worktree,
) {
  const entries = entriesOf(text);
  const prompt = firstPrompt(entries);
  if (!prompt || !topic) return null;
  const t = escaped(topic);
  const res = [
    new RegExp(`agent for slice (\\d+) of the "?${t}"? PRD`),
    ...(worktree ? [new RegExp(`[Ww]orktree(?: is|:)? \\S*/\\.loops/${t}-(\\d+)\\b`)] : []),
    new RegExp(`\\bprompt slice ${t} (\\d+)\\b`),
  ];
  const match = (/** @type {string} */ s) => {
    for (const re of res) {
      const m = re.exec(s);
      if (m) return Number(m[1]);
    }
    return null;
  };
  return match(prompt) ?? briefSlice(entries, prompt, match);
}

/**
 * The slice the brief file a subagent's PROMPT points at names (MATCH), from the result
 * of the agent's first Read of a path the prompt names, or null. Pure.
 */
function briefSlice(
  /** @type {any[]} */ entries,
  /** @type {string} */ prompt,
  /** @type {(s: string) => number | null} */ match,
) {
  /** @type {Set<string>} */
  const reads = new Set();
  for (const e of entries) {
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.message?.role === "assistant") {
      for (const b of blocks) {
        const path = b?.type === "tool_use" && b.name === "Read" ? b.input?.file_path : null;
        if (typeof path === "string" && path && prompt.includes(path) && typeof b.id === "string")
          reads.add(b.id);
      }
      continue;
    }
    for (const b of blocks)
      if (b?.type === "tool_result" && reads.has(b.tool_use_id)) {
        const n = match(resultText(b));
        if (n !== null) return n;
      }
  }
  return null;
}

/**
 * A subagent's report from its transcript (JSONL TEXT), or null: the `message` of its
 * SubagentHandback call when that ended the run, no assistant work after it (`via:
 * "handback"`; one followed by more work, a resumed agent's, is stale), else LAST (the
 * hook's last_assistant_message) or its last assistant text (`via: "text"`). Pure.
 */
export function reportOf(/** @type {string} */ text, /** @type {unknown} */ last = "") {
  const assistant = entriesOf(text).filter((e) => e.message?.role === "assistant");
  const blocksOf = (/** @type {any} */ e) => (Array.isArray(e.message.content) ? e.message.content : []);
  for (let i = assistant.length - 1; i >= 0; i--) {
    const call = [...blocksOf(assistant[i])]
      .reverse()
      .find(
        (b) =>
          b?.type === "tool_use" && b.name === "SubagentHandback" && typeof b.input?.message === "string",
      );
    if (!call) continue;
    const after = assistant
      .slice(i + 1)
      .some(
        (e) => textOf(e.message.content).trim() !== "" || blocksOf(e).some((b) => b?.type === "tool_use"),
      );
    if (!after) return { text: call.input.message, via: "handback" };
    break;
  }
  if (typeof last === "string" && last.trim()) return { text: last, via: "text" };
  for (const e of [...assistant].reverse()) {
    const t = textOf(e.message.content);
    if (t.trim()) return { text: t, via: "text" };
  }
  return null;
}

/** A tool result's text: a string, or its text blocks joined. Pure. */
const resultText = (/** @type {any} */ b) => textOf(b?.content);

/** The background task a tool result's text starts, or null. Pure. */
const startedTask = (/** @type {string} */ t) =>
  /^Command running in background with ID: ([\w-]+)/.exec(t)?.[1] ??
  /^Command was moved to the background \(ID: ([\w-]+)\)/.exec(t)?.[1] ??
  /^Monitor started \(task ([\w-]+)/.exec(t)?.[1] ??
  /^Async agent launched[\s\S]*?\bagentId: ([\w-]+)/.exec(t)?.[1] ??
  null;

/**
 * The background work a subagent transcript (JSONL TEXT) still has out at its end (RISA-1411):
 * the ids of each background command, Monitor or async agent a tool result started (`Command
 * running in background with ID: …`, `… moved to the background (ID: …)`, `Monitor started
 * (task …`, `Async agent launched … agentId: …`) with no task notification since that ends
 * it (`<task-id>…</task-id>` with a `<status>`, in a user message or a queued command's
 * attachment) and no TaskStop of it. Pure.
 */
export function backgroundOut(/** @type {string} */ text) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const e of entriesOf(text)) {
    const role = e.message?.role ?? (e.type === "attachment" ? "user" : e.type);
    const content = e.message?.content;
    const blocks = Array.isArray(content) ? content : [];
    if (role === "assistant") {
      for (const b of blocks)
        if (b?.type === "tool_use" && b.name === "TaskStop") {
          const id = b.input?.task_id ?? b.input?.shell_id;
          if (typeof id === "string") out.delete(id);
        }
      continue;
    }
    if (role !== "user") continue;
    for (const b of blocks)
      if (b?.type === "tool_result") {
        const id = startedTask(resultText(b));
        if (id) out.add(id);
      }
    // A notification: a user message of its own (a string or text blocks), never a tool
    // result, or a queued command's attachment.
    const said =
      typeof e.attachment?.prompt === "string"
        ? e.attachment.prompt
        : typeof content === "string"
          ? content
          : textOf(blocks);
    for (const m of said.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
      const id = /<task-id>([\w-]+)<\/task-id>/.exec(m[1])?.[1];
      const status = /<status>\s*([\w-]+)\s*<\/status>/.exec(m[1])?.[1];
      if (id && status && status !== "running") out.delete(id);
    }
  }
  return [...out];
}

/** Writes BODY to FILE atomically (a temp file, then rename). */
function writeAtomic(/** @type {string} */ file, /** @type {unknown} */ body) {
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
  /** @type {any} */ input,
  /** @type {any} */ record,
  /** @type {string} */ name,
  /** @type {string} */ sessions,
  now = Date.now(),
) {
  if (!input || typeof input !== "object" || input.hook_event_name !== "SubagentStop") return null;
  if (!record || record.kind !== "prd") return null;
  const topic =
    typeof record.topic === "string" && record.topic ? record.topic : /^prd-(.+)$/.exec(name)?.[1];
  const agent = typeof input.agent_id === "string" ? input.agent_id.replace(/^agent-/, "") : "";
  if (!topic || !/^[\w-]+$/.test(agent)) return null;
  const transcript =
    typeof input.agent_transcript_path === "string" && input.agent_transcript_path
      ? input.agent_transcript_path
      : typeof input.transcript_path === "string"
        ? join(input.transcript_path.replace(/\.jsonl$/, ""), "subagents", `agent-${agent}.jsonl`)
        : null;
  if (!transcript) return null;
  let text;
  try {
    text = readFileSync(transcript, "utf8");
  } catch (e) {
    if (/** @type {any} */ (e)?.code !== "ENOENT")
      console.error(`slice-handoff: can't read ${transcript}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  const report = reportOf(text, input.last_assistant_message);
  if (!report) return null;
  // RISA-3186: a hand-written prompt the regexes miss still names the topic; its report's
  // own hand-off line names the slice.
  const t = escaped(topic);
  const n =
    subagentSlice(text, topic) ??
    (new RegExp(`\\.loops/${t}-\\d|"${t}" PRD`).test(firstPrompt(entriesOf(text)))
      ? handoffSlice(report.text)
      : null);
  if (n === null) return null;
  const mainDir = dirname(dirname(sessions));
  const tree = join(mainDir, ".loops", `${topic}-${n}`);
  const file = handoffPath(mainDir, topic, n);
  // RISA-1484: only the report's own hand-off line makes it final.
  const final = isFinal(report.text, n) && (report.via === "handback" || backgroundOut(text).length === 0);
  // A non-final report is the slice's own agent's last turn, never a skeptic's or a helper's.
  if (!final && (ownSlice(text, topic) !== n || !staleFinal(mainDir, topic, n, tree))) return null;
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
function earlierOf(/** @type {any} */ old, /** @type {boolean} */ final, /** @type {string | null} */ head) {
  if (!final || old?.final !== true || !head || old.head !== head) return {};
  const kept = Array.isArray(old.earlier) ? old.earlier : [];
  return { earlier: [{ at: old.at ?? null, text: old.text ?? "" }, ...kept].slice(0, EARLIER) };
}

/** Whether slice N has no final hand-off newer than TREE's last commit (a non-final may write). */
function staleFinal(
  /** @type {string} */ mainDir,
  /** @type {string} */ topic,
  /** @type {number | string} */ n,
  /** @type {string} */ tree,
) {
  const old = readHandoff(mainDir, topic, n);
  if (old?.final !== true) return true;
  const committed = Number(git(tree, ["log", "-1", "--format=%ct", "HEAD"])) * 1000;
  const at = Date.parse(String(old.at));
  return Number.isFinite(committed) && at < committed;
}

const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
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
export function runHandoffHook(/** @type {string} */ raw, env = process.env, now = Date.now()) {
  const name = env.RISA_SESSION_NAME;
  const sessions = env.RISA_SESSIONS_DIR;
  if (!name || !sessions) return null;
  const record = /** @type {any} */ (readRecord(sessions, name));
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
