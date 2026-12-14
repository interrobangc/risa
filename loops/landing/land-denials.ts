// Landings Claude Code's permission layer refused: they never reach land.sh, so
// its run log can't count them (RISA-1545). A denial is a Bash tool call whose
// command runs `risa land` or `prd.sh land` and whose tool result is a permission
// denial: the auto mode classifier's, a permission rule's, or the user's
// rejection. A transcript marks it on the result's line (toolDenialKind, or a
// permissionDecision of reject); older ones only in the result's wording.
//
//   landDenials(text)                           → the denials in one transcript
//   readDenials(projects, folders, { since })   → over the project's folders
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { branchKinds } from "../config/config.ts";

/** A denied land call: its tool-use id, the time of its denial, the branch it named and the command. */
export type LandDenial = { id: string; time: string; branch: string; command: string };

/** A tool result's block in a transcript line: the fields the denial check reads. */
type TranscriptBlock = {
  type?: string;
  id: string;
  name?: string;
  input?: { command?: unknown };
  tool_use_id: string;
  content?: unknown;
  is_error?: boolean;
};

/** A transcript's JSON line: the fields the denial check reads. */
type TranscriptRecord = {
  timestamp?: string;
  toolDenialKind?: unknown;
  permissionDecision?: { decision?: string };
  message?: { content?: unknown };
};

// The result's wording, as Claude Code words a denial.
const DENIAL_TEXT =
  /^(?:Error: )?(?:Permission (?:for this (?:action|command)|to use \S+) (?:was|has been) denied|The user doesn't want to proceed with this tool use|Claude requested permissions to )/;

// `risa land` or `prd.sh land` at a simple command's start (commands() finds
// them), past any VAR=value prefixes; the group is the rest of the command.
const LAND_CALL =
  /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:(?:bash|sh)\s+)?(?:\S*\/)?(?:risa|prd\.sh)\s+land(?=\s|$)([\s\S]*)$/;

// Words that open a command without being one.
const OPENER = /^(?:(?:then|do|else|elif|if|while|until|time|!|\{)\s+)+/;

/**
 * The simple commands of a shell command line: the text between unquoted ; & |
 * ( ) and newlines. Quoted text, a heredoc's body and a comment start none
 * (RISA-1605); a backslash escapes the next character.
 */
function commands(text: string): string[] {
  const out: string[] = [];
  const heredocs: { word: string; tabs: boolean }[] = [];
  let cur = "";
  const flush = () => {
    const c = cur.trim().replace(OPENER, "");
    if (c) out.push(c);
    cur = "";
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    if (ch === "\\") {
      cur += text.slice(i, i + 2);
      i += 2;
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      const stop = end < 0 ? text.length : end + 1;
      cur += text.slice(i, stop);
      i = stop;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      cur += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === "#" && (i === 0 || /[\s;&|()]/.test(text[i - 1] ?? ""))) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (ch === "<" && text.startsWith("<<", i) && text[i + 2] !== "<") {
      // A heredoc: its delimiter word, its body skipped at the line's end.
      const m = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|()<>]+))/.exec(text.slice(i));
      if (!m) {
        cur += ch;
        i++;
        continue;
      }
      heredocs.push({ word: m[2] ?? m[3] ?? m[4] ?? "", tabs: m[1] === "-" });
      cur += m[0];
      i += m[0].length;
    } else if (ch === "\n") {
      flush();
      i++;
      for (const { word, tabs } of heredocs.splice(0)) {
        while (i < text.length) {
          const nl = text.indexOf("\n", i);
          const end = nl < 0 ? text.length : nl;
          const line = text.slice(i, end);
          i = end + 1;
          if ((tabs ? line.replace(/^\t+/, "") : line) === word) break;
        }
      }
    } else if (
      ";&|()".includes(ch) &&
      !(ch === "&" && (/[<>]/.test(text[i - 1] ?? "") || text[i + 1] === ">"))
    ) {
      flush();
      i++;
    } else {
      cur += ch;
      i++;
    }
  }
  flush();
  return out;
}

// land's forms that land nothing: the queue's listing (RISA-1609). One naming no
// branch lands nothing either: land.sh asks which.
const READ_ONLY = new Set(["--queue"]);

/**
 * The branch of the first land call in COMMAND that could land something, else "".
 */
function landCall(command: string, prdBranch: (topic: string) => string): string {
  for (const c of commands(command)) {
    const m = LAND_CALL.exec(c);
    if (!m || words(m[1]).some((w) => READ_ONLY.has(w))) continue;
    const branch = landBranch(m[1], prdBranch);
    if (branch) return branch;
  }
  return "";
}

// land's options that take a value, skipped when finding the branch.
const VALUED = new Set(["-m", "--tier", "--why", "--fixes", "--skeptic"]);

/** The words of a command's tail, quotes honoured (no escapes beyond that). */
function words(text: string): string[] {
  const out: string[] = [];
  const re = /'([^']*)'|"((?:[^"\\]|\\.)*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

