// Whether a session's command only waits (cut from live-work.ts, RISA-5335): its text is parted into the commands the
// shell runs, and each must be a wait, or on a list of what is over at once or only reads a wait's output. Any other
// counts as work, wherever it stands: a lane wrongly kept costs little, one wrongly ended costs its run. Pure.
import {
  commandsIn,
  expands,
  plainWords,
  SUBSTITUTES,
  unquote,
  withoutComments,
  wordsOf,
} from "./shell-text.ts";
import type { ShellCommand } from "./shell-text.ts";

/** A wait's call in a command with its words plain. */
const WAIT_CALL =
  /(?:\bprd(?:\.sh)?|\brisa|\bcli\.ts)\s+(?:(?:watch|ask|messages)\b.*\s--wait\b|wait\s+any\b)/;

/** A shell given its script, or an `eval`: `bash -c`, `/bin/zsh -lc`, `zsh -c eval`. */
const SHELL = /^(?:\S*\/)?(?:(?:ba|z|da|k)?sh(?:\s+-\w+)+(?:\s+eval)?|eval)(?=\s|$)\s*/;

/** What may stand before a command's name: a group's braces, redirects and assignments. */
const LEAD = /^(?:[{}](?=\s|$)|(?:\d*|&)[<>]{1,3}[&|]?\s*[^\s<>]+|\w+\+?=[^\s]*)\s*/;

/**
 * Over at once, or no work of its own: what sessions write round a wait (2150 of their commands read, 2026-12-25). The
 * shell's `wait` waits for the text's other commands, each judged itself; a followed file (`tail -f`) never ends.
 */
const QUICK = new RegExp(
  `^(?:${[
    "cd|pwd|true|false|:|exit|echo|printf|export|unset|set|mkdir|touch|rm|cat|date|test|\\[|wait|sleep|ls|head|grep|wc",
    "tail(?!.*\\s-(?:\\w*[fF]|-follow))",
    "git\\s+(?:-C\\s+\\S+\\s+)?(?:fetch|log|status|show|diff|rev-parse|merge-tree)",
    "(?:\\S*\\/)?risa\\s+(?:ask|messages?|report|backlog|job\\s+(?:start|list|show|watch))",
  ].join("|")})(?=\\s|$)`,
);

/** What only reads or keeps the output piped to it. */
const READER =
  /^(?:\/(?:usr\/)?bin\/)?(?:tee|cat|head|tail|grep|jq|sort(?!.*--compress)|uniq|wc|cut|tr|nl|column|fold)(?=\s|$)/;

/** A sed script that only prints, drops or swaps text: `5p`, `1,20p`, `s/a/b/g`. Its `e` runs a command. */
const SED_SCRIPT =
  /^(?:(?:\d+|\$)(?:,(?:\d+|\$))?[pdq]|s([/|#,])(?:\\.|(?!\1)[^\\\n])*\1(?:\\.|(?!\1)[^\\\n])*\1[gpI\d]*)$/;

/** Whether COMMAND, a `sed` or an `awk` fed by a pipe, only filters: its program can run no command. */
function filters(command: ShellCommand): boolean {
  const [name, ...rest] = wordsOf(command.raw.replace(/\s(?:\d*|&)>{1,2}(?:&\d|\s*[^\s<>&]+)/g, " "));
  const words = rest.map(unquote);
  if (/^(?:\/usr\/bin\/)?sed$/.test(name ?? ""))
    return words.length > 0 && words.every((w) => /^-[nEre]+$/.test(w) || SED_SCRIPT.test(w));
  if (!/^(?:\/usr\/bin\/)?awk$/.test(name ?? "")) return false;
  const program = words.filter((w) => !/^-F./.test(w));
  return program.length === 1 && !/^-|system|getline|[|@]/.test(program[0]);
}

/** What COMMAND is: a wait, nothing that counts, or work. */
function kindOf(command: ShellCommand): "wait" | "nothing" | "work" {
  if (WAIT_CALL.test(command.plain)) return "wait";
  let plain = command.plain.trim();
  while (LEAD.test(plain)) plain = plain.replace(LEAD, "");
  if (SHELL.test(plain)) {
    // The script is read as its own shell reads it (RISA-5362); what the outer one expands in it, by the caller.
    if (wordsOf(command.raw).some((w) => unquote(w) !== w && onlyWaits(unquote(w)))) return "wait";
    // As ps prints it, the script's quotes are gone.
    plain = plain.replace(SHELL, "");
    if (!plain) return "work";
  }
  if (!plain || QUICK.test(plain)) return "nothing";
  return command.piped && (READER.test(plain) || filters(command)) ? "nothing" : "work";
}

/** A heredoc's text, QUOTED or not, with what follows its mark on the line kept: it is the wait's input, no command. */
const heredoc = (quoted: boolean) =>
  new RegExp(`<<-?[ ]*${quoted ? `(['"])` : "()"}(\\w+)\\1([^\\n]*)\\n(?:[^\\n]*\\n)*?\\s*\\2(?=\\n|$)`, "g");

/**
 * COMMAND without its heredocs' text and its comments, whatever quotes are in them (RISA-5334). A `#` inside a
 * quoted word is none. A heredoc whose text runs a command counts as one chained there.
 */
const withoutText = (command: string): string =>
  withoutComments(
    command
      .replace(heredoc(true), "$3")
      .replace(heredoc(false), (all, _quote, _mark, rest) => (expands(all) ? `${rest}; $(:)` : rest)),
  );

/**
 * Whether a command only waits (`watch … --wait`, `ask … --wait`, `messages … --wait`, `wait any`): one of its commands
 * is a wait, a quoted script's too, and none is work, before it, after it or beside it. A question's text is no
 * command (RISA-5333); one the shell runs a command to expand is work.
 */
export function onlyWaits(command: string | null | undefined): boolean {
  const text = withoutText((command ?? "").replace(/\\\n/g, " "));
  if (SUBSTITUTES.test(plainWords(text))) return false;
  const kinds = commandsIn(text).map(kindOf);
  return kinds.includes("wait") && !kinds.includes("work");
}
