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
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
  renameSync(tmp, file);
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
