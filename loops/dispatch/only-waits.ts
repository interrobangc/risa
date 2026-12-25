// Whether a session's command only waits (cut from live-work.ts, RISA-5335): its text is parted into the commands the
// shell runs, and each must be a wait, or on a list of what is over at once or only filters text. Any other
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

/** Risa's front door as a command names it: `risa`, `risa prd`, `pnpm prd`, `node …/cli.ts`, `bash …/bin/risa`. */
const RISA =
  "(?:(?:\\S*\\/)?(?:node(?:\\s+-\\S+)*\\s+|(?:ba|z)?sh\\s+)|pnpm(?:\\s+-\\S+)*\\s+)?(?:\\S*\\/)?(?:risa(?:\\s+prd)?|prd(?:\\.sh)?|cli\\.ts)\\s+";
const WAIT = new RegExp(`^${RISA}(?:(?:watch|ask|messages)\\b.*\\s--wait\\b|wait\\s+any\\b)`);

/**
 * What runs the command after it: `timeout 60`, `nohup`, `env A=1`. An option is read one way only, a bare `-k` or `-s`
 * with its value: read two ways, a run of them backtracks for seconds (RISA-5414).
 */
const RUNNER =
  /^(?:nohup|time|command|exec|env|!|npx|pnpm(?:\s+-\S+)*\s+exec|caffeinate(?:\s+-\w+)*|timeout(?:\s+(?:-[ks]\s+\S+|(?!-[ks]\s)-\S+))*\s+[\d.]+[smhd]?)(?=\s|$)/;
const ASSIGNS = /^\w+\+?=/;
const SHELL = /^(?:\S*\/)?(?:ba|z|da|k)?sh$/;

/**
 * Over at once, or no work of its own: what sessions write round a wait (2150 of their commands read, 2026-12-25), and
 * what reads or keeps its output. The shell's `wait` waits for the text's other commands, each judged itself; a
 * followed file (`tail -f`) never ends, and a long `sleep` is no step.
 */
const QUICK = new RegExp(
  `^(?:${[
    "cd|pwd|true|false|:|exit|echo|printf|export|unset|set|mkdir|touch|rm|cp|mv|date|test|\\[|\\[\\[|wait|ls",
    "sleep(?=\\s+(?:[1-5]?\\d|60)(?:\\.\\d+)?s?$)|(?:source|\\.)(?=\\s+\\S*\\.env$)",
    "(?:\\/(?:usr\\/)?bin\\/)?(?:tee|cat|head|grep|jq|uniq|wc|cut|tr|nl|column|fold)",
    "(?:\\/(?:usr\\/)?bin\\/)?(?:sort(?!.*--compress)|tail(?!.*\\s-(?:\\w*[fF]|-follow)))",
    "git\\s+(?:-C\\s+\\S+\\s+)?(?:fetch|log|status|show|diff|rev-parse|merge-tree)",
  ].join("|")})(?=\\s|$)|^${RISA}(?:ask|messages?|report|backlog|job\\s+(?:start|list|show|watch))(?=\\s|$)`,
);

/** A sed command that only prints, drops or swaps text, with the `;` after it: `1,20p`, `/x/d`, `s/a/b/g`. */
const SED =
  /^\s*(?:(?:\d+|\$|\/(?:\\.|[^/\\\n])*\/)(?:,(?:\d+|\$|\/(?:\\.|[^/\\\n])*\/))?)?\s*(?:[pdq]|s([/|#,])(?:\\.|(?!\1)[^\\\n])*\1(?:\\.|(?!\1)[^\\\n])*\1[gpI\d]*)\s*(?:;|$)/;

/** SCRIPT, a sed's, without the commands it can be read to have: empty when none can run a command (its `e`). */
function unreadSed(script: string): string {
  let rest = script;
  while (rest && SED.test(rest)) rest = rest.replace(SED, "");
  return rest;
}

/** Whether WORD is just the text it shows: single quotes, or nothing the shell puts something else in for. */
const literal = (word: string): boolean =>
  /^'[^']*'$/.test(word) || !/[$`]/.test(word.replace(/\\[\s\S]/g, ""));

/** Whether WORDS, a `sed` or an `awk` with what it is given, only filter: a program that can run a command is work. */
function filters([name, ...rest]: string[]): boolean {
  const tool = /^(?:\/usr\/bin\/)?(sed|awk)$/.exec(name ?? "")?.[1];
  if (!tool) return false;
  const programs: string[] = [];
  while (rest.length && /^-/.test(rest[0])) {
    const option = rest.shift() as string;
    if (tool === "sed" && /^-[nEr]*e$/.test(option)) programs.push(rest.shift() ?? "$");
    else if (tool === "awk" && /^-F/.test(option)) {
      if (option === "-F") rest.shift();
    } else if (tool === "awk" || !/^-[nEr]+$/.test(option)) return false;
  }
  if (!programs.length) programs.push(rest.shift() ?? "$");
  if (!programs.every(literal) || rest.some((w) => /^-/.test(w))) return false;
  if (tool === "sed") return programs.every((p) => !unreadSed(unquote(p)));
  // A pattern at its start may hold a `|`; anywhere else one can be a pipe to a command.
  const program = unquote(programs[0])
    .replace(/^\s*\/(?:\\.|[^/\\\n])*\//, "")
    .replaceAll("||", "");
  return !/system|getline|[|@]/.test(program);
}

/** The script WORDS give a shell (`bash -c '…'`, `eval '…'`), as it reads it, or null: none, or its quotes are gone. */
function scriptOf(words: string[]): string | null {
  let at = 1;
  if (words[0] !== "eval") {
    if (!SHELL.test(words[0] ?? "")) return null;
    let given = false;
    for (; /^(?:[-+]|--)\w/.test(words[at] ?? ""); at++) {
      given ||= /^-\w*c/.test(words[at]);
      if (/^(?:[-+]\w*o|--(?:rcfile|init-file))$/.test(words[at])) at++;
    }
    if (!given) return null;
    if (words[at] === "eval") at++;
  }
  // An eval joins all it is given.
  const given = words[0] === "eval" ? words.slice(at) : words.slice(at, at + 1);
  return given.every((w) => unquote(w) === w) ? null : given.map(unquote).join(" ");
}

/** What COMMAND is: a wait, nothing that counts, or work. */
function kindOf(command: string): "wait" | "nothing" | "work" {
  let words = wordsOf(command);
  for (let lead = 1; lead && words.length;) {
    lead = /^[{}]$/.test(words[0]) || ASSIGNS.test(words[0]) ? 1 : 0;
    const runner = lead ? null : RUNNER.exec(words.join(" "));
    if (runner) lead = runner[0].split(/\s+/).length;
    words = words.slice(lead);
  }
  if (!words.length) return "nothing";
  // The script is read as its own shell reads it (RISA-5362); what the outer one expands in it, by the caller.
  const script = scriptOf(words);
  if (script !== null) return onlyWaits(script) ? "wait" : "work";
  // As ps prints it, a script's quotes are gone.
  if (SHELL.test(words[0]) && /^-\w*c$/.test(words[1] ?? ""))
    words = words.slice(words[2] === "eval" ? 3 : 2);
  const plain = words.map(plainWords).join(" ");
  if (WAIT.test(plain)) return "wait";
  // A quoted flag is one too: `tail "-f"`.
  const shown = words.map((w) => (literal(w) ? unquote(w).replace(/\s/g, "_") : plainWords(w))).join(" ");
  return QUICK.test(shown) || filters(words) ? "nothing" : "work";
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
