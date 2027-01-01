// What Codex wrote of a session, by how it is asked for (../transcripts.ts): its driver's turns
// file, its launch's conversation file (chat-read.ts), and Codex's own log (log.ts), which is in no folder of its working folder's: the log's
// first lines name that.
import { readFileSync } from "node:fs";
import { lostBeside } from "./chat-lost.ts";
import { discard, entriesAfter, launchLog, saidIn } from "./chat-read.ts";
import { codexHome } from "./home.ts";
import { clean, headOf, linesAfter } from "../log-lines.ts";
import type { RunTurn, UsageLog, Written } from "../transcripts.ts";
import {
  codexAsideFile,
  codexAsideSession,
  codexChatFile,
  codexDraftFile,
  codexOldAside,
  codexTurnsFile,
  codexTurnsSession,
  launchFiles,
  readDriverState,
} from "./files.ts";
import { codexLogs, parseCodexLog } from "./log.ts";

/** A turns file's line as a turn; null, told to LOG, for one that isn't. */
export function turnOf(line: string, log: (line: string) => void, where: string): RunTurn | null {
  const skip = (why: string) => {
    log(`transcript turns: ${where}: ${why}, skipped`);
    return null;
  };
  let v: any;
  try {
    v = JSON.parse(line);
  } catch {
    // fallback: a whole line that isn't JSON is no turn, and logged
    return skip("a line that isn't JSON");
  }
  if (!v || typeof v !== "object") return skip("a line that isn't an object");
  if (v.role !== "user" && v.role !== "assistant") return skip(`a turn with role ${JSON.stringify(v.role)}`);
  if (typeof v.text !== "string" || !v.text.trim()) return skip("a turn with no text");
  // An empty run is a line the driver wrote before it had a thread (RISA-4224): never sent.
  if (typeof v.run !== "string" || !v.run) return skip("a turn with no run");
  const turn: RunTurn = {
    run: v.run,
    role: v.role,
    text: clean(v.text),
    at: typeof v.at === "string" ? v.at : null,
  };
  // The driver's own number (offload-hub-turns-3); an older line has none and is counted by position.
  if (Number.isInteger(v.n) && v.n >= 0) turn.n = v.n;
  return turn;
}

/** The replies of a log's TEXT, one a turn, its id the log's path and the turn's index; no cache write is billed. */
function usageOf(log: string, text: string): UsageLog {
  const got = parseCodexLog(text);
  const replies = got.turns.map((t, i) => ({
    id: `${log}#${i}`,
    model: t.model ?? got.model ?? "codex (no model)",
    input: t.input,
    output: t.output + t.reasoning,
    cacheRead: t.cachedInput,
    cacheWrite: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    at: t.at && Number.isFinite(Date.parse(t.at)) ? new Date(t.at).toISOString() : null,
    begun: i,
    commands: [],
  }));
  return { replies, malformed: 0, prompt: got.prompt, start: got.start ?? "" };
}

/** Codex's home, where its logs are. RISA_CODEX_HOME (tests) stands in for it. */
const root = (env: NodeJS.ProcessEnv = process.env) => env.RISA_CODEX_HOME || codexHome(env);

export const wrote: Written = {
  run: ({ sessionId }) => sessionId ?? null,
  model({ name, files, pid }) {
    const driver = name && files ? readDriverState(launchFiles(files, name).state) : null;
    // A former driver's file says nothing of this one.
    return driver && driver.pid === pid ? (driver.model ?? null) : null;
  },
  turnsFile: ({ name, files }) => (name && files ? codexTurnsFile(files, name) : null),
  turnFiles: {
    file: codexTurnsFile,
    session: codexTurnsSession,
    draft: codexDraftFile,
    aside: codexAsideFile,
    asideSession: codexAsideSession,
    oldAside: codexOldAside,
  },
  turns: (file, { log = (line: string) => console.error(line), ...opts } = {}) =>
    linesAfter(file, opts, (line, where) => {
      const turn = turnOf(line, log, where);
      return turn ? [turn] : [];
    }),
  // Of its launch's conversation file, not of the turns file.
  entries: entriesAfter,
  said: saidIn,
  discard,
  launchFile: codexChatFile,
  launchLog,
  lost: lostBeside,
  // A session's last turns, its size and its login are the driver's to tell, not its log's.
  tail: () => [],
  size: () => null,
  loginSigns: () => null,
  notifiedAt: () => null,
  agentLog: ({ agentTranscript }) => agentTranscript || null,
  agentRun: () => ({ prompt: "", briefs: [], handedBack: null, lastText: null, waiting: [] }),
  refused: () => [],

  root,
  roots: (env) => [root(env)],
  folderName: (dir) => dir,
  folders: () => [],
  logs: () => [],
  loose: (home, since) => codexLogs({ home, ...(since ? { since } : {}) }),
  under: (dir, since) => codexLogs({ home: dir, ...(since ? { since } : {}) }),
  agentLogs: () => [],
  has(home, dir, sessionId) {
    return codexLogs({ home }).some((log) =>
      sessionId ? log.endsWith(`-${sessionId}.jsonl`) : wrote.place(log).cwd === dir,
    );
  },

  place(log, { whole = true } = {}) {
    const head = headOf(log);
    let got = parseCodexLog(head.text);
    // Its first line is longer than the head: cut, it says nothing.
    if (!got.cwd && whole && !head.whole) got = parseCodexLog(readFileSync(log, "utf8"));
    return { cwd: got.cwd, branch: got.branch };
  },
  opening(log) {
    // Codex's own instructions come first, often longer than the head.
    const { text, whole } = headOf(log);
    const { prompt, start } = parseCodexLog(whole ? text : readFileSync(log, "utf8"));
    return { prompt, start: start ?? "" };
  },
  usage: (log, text = readFileSync(log, "utf8")) => usageOf(log, text),
  described: () => undefined,
  title: () => null,
  follow: null,
};
