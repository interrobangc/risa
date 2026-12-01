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
//   final      whether it is the slice's hand-off: its first non-blank line is
//              `Hand-off: slice <n>` (isFinal)
//
// It acts only for the record of RISA_SESSION_NAME in RISA_SESSIONS_DIR when that is a
// headless slice (`slice-<topic>-<n>`) whose `sessionId` is the input's `session_id`. A
// non-final turn never overwrites a final hand-off newer than the slice's last commit.
// The file is written atomically (a temp file, then rename). It never fails the hook:
// any error exits 0.
//
// A subagent slice (RISA-1352: one the orchestrator runs with its Agent tool) has no
// Stop hook of its own: its end is the orchestrator's SubagentStop, which the
// orchestrator's context hook hands to runSubagentHandoff. That writes the same file,
// `final` true, when the agent's own transcript opens with its slice prompt
// (subagentSlice) and holds a report: its last SubagentHandback call's `message`
// (the report a SubagentHandback-ended agent delivers, never an assistant text), else
// the input's `last_assistant_message`, else its last assistant text (reportOf).
// `head` is the slice worktree's (<main>/.loops/<topic>-<n>), `sessionId` the agent's id.
//
//   node slice-handoff.mjs     the hook (stdin: the Stop hook's input)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "./is-main.mjs";
import { readRecord } from "./sessions.mjs";

/** Whether TEXT is slice N's final hand-off: its first non-blank line `Hand-off: slice <n>`. Pure. */
export function isFinal(/** @type {unknown} */ text, /** @type {number | string} */ n) {
  if (typeof text !== "string") return false;
  const first = text.split("\n").find((l) => l.trim() !== "");
  if (first === undefined) return false;
  const line = first
    .trim()
    .replace(/[.!:;,]+$/, "")
    .trim()
    .toLowerCase();
  return line === `hand-off: slice ${String(n).trim()}`;
}

/** Slice N's hand-off file in the main checkout MAINDIR. Pure. */
export const handoffPath = (
  /** @type {string} */ mainDir,
  /** @type {string} */ topic,
  /** @type {number | string} */ n,
) => join(mainDir, ".loops", ".handoffs", topic, `${n}.json`);

/** Slice N's hand-off, parsed, or null when there is none or it can't be read. */
export function readHandoff(
  /** @type {string} */ mainDir,
  /** @type {string} */ topic,
  /** @type {number | string} */ n,
) {
  try {
    const v = JSON.parse(readFileSync(handoffPath(mainDir, topic, n), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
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

/** A subagent transcript's (JSONL TEXT) entries, unreadable lines skipped. Pure. */
const entriesOf = (/** @type {string} */ text) =>
  text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const v = JSON.parse(line);
      return v && typeof v === "object" ? [v] : [];
    } catch {
      return [];
    }
  });

/**
 * The slice number of topic TOPIC a subagent transcript (JSONL TEXT) is the agent of, or
 * null: its first user message is the slice prompt (`You are the agent for slice <n> of
 * the "<topic>" PRD`, `Your worktree is …/.loops/<topic>-<n>`) or names it (`prompt slice
 * <topic> <n>`). Pure.
 */
export function subagentSlice(/** @type {string} */ text, /** @type {string} */ topic) {
  const first = entriesOf(text).find((e) => e.type === "user" || e.message?.role === "user");
  const prompt = textOf(first?.message?.content);
  if (!prompt || !topic) return null;
  const t = topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const re of [
    new RegExp(`agent for slice (\\d+) of the "${t}" PRD`),
    new RegExp(`Your worktree is \\S*/\\.loops/${t}-(\\d+)\\b`),
    new RegExp(`\\bprompt slice ${t} (\\d+)\\b`),
  ]) {
    const m = re.exec(prompt);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * A subagent's report from its transcript (JSONL TEXT), or null: the `message` of its
 * last SubagentHandback call (`via: "handback"`), else LAST (the hook's
 * last_assistant_message) or its last assistant text (`via: "text"`). Pure.
 */
export function reportOf(/** @type {string} */ text, /** @type {unknown} */ last = "") {
  const assistant = entriesOf(text).filter((e) => e.message?.role === "assistant");
  for (const e of [...assistant].reverse()) {
    const blocks = Array.isArray(e.message.content) ? e.message.content : [];
    const call = [...blocks]
      .reverse()
      .find(
        (b) =>
          b?.type === "tool_use" && b.name === "SubagentHandback" && typeof b.input?.message === "string",
      );
    if (call) return { text: call.input.message, via: "handback" };
  }
  if (typeof last === "string" && last.trim()) return { text: last, via: "text" };
  for (const e of [...assistant].reverse()) {
    const t = textOf(e.message.content);
    if (t.trim()) return { text: t, via: "text" };
  }
  return null;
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
  } catch {
    return null;
  }
  const n = subagentSlice(text, topic);
  if (n === null) return null;
  const report = reportOf(text, input.last_assistant_message);
  if (!report) return null;
  const mainDir = dirname(dirname(sessions));
  const file = handoffPath(mainDir, topic, n);
  writeAtomic(file, {
    at: new Date(now).toISOString(),
    head: git(join(mainDir, ".loops", `${topic}-${n}`), ["rev-parse", "HEAD"]),
    sessionId: agent,
    text: report.text,
    final: true,
    via: report.via,
  });
  return file;
}

const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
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
  if (!final) {
    const old = readHandoff(mainDir, slice.topic, slice.n);
    if (old?.final === true) {
      const committed = Number(git(cwd, ["log", "-1", "--format=%ct", "HEAD"])) * 1000;
      const at = Date.parse(String(old.at));
      if (!Number.isFinite(committed) || !(at < committed)) return null;
    }
  }
  const body = {
    at: new Date(now).toISOString(),
    head: git(cwd, ["rev-parse", "HEAD"]),
    sessionId,
    text,
    final,
  };
  writeAtomic(file, body);
  return file;
}

if (isMain(import.meta.url)) {
  // The hook can never hurt a session: exit 0 on any error.
  try {
    runHandoffHook(readFileSync(0, "utf8"));
  } catch {
    /* swallowed */
  }
  process.exit(0);
}
