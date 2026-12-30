// Whether a command is a check heavy enough to wait its turn for a lease (RISA-5772): a job that
// starts one queues it. Light, and free to run beside the queue: tests and
// lint on files named one by one. Heavy: a test run or a lint that names a folder, a filter or
// nothing, a type check, a build, and the project's own whole checks. Only the command's words are
// read, with the scripts of the package it runs in: what a script file of its own starts isn't known.

/** What the judge asks of the project. */
export type Project = {
  /** The body of the script NAME of the package in folder DIR (null: the one the command runs in); null when there is none. */
  scriptOf: (name: string, dir: string | null) => string | null;
  /** The project's own whole checks, as typed (its config's `check`, `staticCheck` and the like). */
  whole: string[];
};

/** More files than this named to one run aren't the changed code's own tests. */
const MOST_FILES = 10;
/** How deep scripts may start scripts. */
const DEEPEST = 8;

const SHELL = /^(?:.*\/)?(?:ba|z|da)?sh$/;
const RUNNER = /^(?:npx|bunx|pnpx)$/;
const PACKAGER = /^(?:pnpm|npm|yarn|bun)$/;
const BEFORE = /^(?:command|exec|nohup|time|nice|env|caffeinate)$/;
/** A script's name that says it is a check, where its body doesn't. */
const CHECK_NAME = /^(?:build|check|lint|static|test|typecheck)(?::|$)/;
const TESTS = /^(?:vitest|jest|mocha|ava|playwright|cypress)$/;
const LINTS = /^(?:eslint|biome|oxlint|stylelint)$/;
const TYPES = /^(?:tsc|tsgo|vue-tsc)$/;
const BUILDS = /^(?:webpack|rollup|turbo|nx|gradlew|gradle|xcodebuild|tsup)$/;
const BUILDS_BY_WORD = /^(?:vite|next|astro|react-router|remix|cargo)$/;
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)(?::\d+)?$/;
/** Risa's commands that wait their turn themselves. */
const OWN_TURN = /^(?:check|check-and-land|land|browser|lease)$/;

/** TEXT's simple commands, each its words with their quotes gone; an operator of the shell ends one. */
export function commandsOf(text: string): string[][] {
  const out: string[][] = [[]];
  let word: string | null = null;
  const end = () => {
    if (word !== null) out.at(-1)!.push(word);
    word = null;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== c; j++) {
        if (c === '"' && text[j] === "\\") j++;
        word = (word ?? "") + (text[j] ?? "");
      }
      word ??= "";
      i = j;
    } else if (c === "\\") word = (word ?? "") + (text[++i] ?? "");
    else if (
      /[;&|\n(){}]/.test(c) &&
      !(c === "&" && /[<>]/.test(text[i - 1] ?? "")) &&
      !/[${]/.test(word ?? "")
    ) {
      end();
      if (out.at(-1)!.length) out.push([]);
    } else if (/\s/.test(c)) end();
    else word = (word ?? "") + c;
  }
  end();
  return out.filter((words) => words.length);
}