/** The branch a land command names (a bare topic is its prd/ branch), else "". */
function landBranch(tail: string, prdBranch: (topic: string) => string): string {
  const ws = words(tail);
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i] as string;
    if (VALUED.has(w)) {
      i++;
      // --skeptic s1 s2: land takes every verdict id after the first too (RISA-2562).
      if (w === "--skeptic") while (/^s\d+$/.test(ws[i + 1] ?? "")) i++;
    } else if (w === "--resume") continue;
    else if (w.startsWith("-")) continue;
    else if (/^\d*[<>]/.test(w)) break;
    else return w.includes("/") ? w : prdBranch(w);
  }
  return "";
}

/** Whether a tool result line (its JSON record and block) is a permission denial. */
function isDenial(record: TranscriptRecord, block: TranscriptBlock): boolean {
  if (record.toolDenialKind) return true;
  if (record.permissionDecision?.decision === "reject") return true;
  const content =
    typeof block.content === "string"
      ? block.content
      : Array.isArray(block.content)
        ? block.content
            .map((c: { text?: unknown } | null) => (typeof c?.text === "string" ? c.text : ""))
            .join("\n")
        : "";
  return block.is_error === true && DENIAL_TEXT.test(content);
}

/**
 * The denied land calls in one transcript (JSON lines), in order: each with the
 * tool-use id, the time of its denial (the result's, else the call's) and the
 * branch it named.
 */
export function landDenials(
  transcriptText: string,
  {
    prdBranch = (t: string) => branchKinds().branch("prd", t),
  }: { prdBranch?: (topic: string) => string } = {},
): LandDenial[] {
  const calls = new Map<string, LandDenial>();
  const out: LandDenial[] = [];
  const seen = new Set<string>();
  for (const line of (transcriptText ?? "").split("\n")) {
    // Only lines that could hold a land call or its result are parsed.
    if (!line.includes('"tool_use') || (!calls.size && !line.includes(" land"))) continue;
    let record: TranscriptRecord;
    try {
      record = JSON.parse(line);
    } catch {
      // fallback: a torn line in a transcript still being written
      continue;
    }
    const content = record?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "tool_use" && block.name === "Bash") {
        const command = String(block.input?.command ?? "");
        const branch = landCall(command, prdBranch);
        if (branch) calls.set(block.id, { id: block.id, time: record.timestamp ?? "", branch, command });
      } else if (
        block?.type === "tool_result" &&
        calls.has(block.tool_use_id) &&
        !seen.has(block.tool_use_id)
      ) {
        seen.add(block.tool_use_id);
        if (!isDenial(record, block)) continue;
        const call = calls.get(block.tool_use_id) as LandDenial;
        out.push({ ...call, time: record.timestamp || call.time });
      }
    }
  }
  return out;
}

/** A folder's transcripts, its sessions' subagents' too. */
function transcripts(dir: string): string[] {
  const out: string[] = [];
  let ents: { name: string; isDirectory(): boolean; isFile(): boolean }[];
  try {
    ents = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`land-denials: listing ${dir} failed: ${(e as Error).message}`);
    return out;
  }
  for (const e of ents) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...transcripts(path));
    else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(path);
  }
  return out;
}

/**
 * The denied land calls in FOLDERS (names under PROJECTS, Claude Code's projects
 * folder: host.ts claudeProjects and projectFolder), oldest first. With SINCE (a
 * date), a transcript last written before it is skipped, and so is an earlier denial.
 * A call a continuation copy repeats in another file counts once, by its tool-use
 * id, as cost/cost.ts counts a message (RISA-1604).
 */
export function readDenials(
  projects: string,
  folders: string[],
  { since, prdBranch }: { since?: string; prdBranch?: (topic: string) => string } = {},
): LandDenial[] {
  const cutoff = since ? Date.parse(since) : -Infinity;
  const out: LandDenial[] = [];
  const seen = new Set<string>();
  for (const folder of folders)
    for (const file of transcripts(join(projects, folder))) {
      let text: string;
      try {
        if (statSync(file).mtimeMs < cutoff) continue;
        text = readFileSync(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          console.error(`land-denials: reading ${file} failed: ${(e as Error).message}`);
        continue;
      }
      if (!text.includes(" land")) continue;
      for (const d of landDenials(text, prdBranch ? { prdBranch } : {}))
        if (!(Date.parse(d.time) < cutoff) && !seen.has(d.id)) {
          seen.add(d.id);
          out.push(d);
        }
    }
  return out.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

/**
 * The project's transcript folders under PROJECTS: the main checkout's and each of
 * its worktrees' under .loops/ (as projectFolder names them).
 * MAIN is the main checkout.
 */
export function projectFolders(
  projects: string,
  main: string,
  projectFolder: (dir: string) => string,
): string[] {
  const own = projectFolder(main);
  const loops = `${projectFolder(join(main, ".loops"))}-`;
  try {
    return readdirSync(projects).filter((n: string) => n === own || n.startsWith(loops));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`land-denials: listing ${projects} failed: ${(e as Error).message}`);
    return [];
  }
}
