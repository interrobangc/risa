// A headless session started and stopped for another area (RISA-5043): it says what the session is and what
// it runs on, and gets back whether it started, another holds the name, or why it failed. The start is
// session.sh's, which claims the name, launches and writes the record; the stop headless.ts's. The words
// of a start are its program's adapter's (startWords).
import { lastLine } from "../shared/last-line.ts";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { accountEnv, accountKey, adapterFor } from "../providers/door.ts";
import type { Account } from "../providers/door.ts";
import { processIdOf } from "./chat-run.ts";
import { recordLive } from "./liveness.ts";
import { dropRecord, isHeadless, readRecord, writeRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Which of ACCOUNTS a session opens on beside another, whose record is PRD and whose folder is DIR (scheduling's sliceAccount). */
export type AccountBeside = (ask: {
  accounts: Account[];
  prd: Record<string, unknown> | null;
  dir: string | undefined;
  env: NodeJS.ProcessEnv;
}) => Account | null;

export type HeadlessLaunch = {
  name: string;
  kind: string;
  topic: string;
  /** The folder it works in. */
  folder: string;
  /** The records' folder. */
  sessions: string;
  program: string;
  model: string;
  prompt: string;
  /** The session it goes with, by name: it opens in that one's folder of the program's, on the account ACCOUNT picks. */
  beside: string;
  account: AccountBeside;
  /** It goes on with a former session's work, and so on its account where BESIDE names none. */
  continuing: boolean;
  /** Refused while another holds the name; `rotation`: but for the rotation this start ends. */
  alone: "start" | "rotation";
  env: NodeJS.ProcessEnv;
};

/** None: started. `held`: another session holds the name, and nothing started. `failed`: why it didn't. */
export type HeadlessStart = { held: string } | { failed: string } | null;

/** The last line of OUT that says something, without the lead of the program that said it. */
const saidLast = (out: string) => lastLine(out).replace(/^(?:headless|session\.sh):\s*/, "");

/** The folder of the program's a session beside the one recorded as BESIDE opens in: that record's, else ENV's as it is named. */
function folderBeside(beside: Record<string, unknown> | null, env: NodeJS.ProcessEnv): string | undefined {
  if (typeof beside?.configDir === "string" && beside.configDir) return beside.configDir;
  // The default folder named outright is an account of its own, none named is not.
  return env.CLAUDE_CONFIG_DIR || undefined;
}

/**
 * Stamps the record of the session LAUNCH starts with the account of the one it goes beside (RISA-2733), so
 * every start of it opens there, not on the current one. A fresh start with none drops an old stamp, a
 * continuing one keeps it; a machine config that doesn't load stamps nothing. Returns the folder it opens
 * in (null: the program's default; undefined: none named) and whether this made the record.
 */
export function stampAccount({
  name,
  kind,
  topic,
  sessions,
  beside,
  account: choose,
  continuing,
  env,
}: Pick<
  HeadlessLaunch,
  "name" | "kind" | "topic" | "sessions" | "beside" | "account" | "continuing" | "env"
>): { dir: string | null | undefined; made: boolean } {
  let accounts: Account[] = [];
  try {
    accounts = accountsOf(loadMachineConfig({ env }));
  } catch {
    // fallback: a machine config that doesn't load lists none: the start says so
  }
  const made = !readRecord(sessions, name);
  const other = readRecord(sessions, beside);
  const dir = folderBeside(other, env);
  const account = choose({ accounts, prd: other, dir, env });
  if (account) {
    writeRecord(sessions, name, {
      kind,
      topic,
      account: account.name,
      accountAt: new Date().toISOString(),
    });
    return { dir: accountKey(account.dir, env), made };
  }
  if (!continuing && !made) writeRecord(sessions, name, { account: undefined, accountAt: undefined });
  return { dir, made: false };
}

/** Starts LAUNCH's session. One that fails leaves no record made only for its account. */
export function startHeadless(launch: HeadlessLaunch): HeadlessStart {
  const { name, sessions, program, model } = launch;
  // The program's own word for it, before a thing is written.
  if (!model) return { failed: `${adapterFor(program).startWords({ model: "any" })[0]} needs a value` };
  const stamp = stampAccount(launch);
  const env = accountEnv({ ...launch.env, RISA_SESSIONS_DIR: sessions }, stamp.dir);
  const words = [
    ...[join(HERE, "session.sh"), name, "--kind", launch.kind, "--topic", launch.topic, "--headless"],
    ...(program === DEFAULT_PROGRAM ? [] : ["--cli", program]),
    ...["--alone", launch.alone, "--", ...adapterFor(program).startWords({ model }), launch.prompt],
  ];
  const r = spawnSync("bash", words, {
    cwd: launch.folder,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status === 0) return null;
  if (r.status === 3) return { held: saidLast(r.stderr) };
  if (stamp.made) dropRecord(sessions, name);
  return { failed: saidLast(`${r.stdout}\n${r.stderr}`) || `session.sh exited ${r.status}` };
}

/**
 * Stops the headless session NAME of SESSIONS, if it is one; with ONLY, a record of it, none but that one's process.
 * Returns why it runs on, or that NAME is another's now (`taken`: nothing stopped), or null.
 */
export function stopHeadless(
  name: string,
  sessions: string,
  only?: SessionRecord | null,
): string | { taken: string } | null {
  if (!isHeadless(readRecord(sessions, name))) return null;
  const words = ["stop", name, ...(only ? [processIdOf(only)] : [])];
  const r = spawnSync("node", [join(HERE, "headless.ts"), ...words], {
    env: { ...process.env, RISA_SESSIONS_DIR: sessions },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status === 0) return null;
  // Whatever the lists say of it: one just started may be in none yet (RISA-4352).
  if (r.status === 3) return { taken: saidLast(r.stderr) };
  const record = readRecord(sessions, name);
  if (!isHeadless(record) || !recordLive(record)) return null;
  return saidLast(r.stderr) || `headless stop exited ${r.status}`;
}
