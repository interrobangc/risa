// Landings Claude Code's permission layer refused: they never reach land.sh, so
// its run log can't count them (RISA-1545). A denial is a Bash tool call whose
// command runs `risa land` or `prd.sh land` and whose tool result is a permission
// denial: the auto mode classifier's, a permission rule's, or the user's
// rejection. How a transcript says so is providers' (its door's `refused`).
//
//   landDenials(log)                  → the denials in one transcript
//   readDenials(folders, { since })   → over the project's folders
import { join } from "node:path";

import { branchKinds } from "../config/config.ts";
import { accountsProgram } from "../providers/door.ts";

/** A denied land call: its tool-use id, the time of its denial, the branch it named and the command. */
export type LandDenial = { id: string; time: string; branch: string; command: string };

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
const VALUED = new Set(["-m", "--tier", "--why", "--fixes", "--skeptic", "--order", "--local-check"]);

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

/**
 * The denied land calls in one session LOG, in order: each with the
 * tool-use id, the time of its denial (the result's, else the call's) and the
 * branch it named. TEXT stands in for the log's content.
 */
export function landDenials(
  log: string,
  {
    prdBranch = (t: string) => branchKinds().branch("prd", t),
  }: { prdBranch?: (topic: string) => string } = {},
  text?: string,
): LandDenial[] {
  const branchOf = (command: string) => landCall(command, prdBranch);
  const ask = { wanted: (command: string) => branchOf(command) !== "", hint: " land" };
  return accountsProgram()
    .wrote.refused(log, ask, text)
    .map((r) => ({ ...r, branch: branchOf(r.command) }));
}

/**
 * The denied land calls in FOLDERS (projectFolders'), oldest first. With SINCE (a
 * date), a transcript last written before it is skipped, and so is an earlier denial.
 * A call a continuation copy repeats in another file counts once, by its tool-use
 * id, as usage/rows.ts counts a message (RISA-1604).
 */
export function readDenials(
  folders: string[],
  { since, prdBranch }: { since?: string; prdBranch?: (topic: string) => string } = {},
): LandDenial[] {
  const { wrote } = accountsProgram();
  const cutoff = since ? Date.parse(since) : -Infinity;
  const out = new Map<string, LandDenial>();
  for (const log of folders.flatMap((folder) => wrote.under(folder, since ? cutoff : 0))) {
    let denials: LandDenial[];
    try {
      denials = landDenials(log, prdBranch ? { prdBranch } : {});
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`land-denials: reading ${log} failed: ${(e as Error).message}`);
      continue;
    }
    for (const d of denials) if (!(Date.parse(d.time) < cutoff) && !out.has(d.id)) out.set(d.id, d);
  }
  return [...out.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

/** The transcript folders under ROOT of the main checkout MAIN and of each of its worktrees under .loops/. */
export function projectFolders(root: string, main: string): string[] {
  const { wrote } = accountsProgram();
  return [
    join(root, wrote.folderName(main)),
    ...wrote.folders(root, join(main, ".loops")).map((f) => f.folder),
  ];
}
