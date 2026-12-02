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

import { branchKinds } from "./config.mjs";

// The result's wording, as Claude Code words a denial.
const DENIAL_TEXT =
  /^(?:Error: )?(?:Permission (?:for this (?:action|command)|to use \S+) (?:was|has been) denied|The user doesn't want to proceed with this tool use|Claude requested permissions to )/;

// `risa land` or `prd.sh land` where a command starts: the line's start, or after
// ; & | ( { or a `then`/`do`, past any VAR=value prefixes.
const LAND_CALL =
  /(?:^|[;&|({\n]|\bthen\b|\bdo\b)\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:(?:bash|sh)\s+)?(?:\S*\/)?(?:risa|prd\.sh)\s+land(?=\s|$)([^;&|\n]*)/;

// land's options that take a value, skipped when finding the branch.
const VALUED = new Set(["-m", "--tier", "--why", "--fixes", "--skeptic"]);

/** The words of a command's tail, quotes honoured (no escapes beyond that). */
function words(/** @type {string} */ text) {
  /** @type {string[]} */
  const out = [];
  const re = /'([^']*)'|"((?:[^"\\]|\\.)*)"|(\S+)/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** The branch a land command names (a bare topic is its prd/ branch), else "". */
function landBranch(/** @type {string} */ tail, /** @type {(topic: string) => string} */ prdBranch) {
  const ws = words(tail);
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (VALUED.has(w)) i++;
    else if (w === "--resume") continue;
    else if (w.startsWith("-")) continue;
    else if (/^\d*[<>]/.test(w)) break;
    else return w.includes("/") ? w : prdBranch(w);
  }
  return "";
}

/** Whether a tool result line (its JSON record and block) is a permission denial. */
function isDenial(/** @type {any} */ record, /** @type {any} */ block) {
  if (record.toolDenialKind) return true;
  if (record.permissionDecision?.decision === "reject") return true;
  const content =
    typeof block.content === "string"
      ? block.content
      : Array.isArray(block.content)
        ? block.content.map((/** @type {any} */ c) => (typeof c?.text === "string" ? c.text : "")).join("\n")
        : "";
  return block.is_error === true && DENIAL_TEXT.test(content);
}

/**
 * The denied land calls in one transcript (JSON lines), in order: each with the
 * time of its denial (the result's, else the call's) and the branch it named.
 * @param {string} transcriptText
 * @param {{ prdBranch?: (topic: string) => string }} [options]
 * @returns {{ time: string, branch: string, command: string }[]}
 */
export function landDenials(transcriptText, { prdBranch = (t) => branchKinds().branch("prd", t) } = {}) {
  /** @type {Map<string, { time: string, branch: string, command: string }>} */
  const calls = new Map();
  const out = [];
  const seen = new Set();
  for (const line of (transcriptText ?? "").split("\n")) {
    // Only lines that could hold a land call or its result are parsed.
    if (!line.includes('"tool_use') || (!calls.size && !line.includes(" land"))) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const content = record?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "tool_use" && block.name === "Bash") {
        const command = String(block.input?.command ?? "");
        const m = LAND_CALL.exec(command);
        if (m)
          calls.set(block.id, { time: record.timestamp ?? "", branch: landBranch(m[1], prdBranch), command });
      } else if (
        block?.type === "tool_result" &&
        calls.has(block.tool_use_id) &&
        !seen.has(block.tool_use_id)
      ) {
        seen.add(block.tool_use_id);
        if (!isDenial(record, block)) continue;
        const call = /** @type {{ time: string, branch: string, command: string }} */ (
          calls.get(block.tool_use_id)
        );
        out.push({ ...call, time: record.timestamp || call.time });
      }
    }
  }
  return out;
}

/** A folder's transcripts, its sessions' subagents' too. */
function transcripts(/** @type {string} */ dir) {
  /** @type {string[]} */
  const out = [];
  let ents;
  try {
    ents = readdirSync(dir, { withFileTypes: true });
  } catch {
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
 * folder: host.mjs claudeProjects and projectFolder), oldest first. With SINCE (a
 * date), a transcript last written before it is skipped, and so is an earlier denial.
 * @param {string} projects
 * @param {string[]} folders
 * @param {{ since?: string, prdBranch?: (topic: string) => string }} [options]
 */
export function readDenials(projects, folders, { since, prdBranch } = {}) {
  const cutoff = since ? Date.parse(since) : -Infinity;
  const out = [];
  for (const folder of folders)
    for (const file of transcripts(join(projects, folder))) {
      let text;
      try {
        if (statSync(file).mtimeMs < cutoff) continue;
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      if (!text.includes(" land")) continue;
      for (const d of landDenials(text, prdBranch ? { prdBranch } : {}))
        if (!(Date.parse(d.time) < cutoff)) out.push(d);
    }
  return out.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

/**
 * The project's transcript folders under PROJECTS: the main checkout's and each of
 * its worktrees' under .loops/ (as projectFolder names them).
 * @param {string} projects
 * @param {string} main the main checkout
 * @param {(dir: string) => string} projectFolder
 */
export function projectFolders(projects, main, projectFolder) {
  const own = projectFolder(main);
  const loops = `${projectFolder(join(main, ".loops"))}-`;
  try {
    return readdirSync(projects).filter((n) => n === own || n.startsWith(loops));
  } catch {
    return [];
  }
}
