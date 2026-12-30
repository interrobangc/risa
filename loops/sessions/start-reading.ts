// session start: what a session reads first, in one command (RISA-4703). The caller's kind, its
// record's, picks the reads; each runs as a child, side by side, and is printed under its command,
// in order. What to do with them stays in the role's prompt.
//
// Claude Code cuts a command's output at 30,000 characters, so past MAX_BYTES a section that
// doesn't fit is written to a file under $TMPDIR and its place names the file. A read that fails
// prints its error in its place, the rest still print, and the exit code is 1; a session of any
// other kind, or none, is refused (2). An orchestrator has its own, build/start-digest.ts.
//
//   readsOf({ session, record, prefs, items })   the reads, or why there are none (pure)
//   startReading(reads, run, spill)              their text and whether one failed
//   sessionStart(shared, env, cwd)               the command, its exit code
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, toolCmd } from "../config/config.ts";
import { mainCheckout } from "../shared/checkout.ts";
import { callerSession } from "./caller-session.ts";
import { readRecord, sessionsDirOf } from "./record.ts";
import { isSessionName } from "../shared/session-name.ts";
import { topicOfName } from "../roles/door.ts";

const RISA = join(dirname(fileURLToPath(import.meta.url)), "../..", "bin", "risa");
/** The most it prints, the closing lines aside. */
export const MAX_BYTES = 28_000;
/** One read's limit. */
const READ_MS = 60_000;

/** What a read printed, and why it failed, null when it didn't. */
export type Ran = { out: string; failed: string | null };
/** Runs one read: the tool's command WORDS. */
export type Run = (words: string[]) => Promise<Ran>;

const SERVES = "session start serves the coordinator, a backlog session, a hotfix and a planner";

/** The backlog chat's note in the store's research; a project's own is ownNotes' (the skill desk). */
const NOTES = "backlog-notes";
/** PROJECT's own: its store name in small letters, `-` for all a note's name can't hold (research.ts TOPIC). */
const ownNotes = (project: string) => `${NOTES}-${project.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;

/** Of the notes LISTED (`research list`: the name, a tab, the rest), the chat's own and those of SHARED. */
export function chatNotes(listed: string, shared: string[]): string[] {
  const wanted = new Set([NOTES, ...shared.map(ownNotes)]);
  return listed
    .split("\n")
    .map((line) => line.split("\t")[0] ?? "")
    .filter((name) => wanted.has(name));
}

/**
 * The reads of SESSION, whose record is RECORD, each the words of a command, and a closing line;
 * or why it has none. PREFS: the project keeps preferences; ITEMS: a planner's topic's items;
 * NOTES: the backlog chat's, in a project others share it with.
 */
export function readsOf(facts: {
  session: string | null;
  record: { kind?: string | null; role?: string | null } | null;
  prefs: boolean;
  items?: string[];
  /** The notes there are of the backlog chat (NOTES) and of the projects that share it. */
  notes?: string[];
}): { reads: string[][]; closing?: string } | { refused: string } {
  const { session, record, prefs, items = [], notes = [] } = facts;
  if (!session) return { refused: `this shell is no session's, so it has no start reading: ${SERVES}` };
  const kind = record?.kind;
  if (kind === "prd")
    return {
      refused: `${session} starts from its plan (an orchestrator with \`${toolCmd.prd} orchestrator start <topic>\`): ${SERVES}`,
    };
  if (kind === "backlog" && record?.role)
    return { refused: `${session} is a ${record.role}, and starts from the brief in its prompt: ${SERVES}` };
  const standing = prefs ? [["backlog", "prefs", "show"]] : [];
  const messages = ["messages"];
  // Whether question dialogs are off, before anything it would ask.
  const away = ["away"];
  const jobs = ["job", "list", "--mine"];
  if (kind === "coordinator") {
    const state = [
      ["status", "--short"],
      ["backlog", "prd", "list", "--pending"],
    ];
    return {
      reads: [["coordinator", "--notes"], away, messages, jobs, ...state, ...standing],
      closing: `Read \`${toolCmd.prd} fleet prefs\` when a message must be checked against it, or before a row moves.`,
    };
  }
  if (kind === "backlog") {
    const relay = session === "backlog" ? [["asks", "--relay"]] : [];
    const own = notes.filter((n) => n !== NOTES);
    // It replies before it looks anything up (RISA-5876): these are a helper's to read, so only named.
    const lookups = [jobs, ...(notes.includes(NOTES) ? [["research", "show", NOTES]] : [])];
    const named = lookups.map((words) => `\`${toolCmd.prd} ${words.join(" ")}\``).join(", ");
    return {
      reads: [away, ["asks", "--short"], ...relay, ...standing, ["prompt", "backlog", "--guide"]],
      closing: [
        `For a helper, which gives you the points: ${named}. A running job is never started again.`,
        ...(own.length
          ? [
              `Before you act for one project, a helper reads its notes: \`${toolCmd.prd} research show <note>\` (${own.join(", ")}).`,
            ]
          : []),
      ].join("\n"),
    };
  }
  if (kind === "hotfix") return { reads: [away, messages, jobs, ["doc", "hotfix"], ...standing] };
  if (kind === "plan") {
    const row = ["backlog", "prd", "show", topicOfName(session, "plan") ?? session];
    // `backlog show` prints one item.
    const shown = items.map((id) => ["backlog", "show", id]);
    return { reads: [away, messages, jobs, row, ["doc", "planner", "--start"], ...standing, ...shown] };
  }
  return {
    refused: `${session} has no start reading (${kind ? `its kind is ${kind}` : "no record"}): ${SERVES}`,
  };
}

