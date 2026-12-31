// A Codex session for a test, both sides real: launched through providers' door on the fake app-server
// (fake-codex-app-server.ts) as `codex` on PATH, with sessions' own companion (sessions/codex-companion.ts), in
// a throwaway project's sessions folder. endSessions() ends every one started, for a test's
// afterEach; a killed worker's are ended by a watcher.
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deliverLocal, listMessages, sessionMailbox } from "../messaging/door.ts";
import { adapterFor, type DriverState } from "../providers/door.ts";
import { codexShim, fakeRecord } from "./fake-codex-app-server.ts";
import { scaledWait } from "./test-limits.mjs";
import { spawnGroup, testTempDir } from "./test-temp.mjs";
import { wholeLines } from "./whole-lines.ts";

export const NAME = "slice-fable-1";
export const STARTED = "2026-12-16T00:00:00Z";
export const THREAD = "thread-fake-1";
/** A wait's bound: a driver's start takes seconds of a busy machine's time (RISA-4359). */
const WAIT_MS = 20_000;
const COMPANION = fileURLToPath(new URL("../sessions/codex-companion.ts", import.meta.url));

const running: number[] = [];

/** Ends every session started since the last call, each its driver's process group. */
export function endSessions(): void {
  for (const pid of running.splice(0))
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // fallback: gone already
    }
}

/** The fake's message that ends TURNID. */
export const completed = (turnId: string, status = "completed", threadId = THREAD) => ({
  method: "turn/completed",
  params: { threadId, turn: { id: turnId, status } },
});

/** The fake's message that the thread said TEXT, item ID, in TURNID. */
export const said = (turnId: string, id: string, text: string, threadId = THREAD) => ({
  method: "item/completed",
  params: { threadId, turnId, item: { type: "agentMessage", id, text } },
});

/** Polls COND until true, failing past a wait's bound naming WHAT. */
export async function wait(cond: () => unknown, what = "a condition"): Promise<void> {
  const end = Date.now() + scaledWait(WAIT_MS);
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/**
 * A session launched with CUES (the fake's script lines), its idle thread due after WAKEMS, its record's slack
 * SLACKMS. COMPANION: the companion's command, in place of sessions' own.
 */
export function startSession({
  cues = [],
  wakeMs = 600_000,
  slackMs,
  env: extra = {},
  companion = [process.execPath, COMPANION, "--cli", "codex"],
  main: given,
}: {
  cues?: object[];
  wakeMs?: number;
  slackMs?: number;
  env?: Record<string, string>;
  companion?: string[];
  /** The project's checkout, in place of one of its own. */
  main?: string;
} = {}) {
  // Its own: a socket whose folder's path is too long is named by it, in the temp folder.
  const launchId = randomUUID();
  // A short dir: the control socket's path has a limit.
  const dir = testTempDir("cs-");
  const main = given ?? join(dir, "m");
  const sessions = join(main, ".loops", ".sessions");
  const bin = join(dir, "bin");
  for (const d of [sessions, bin, join(dir, ".risa")]) mkdirSync(d, { recursive: true });
  codexShim(bin);
  // A stand-in `risa`, writing its arguments one a line.
  const risaCalls = join(dir, "risa-calls");
  writeFileSync(join(bin, "risa"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${risaCalls}'\n`);
  chmodSync(join(bin, "risa"), 0o755);
  const record = join(dir, "record.jsonl");
  const script = join(dir, "script.jsonl");
  const cue = (lines: object[]) =>
    writeFileSync(script, lines.map((c) => JSON.stringify(c)).join("\n") + "\n");
  cue(cues);
  const env: Record<string, string> = {
    FAKE_CODEX_RECORD: record,
    FAKE_CODEX_SCRIPT: script,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: NAME,
    RISA_SESSION_ID: launchId,
    RISA_CODEX_WAKE_MS: String(wakeMs),
    CODEX_HOME: "/x/fictional-codex",
    HOME: dir,
    ...extra,
  };
  const { RISA_USAGE_DIR: _, RISA_MESSAGES_DIR: __, ...own } = process.env;
  const files = join(sessions, ".headless");
  const before = process.env.RISA_HEADLESS_WAIT;
  process.env.RISA_HEADLESS_WAIT = String(Math.ceil(scaledWait(WAIT_MS) / 1000));
  let run;
  try {
    run = adapterFor("codex").launch({
      name: NAME,
      display: NAME,
      launchId,
      cwd: dir,
      env: { ...own, PATH: `${bin}${delimiter}${process.env.PATH}`, ...env },
      files,
      prompt: "build the slice",
      model: "gpt-fake",
      hooks: { file: null, script: "/hook", link: "/link.sh", stop: [] },
      companion: [
        ...companion,
        "--poll-ms",
        "50",
        ...(slackMs === undefined ? [] : ["--slack-ms", String(slackMs)]),
      ],
      kept: env,
    });
  } finally {
    if (before === undefined) delete process.env.RISA_HEADLESS_WAIT;
    else process.env.RISA_HEADLESS_WAIT = before;
  }
  const { pid } = run;
  running.push(pid);
  // The launch detaches the driver, so a killed test worker would leave it: a watcher in a managed group ends it then.
  const watch =
    'while kill -0 "$1" && kill -0 "$2"; do sleep 1; done 2>/dev/null; kill -9 -- "-$2" 2>/dev/null';
  spawnGroup("sh", ["-c", watch, "sh", String(process.pid), String(pid)], { stdio: "ignore", limit: 600 });
  const [log, stateFile] = ["log", "state.json"].map((ext) => join(files, `${NAME}.codex.${ext}`)) as [
    string,
    string,
  ];
  const launched = { pid, name: NAME, files };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8")) as DriverState;
  const box = sessionMailbox(main, NAME);
  return {
    dir,
    sessions,
    env,
    pid,
    risaCalls,
    cue,
    state,
    /** The session's own lines of the log with EVENT, the driver's and its companion's. */
    logged: (event: string): any[] =>
      wholeLines(log)
        .filter((l) => l.startsWith('{"risa"'))
        .map((l) => JSON.parse(l))
        .filter((l: { event?: string }) => l.event === event),
    sent: (method: string) => fakeRecord(record).filter((m) => m.method === method),
    /** The texts the thread was given with METHOD. */
    texts: (method: string): string[] =>
      fakeRecord(record)
        .filter((m) => m.method === method)
        .map((m) => m.params.input[0].text),
    /** Past the prompt's turn, a cue of it ended at once. */
    idle: () =>
      wait(() => state().turnId === "turn-1" && state().status === "idle", "the prompt's turn over"),
    writeRecord: (fields: object = {}) =>
      writeFileSync(
        join(sessions, `${NAME}.json`),
        JSON.stringify({ kind: "slice", cli: "codex", headless: true, pid, started: STARTED, ...fields }),
      ),
    mail: (text: string) =>
      deliverLocal(box, {
        from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
        to: "risa",
        text,
        session: NAME,
      }),
    message: (id: string) => listMessages(box).find((m) => m.id === id),
    send: (text: string) => adapterFor("codex").send(launched, text, () => {}),
    stop: () => adapterFor("codex").stop(launched),
    gone: () => adapterFor("codex").state({ pid }).state === "gone",
    hasRisaCalls: () => existsSync(risaCalls),
  };
}
