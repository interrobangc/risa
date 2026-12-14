// machine-file-guard.ts: the calls a recorded session may not make because they print the
// machine config whole (RISA-3937). ~/.risa/machine.json carries `hub.url`, whose URL holds
// the hub database's password, and a session that prints the file puts that password in its
// transcript. Refused: a Read of the file (`~/.risa/machine.json`, any `…/.risa/machine.json`,
// or RISA_MACHINE_CONFIG's file), and a Bash stage whose command (after wrappers like `sudo`)
// prints a file operand whole (`cat`, `less`, `head`, …), or is `jq` with no filter, `.` or a
// filter naming the hub, or a grep for the hub or its URL, with the file as an operand or
// a `<` redirect. Substitutions, groups and `sh -c` text are read as commands of their own.
// A command that only passes the path along (`risa … --machine <file>`, `node … <file>`
// reading one key, `jq .lanes <file>`) passes. The refusal names `risa machine show`, the
// settings with every URL's password masked (config/machine-show.ts). The context hook
// (context.mjs runHook) runs it as its own process on each PreToolUse Read call (`read`:
// stdin is the file path) and Bash call (`bash`: stdin is the command) and denies what it
// refuses: no module a project runs from node_modules may reach a .ts file.
//
//   node machine-file-guard.ts read|bash   the refusal for the path or command on stdin, or nothing

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { base, commandWords, parse, shellText } from "./kill-guard.ts";
import { splitJoined } from "./stdin-guard.ts";

/** Why a print of the machine file is refused, and the safe way to see the settings. */
export const MACHINE_REFUSAL =
  "~/.risa/machine.json holds the hub database's password (hub.url), and printing the file puts it in this transcript: `risa machine show` prints the settings with the password masked (or read one other key, `jq .lanes ~/.risa/machine.json`)";

/** The commands that print a file operand whole. */
const PRINTERS = new Set([
  "cat",
  "bat",
  "batcat",
  "less",
  "more",
  "most",
  "head",
  "tail",
  "tac",
  "nl",
  "pr",
  "fold",
  "view",
  "strings",
  "xxd",
  "od",
  "hexdump",
  "base64",
  "json_pp",
  "jless",
  "fx",
  "gron",
  "yq",
]);
/** The commands that print the lines matching a pattern. */
const GREPS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "zgrep"]);
/** A jq filter or grep pattern that reaches the hub's URL. */
const HUB = /hub|url|postgres|password|@/i;

type Env = Record<string, string | undefined>;

/** PATH with `~`, `$HOME` and `${HOME}` spelled out. */
function expand(path: string, env: Env): string {
  const home = env.HOME || homedir();
  return path
    .replace(/^~(?=\/|$)/, home)
    .replace(/^\$\{HOME\}/, home)
    .replace(/^\$HOME(?![A-Za-z0-9_])/, home);
}

/** Whether PATH names the machine config: any `.risa/machine.json`, or RISA_MACHINE_CONFIG's file. */
export function isMachineFile(path: string, env: Env = process.env): boolean {
  const full = expand(path.trim(), env);
  if (!full) return false;
  // normalized first, so `~/.risa/./machine.json` names it too
  if (/(^|\/)\.risa\/machine\.json$/.test(resolve(full))) return true;
  const set = env.RISA_MACHINE_CONFIG;
  return Boolean(set) && resolve(full) === resolve(expand(set as string, env));
}

/** Why a Read of PATH is refused, or null. */
export function readRefusal(path: string, env: Env = process.env): string | null {
  return isMachineFile(path, env) ? MACHINE_REFUSAL : null;
}

/** The operands of the command at WORDS[at]: its later words, a redirect's `<` dropped. */
const operands = (words: string[], at: number) =>
  words.slice(at + 1).map((w) => (/^\d*<(?!<)/.test(w) ? w.replace(/^\d*</, "") : w));

/**
 * Whether a jq call's ARGS print the file whole or its hub: no filter, or any word that is `.` or
 * names the hub. Any word, not the first: an option's value (`--indent 2 .`) would hide the filter.
 */
function jqPrintsHub(args: string[], env: Env): boolean {
  const plain = args.filter((a) => !a.startsWith("-") && !isMachineFile(a, env));
  return plain.length === 0 || plain.some((a) => a.trim() === "." || HUB.test(a));
}

/** Whether a grep call's ARGS print the hub's line: a pattern naming it, or one matching every line. */
function grepPrintsHub(args: string[], env: Env): boolean {
  const plain = args.filter((a) => !a.startsWith("-") && !isMachineFile(a, env));
  const pattern = plain[0] ?? "";
  return /^(|\.|\.\*|\^|\$)$/.test(pattern) || HUB.test(pattern);
}

function refusal(command: string, env: Env, depth: number): string | null {
  if (depth > 8) return null;
  for (const pipeline of parse(command)) {
    for (const parsed of pipeline) {
      // a redirect joined to a word (`cat<file`) split off first, as stdin-guard reads it
      const stage = { ...parsed, words: splitJoined(parsed), cuts: undefined };
      const names = commandWords(stage);
      const name = names.at(-1) ?? "";
      const at = stage.words.findIndex((w) => base(w) === name);
      if (at >= 0) {
        const args = operands(stage.words, at);
        const named = args.some((a) => isMachineFile(a, env));
        if (named) {
          if (PRINTERS.has(name)) return MACHINE_REFUSAL;
          if (name === "jq" && jqPrintsHub(args, env)) return MACHINE_REFUSAL;
          if (GREPS.has(name) && grepPrintsHub(args, env)) return MACHINE_REFUSAL;
        }
      }
      const inner = shellText(stage, names);
      for (const text of [...stage.subs, ...(inner === null ? [] : [inner])]) {
        const why = refusal(text, env, depth + 1);
        if (why) return why;
      }
    }
  }
  return null;
}

/** Why the Bash COMMAND is refused (it prints the machine config whole), or null when it may run. */
export function bashRefusal(command: string, env: Env = process.env): string | null {
  return refusal(command, env, 0);
}

if (isMain(import.meta.url)) {
  const text = readFileSync(0, "utf8");
  const why = process.argv[2] === "read" ? readRefusal(text) : bashRefusal(text);
  if (why) process.stdout.write(why);
}
