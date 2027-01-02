// Where Claude Code keeps its sessions' logs: `<account's folder>/projects/<working folder's name>/`
// has a `<session id>.jsonl` a session, its subagents' beside it in
// `<session id>/subagents/agent-<id>.jsonl`, each with an `agent-<id>.meta.json`.
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { claudeProjects, projectFolder } from "./home.ts";
import { accountsOf, loadMachineConfig } from "../../config/machine.ts";
import { HEAD_BYTES, headOf } from "../log-lines.ts";
import type { LogFile } from "../transcripts.ts";

const AGENT = /^agent-[^/\\]*\.jsonl$/;

/** Says that DOING PATH failed with E, unless there is nothing there (yet, or any more). */
const unlessGone = (e: unknown, doing: string, path: string) => {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT")
    console.error(`claude logs: ${doing} ${path} failed: ${(e as Error).message}`);
};

/** DIR's names, sorted; none when there is no such folder, or it can't be read (said on stderr). */
const list = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch (e) {
    unlessGone(e, "listing", dir);
    return [];
  }
};

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    // fallback: nothing at the path is no folder
    return false;
  }
};

/** Whether the file at PATH was last written at or after SINCE (ms; 0 takes every file): an older one holds nothing newer. */
const writtenSince = (path: string, since: number) => {
  if (!since) return true;
  try {
    return statSync(path).mtimeMs >= since;
  } catch (e) {
    unlessGone(e, "reading", path);
    return false;
  }
};

/**
 * Every folder this machine's accounts keep logs under: RISA_CLAUDE_PROJECTS alone when set; else
 * the current account's, every machine config account's (`~` expanded) and each repo's
 * claudeConfigDir's (one path or each role's), the same folder by real path once and a missing one
 * left out. No machine config: the current one alone. Throws MachineConfigError when it doesn't load.
 */
export function roots(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.RISA_CLAUDE_PROJECTS) return [env.RISA_CLAUDE_PROJECTS];
  const machine = loadMachineConfig({ env });
  const home = env.HOME || homedir();
  const configDirs = [
    ...accountsOf(machine).map((a) => a.dir.replace(/^~(?=\/)/, home)),
    ...(machine?.repos ?? []).flatMap((r) =>
      typeof r.claudeConfigDir === "string" ? [r.claudeConfigDir] : Object.values(r.claudeConfigDir ?? {}),
    ),
  ];
  const byReal = new Map<string, string>();
  for (const dir of [claudeProjects(env), ...configDirs.map((d) => join(d, "projects"))]) {
    let real;
    try {
      real = realpathSync(dir);
    } catch {
      // fallback: an account with no logs yet
      continue;
    }
    if (!byReal.has(real) && isDir(real)) byReal.set(real, dir);
  }
  return [...byReal.values()];
}

/** The folders in ROOT with the logs of a working folder in UNDER, and that one's name as Claude spells it. */
export function folders(root: string, under: string) {
  const prefix = `${projectFolder(under)}-`;
  return list(root)
    .filter((name) => name.startsWith(prefix))
    .map((name) => ({ folder: join(root, name), name: name.slice(prefix.length) }));
}

/** The folder beside a session's log with its subagents'. */
const agentsDir = (log: string) => join(dirname(log), basename(log).replace(/\.jsonl$/, ""), "subagents");

/** A session log's subagents' logs. */
export const agentLogs = (log: string): string[] => {
  const dir = agentsDir(log);
  return list(dir)
    .filter((n) => AGENT.test(n))
    .map((n) => join(dir, n));
};

/** A folder's logs, each session's and its subagents' (a subagent's outlives its session's). */
export function logs(
  folder: string,
  { since = 0, agents = true }: { since?: number; agents?: boolean } = {},
) {
  const out: LogFile[] = [];
  for (const f of list(folder)) {
    const path = join(folder, f);
    if (f.endsWith(".jsonl") && writtenSince(path, since)) out.push({ path, session: path });
    if (!agents || !isDir(join(path, "subagents"))) continue;
    const session = `${path}.jsonl`;
    for (const log of agentLogs(session)) if (writtenSince(log, since)) out.push({ path: log, session });
  }
  return out;
}

