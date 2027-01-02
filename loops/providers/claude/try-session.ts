// One small real background session, to see that they work on this machine: started as every one is, by the adapter's
// own launch, asked for one word, and always stopped and removed (machine-needs-2, RISA-6341). Nothing else can tell:
// Claude Code's service, which runs them, differs by system. It has no hooks, so nothing notes where it writes; its
// conversation is found by its id.
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { configIn } from "../../config/config.ts";
import { startEnv } from "../accounts.ts";
import type { Launch, Launched, RunnerRecord } from "../adapter.ts";
import { adapterFor, withoutSession } from "../registry.ts";
import { CLAUDE, claudeProjects } from "./home.ts";
import { logOf } from "./logs.ts";

/** How it went; LEFT: what of it may still be there, and the line that ends it. */
export type Tried = ({ ok: true } | { ok: false; said: string }) & { left?: { words: string; fix: string } };

/** How long the answer may take. */
export const ANSWER_MS = 120_000;
const LOOK_MS = 500;
const WORD = "pineapple";
const PROMPT = `Answer with the one word ${WORD} and nothing else. Use no tools.`;
const SIGNALS = ["SIGINT", "SIGTERM"] as const;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The environment a session started for MAIN gets, on its account; ENV's own session is not its parent. */
function envFor(main: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const config = configIn(main);
  return startEnv({ ...withoutSession(env), ...(config ? { RISA_CONFIG: config } : {}) }, { main });
}

/** LAUNCH started; it opens in this process's folder, so that is its own meanwhile. */
function launchIn(launch: Launch): Launched {
  const was = process.cwd();
  process.chdir(launch.cwd);
  try {
    return adapterFor(CLAUDE).launch(launch);
  } finally {
    process.chdir(was);
  }
}

/** Waits for the word in the conversation of the session SESSIONID started in MAIN under ENV. */
async function answered(
  sessionId: string | undefined,
  {
    main,
    env,
    answerMs,
    stop,
  }: { main: string; env: NodeJS.ProcessEnv; answerMs: number; stop: AbortSignal },
): Promise<Tried> {
  if (!sessionId) return { ok: false, said: "it started, but under no id to find its conversation by" };
  const until = Date.now() + answerMs;
  let last = "";
  while (!stop.aborted) {
    const log = logOf(claudeProjects(env), [main, realpathSync(main)], sessionId);
    const said = log
      ? adapterFor(CLAUDE)
          .wrote.tail(log)
          .filter((t) => t.role === "assistant")
      : [];
    if (said.some((t) => t.text.toLowerCase().includes(WORD))) return { ok: true };
    last = said.at(-1)?.text.split("\n")[0] ?? last;
    if (Date.now() >= until)
      return {
        ok: false,
        said: `it started, but gave no answer in ${Math.round(answerMs / 1000)} s${last ? `; it said: ${last}` : ""}`,
      };
    await delay(LOOK_MS, undefined, { signal: stop }).catch(() => {});
  }
  return { ok: false, said: "the check was stopped" };
}

/** Stops and removes the session of RECORD; what is left of it, if that failed. */
function end(record: RunnerRecord): Tried["left"] {
  const { stop, remove } = adapterFor(CLAUDE);
  const id = record.bgId ?? "<its id, by: claude agents>";
  const stopped = stop(record);
  if (!stopped.ok)
    return { words: `the session tried may still run: ${stopped.said}`, fix: `claude stop ${id}` };
  const removed = remove(record);
  return removed.ok
    ? undefined
    : { words: `the session tried is stopped, but still listed: ${removed.said}`, fix: `claude rm ${id}` };
}

/** Opens one small session in the checkout MAIN, waits for its answer, and ends it, whatever comes; a signal too, which then takes this process. */
export async function trySession({
  main,
  env = process.env,
  model = "haiku",
  answerMs = ANSWER_MS,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  model?: string;
  answerMs?: number;
}): Promise<Tried> {
  const files = mkdtempSync(join(tmpdir(), "risa-try-"));
  const name = `machine-check-${process.pid}`;
  const stop = new AbortController();
  let signal: NodeJS.Signals | null = null;
  const told = (by: NodeJS.Signals) => {
    signal = by;
    stop.abort();
  };
  for (const s of SIGNALS) process.on(s, told);
  let started: Launched | null = null;
  let tried: Tried;
  try {
    const on = envFor(main, env);
    started = launchIn({
      name,
      display: name,
      launchId: randomUUID(),
      cwd: main,
      project: main,
      trusted: true,
      env: on,
      kept: {},
      files,
      model,
      tools: { only: ["Read"] },
      drops: ["connectors", "plugins", "skills"],
      prompt: PROMPT,
    });
    tried = await answered(started.sessionId, { main, env: on, answerMs, stop: stop.signal });
  } catch (e) {
    tried = { ok: false, said: message(e) };
  } finally {
    // The signals stay caught until it is stopped.
    const left = started ? end(started) : undefined;
    if (left) tried = { ...tried!, left };
    // One that came during the launch, which holds this process, is only told now.
    await delay(LOOK_MS / 10);
    rmSync(files, { recursive: true, force: true });
    for (const s of SIGNALS) process.off(s, told);
  }
  if (signal) {
    if (tried.left) console.error(`${tried.left.words}; ${tried.left.fix}`);
    else if (!started) console.error(`a session may have been left: claude agents would list it as ${name}`);
    process.kill(process.pid, signal);
  }
  return tried;
}