/**
 * READS run side by side by RUN: their text, in order, each under its command, and whether one
 * failed. Over MAX_BYTES the largest go to a file each (SPILL writes one and gives its path).
 */
export async function startReading(
  reads: string[][],
  run: Run,
  spill: (name: string, text: string) => string,
): Promise<{ text: string; failed: boolean }> {
  const sections = await Promise.all(
    reads.map(async (words) => {
      const command = `${toolCmd.prd} ${words.join(" ")}`;
      const { out, failed } = await run(words);
      const body = [out.trim(), failed && `FAILED: ${failed}`].filter(Boolean).join("\n") || "(nothing)";
      return { command, body, failed };
    }),
  );
  const textOf = () => sections.map((s) => `== ${s.command}\n${s.body}\n`).join("\n");
  const size = (text: string) => Buffer.byteLength(text);
  for (const s of [...sections].sort((a, b) => size(b.body) - size(a.body))) {
    if (size(textOf()) <= MAX_BYTES) break;
    const path = spill(
      `${sections.indexOf(s) + 1}-${s.command.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}.md`,
      `${s.body}\n`,
    );
    s.body = `${size(s.body)} bytes, too long to print here: read it in ${path}`;
  }
  return { text: textOf(), failed: sections.some((s) => s.failed) };
}

/** Runs WORDS through bin/risa, which `job` needs, for READ_MS at most. */
const runChild: Run = (words) =>
  new Promise((resolve) => {
    const child = spawn(RISA, words, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: READ_MS,
      killSignal: "SIGKILL",
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
    child.on("error", (e: Error) => resolve({ out, failed: e.message }));
    child.on("close", (code: number | null) =>
      resolve({
        out,
        failed:
          code === 0
            ? null
            : `${code === null ? `no end in ${READ_MS / 1000} s` : `exit ${code}`}: ${err.trim()}`,
      }),
    );
  });

/** The command; SHARED gives the projects that share the backlog chat, ENV and CWD are the calling session's, RUN runs each read. Its exit code. */
export async function sessionStart(
  shared: () => Promise<string[]>,
  env = process.env,
  cwd = process.cwd(),
  run: Run = runChild,
): Promise<number> {
  const main = mainCheckout(cwd) ?? cwd;
  const session = callerSession(main, env, cwd);
  const record = isSessionName(session)
    ? readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), session)
    : null;
  const prefs = Boolean(loadConfig().config.paths?.preferences);
  let items: string[] = [];
  const unread: string[] = [];
  if (record?.kind === "plan") {
    const listed = await run([
      "backlog",
      "list",
      "--prd",
      topicOfName(String(session), "plan") ?? String(session),
      "--json",
    ]);
    if (listed.failed) unread.push(`the topic's items can't be listed: ${listed.failed}`);
    else items = JSON.parse(listed.out).map((i: { id: string }) => i.id);
  }
  let notes: string[] = [];
  if (record?.kind === "backlog" && !record.role) {
    let projects: string[] = [];
    try {
      projects = await shared();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      unread.push(`the projects that share this chat can't be read: ${why}`);
    }
    if (projects.length) {
      const listed = await run(["research", "list"]);
      if (listed.failed) unread.push(`the backlog chat's notes can't be listed: ${listed.failed}`);
      else notes = chatNotes(listed.out, projects);
    }
  }
  const found = readsOf({ session, record, prefs, items, notes });
  if ("refused" in found) {
    console.error(`${toolCmd.prd}: ${found.refused}`);
    return 2;
  }
  let dir = "";
  const { text, failed } = await startReading(found.reads, run, (name, body) => {
    dir ||= mkdtempSync(join(tmpdir(), "session-start-"));
    writeFileSync(join(dir, name), body);
    return join(dir, name);
  });
  console.log(text);
  for (const why of unread) console.log(`FAILED: ${why}`);
  if (found.closing) console.log(found.closing);
  return failed || unread.length ? 1 : 0;
}