/** Every log under DIR, whatever folder it is in. */
export function under(dir: string, since = 0): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    unlessGone(e, "listing", dir);
    return [];
  }
  return entries.flatMap((e: { name: string; isDirectory(): boolean }): string[] => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return under(path, since);
    return e.name.endsWith(".jsonl") && writtenSince(path, since) ? [path] : [];
  });
}

/** Whether DIR has a log under ROOT; with SESSIONID, whether that session's is there. */
export function has(root: string, dir: string, sessionId?: string): boolean {
  const folder = join(root, projectFolder(dir));
  if (sessionId) return existsSync(join(folder, `${sessionId}.jsonl`));
  return existsSync(folder) && readdirSync(folder).some((f: string) => f.endsWith(".jsonl"));
}

/** The log of the session SESSIONID under ROOT, by the first of the working folders DIRS that has it, or null. */
export const logOf = (root: string, dirs: readonly string[], sessionId: string): string | null =>
  dirs.map((dir) => join(root, projectFolder(dir), `${sessionId}.jsonl`)).find((log) => existsSync(log)) ??
  null;

/** A log's run: its file name less `.jsonl`. */
export const runOf = (log: string) => basename(log).replace(/\.jsonl$/, "");

/** The account's folder a log lies in (`<folder>/projects/<name>/<id>.jsonl`), null for any other file. */
export const homeOf = (log: string) => /^(.+)\/projects\/[^/]+\/[^/]+\.jsonl$/.exec(log)?.[1] ?? null;

/** A subagent's own log; null when its id can't be part of a path, or nothing says where its session's is. */
export function agentLog({
  agent,
  agentTranscript,
  transcript,
}: {
  agent: string;
  agentTranscript: string | null;
  transcript: string | null;
}): string | null {
  if (!/^[\w-]+$/.test(agent)) return null;
  if (agentTranscript) return agentTranscript;
  if (!transcript) return null;
  const file = `agent-${agent}.jsonl`;
  return basename(transcript) === file ? transcript : join(agentsDir(transcript), file);
}

/** What a subagent was described as, from the file beside its log. */
export function described(log: string): string | undefined {
  try {
    const { description } = JSON.parse(readFileSync(log.replace(/\.jsonl$/, ".meta.json"), "utf8")) ?? {};
    return description || undefined;
  } catch {
    // fallback: none, or a torn one: it goes undescribed
    return undefined;
  }
}

/** The first git branch TEXT's lines name, else null. Only a line that holds the key is parsed. */
function branchIn(text: string): string | null {
  for (const line of text.split("\n")) {
    if (!line.includes('"gitBranch"')) continue;
    try {
      const { gitBranch } = JSON.parse(line) ?? {};
      if (gitBranch && typeof gitBranch === "string") return gitBranch;
    } catch {
      // fallback: a cut last line, or a malformed one, names no branch
    }
  }
  return null;
}

/** The git branch a session's log names first; null when none, or the log is gone with its subagents' still there. */
export function branchOf(log: string, whole = true): string | null {
  try {
    const head = headOf(log);
    return branchIn(head.text) ?? (head.whole || !whole ? null : branchIn(readFileSync(log, "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw e;
  }
}

/** How many of a log's first lines may hold its title. */
const TITLE_LINES = 20;

/** The first LINES lines of a log ([] when unreadable), read in chunks: one may be long. */
function headLines(log: string, lines: number) {
  let fd;
  try {
    fd = openSync(log, "r");
  } catch {
    // fallback: an unreadable log says nothing
    return [];
  }
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    let text = "";
    for (;;) {
      const got = readSync(fd, buf, 0, buf.length, null);
      if (!got) break;
      text += buf.toString("utf8", 0, got);
      if (text.split("\n").length > lines) break;
    }
    return text.split("\n").slice(0, lines);
  } catch {
    // fallback: an unreadable log says nothing
    return [];
  } finally {
    closeSync(fd);
  }
}

/** The title a person gave the session, when its first lines hold one. */
export function titleOf(log: string): string | null {
  for (const line of headLines(log, TITLE_LINES)) {
    if (!line.includes('"custom-title"')) continue;
    try {
      const e = JSON.parse(line);
      if (e?.type === "custom-title" && typeof e.customTitle === "string") return e.customTitle;
    } catch {
      // fallback: a torn line holds no title
    }
  }
  return null;
}