/** Of a run's WORDS after its program, whether they name files one by one, and nothing wider. */
function namesFiles(words: string[]): boolean {
  let files = 0;
  for (const [i, word] of words.entries()) {
    if (word.startsWith("-") || /^\d*[<>]/.test(word)) continue;
    if (SOURCE.test(word) && !/[*?]/.test(word)) files++;
    // A folder, a glob or a filter; the word after an option may be its value.
    else if (/[/*]|^\.+$/.test(word) && !/^(?:-|\d*>)/.test(words[i - 1] ?? "")) return false;
  }
  return files > 0 && files <= MOST_FILES;
}

/** What a command is: heavy, light, one that waits its turn itself, or null: nothing known of it. */
type Weight = "heavy" | "light" | "own turn" | null;

/** The heaviest of WEIGHTS; one that waits its turn itself comes first, as a lease round it would be a second. */
const heaviest = (weights: Weight[]): Weight =>
  (["own turn", "heavy", "light"] as const).find((w) => weights.includes(w)) ?? null;

/** Under pnpm and its like: the words after its own options, the folder it is sent to, and whether it runs in other packages. */
function pastOptions(words: string[]): { rest: string[]; dir: string | null; elsewhere: boolean } {
  let [i, dir, elsewhere] = [0, null as string | null, false];
  for (; i < words.length && words[i]!.startsWith("-"); i++) {
    const word = words[i]!;
    if (/^(?:-r|--recursive|--filter=.*|--workspaces?)$/.test(word)) elsewhere = true;
    else if (/^(?:-F|--filter|-w=?|--workspace)$/.test(word) && word !== "-w") {
      elsewhere = true;
      i++;
    } else if (/^(?:-C|--dir|--prefix|--cwd)$/.test(word)) dir = words[++i] ?? null;
  }
  return { rest: words.slice(i), dir, elsewhere };
}

function weightOf(words: string[], project: Project, depth: number): Weight {
  if (depth > DEEPEST) return null;
  const text = words.join(" ");
  if (project.whole.some((w) => w.trim() === text)) return "heavy";
  const [first = "", ...args] = words;
  const again = (rest: string[]) => weightOf(rest, project, depth + 1);
  if (/^\w+=/.test(first)) return again(args);
  if (BEFORE.test(first)) {
    const at = args.findIndex((a) => !/^(?:-|\d+$|\w+=)/.test(a));
    return at < 0 ? null : again(args.slice(at));
  }
  const program = first.split("/").at(-1)!;
  if (SHELL.test(first)) {
    if (/^lease(?:-run)?\.sh$/.test(args[0]?.split("/").at(-1) ?? "")) return "own turn";
    const at = args.findIndex((a) => /^-\w*c$/.test(a));
    return at < 0 || !args[at + 1] ? null : weigh(args[at + 1]!, project, depth + 1);
  }
  if (program === "risa")
    return OWN_TURN.test(args.find((a) => !a.startsWith("-")) ?? "") ? "own turn" : null;
  if (RUNNER.test(program)) return again(args.slice(args.findIndex((a) => !a.startsWith("-"))));
  if (PACKAGER.test(program)) {
    const { rest, dir, elsewhere } = pastOptions(args);
    if (rest[0] === "exec" || rest[0] === "dlx" || rest[0] === "x")
      return again(rest.slice(rest[1] === "--" ? 2 : 1));
    const [name = "", ...more] = rest[0] === "run" ? rest.slice(1) : rest;
    const body = elsewhere ? null : project.scriptOf(name === "t" ? "test" : name, dir);
    const extra = more.filter((a) => a !== "--").map((a) => `'${a.replaceAll("'", "'\\''")}'`);
    const known = body === null ? null : weigh([body, ...extra].join(" "), project, depth + 1);
    if (known) return known;
    // A tool of the project's, by its bare name (`pnpm vitest run x`), else a script known by its name alone.
    if (body === null && !elsewhere) {
      const tool = again(rest);
      if (tool) return tool;
    }
    if (body === null && !elsewhere) return null;
    return CHECK_NAME.test(name) ? (namesFiles(more) ? "light" : "heavy") : null;
  }
  if (args.some((a) => /^(?:--version|-v|--help|-h)$/.test(a))) return "light";
  if (program === "node") {
    if (args.includes("--test")) return namesFiles(args) ? "light" : "heavy";
    return null;
  }
  if (TESTS.test(program)) {
    if (/^(?:list|init|install|show-report)$/.test(args[0] ?? "")) return "light";
    return args[0] !== "related" && namesFiles(args) ? "light" : "heavy";
  }
  if (LINTS.test(program)) return namesFiles(args) ? "light" : "heavy";
  if (TYPES.test(program) || BUILDS.test(program)) return "heavy";
  if (BUILDS_BY_WORD.test(program)) return args[0] === "build" ? "heavy" : null;
  return null;
}

const weigh = (text: string, project: Project, depth: number): Weight =>
  heaviest(commandsOf(text).map((words) => weightOf(words, project, depth)));

/** Whether CMD, a command's words, is heavy in PROJECT and waits no turn of its own. */
export const isHeavy = (cmd: string[], project: Project): boolean => weightOf(cmd, project, 0) === "heavy";
