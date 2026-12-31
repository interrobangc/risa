// Whether a command is a check heavy enough to wait its turn for a lease (RISA-5772): a job that
// starts one queues it. Light, and free to run beside the queue: tests and
// lint on files named one by one, and formatting them. Heavy: any of these that names a folder, a filter or
// nothing, a type check, a build, and the project's own whole checks. Only the command's words are
// read, with the scripts of the package it runs in: what a script file of its own starts isn't known.
// A session's own shell is held to the same (RISA-6020): heavyRefusal, for the hook on its calls.
import { shellWord } from "../shared/rerun-words.ts";
import { closeParen, closeTick, heredocEnd, heredocWord } from "../shared/shell-text.ts";

/** What the judge asks of the project. */
export type Project = {
  /** The body of the script NAME of the package in folder DIR, from the one the command starts in; null when there is none. */
  scriptOf: (name: string, dir: string) => string | null;
  /** Whether PATH, from the folder DIR, is a file. */
  isFile: (path: string, dir: string) => boolean;
  /** The project's own whole checks, as typed (its config's `check`, `staticCheck` and the like). */
  whole: string[];
  /** The project's own light checks, as typed (its config's `commands.light`): never heavy, whatever follows them. */
  light?: string[];
  /** The project's own heavy commands whose words don't tell (its config's `commands.heavy`), each one plain command: heavy, whatever follows it, but for a light one. */
  heavy?: string[];
  /** Whether a run on what a variable or a substitution names passes for light: what it names can't be read here. */
  lenient?: boolean;
};

/** More files than this named to one run aren't the changed code's own tests. */
const MOST_FILES = 10;
/** How deep scripts may start scripts. */
const DEEPEST = 8;

const SHELL = /^(?:.*\/)?(?:ba|z|da)?sh$/;
const RUNNER = /^(?:npx|bunx|pnpx)$/;
const PACKAGER = /^(?:pnpm|npm|yarn|bun)$/;
const BEFORE = /^(?:command|exec|eval|nohup|time|g?timeout|nice|env|caffeinate|xargs)$/;
/** A script's name that says it is a check, where its body doesn't. */
const CHECK_NAME = /^(?:build|check|fmt|format|lint|static|test|typecheck)(?::|$)/;
/** Of those, the ones that check only the files they are given. */
const BY_FILES = /^(?:fmt|format|lint|test)(?::|$)/;
const TESTS = /^(?:vitest|jest|mocha|ava|playwright|cypress)$/;
const LINTS = /^(?:eslint|biome|oxlint|stylelint)$/;
const FORMATS = /^(?:prettier|dprint|oxfmt)$/;
const TYPES = /^(?:tsc|tsgo|vue-tsc)$/;
const BUILDS = /^(?:webpack|rollup|turbo|nx|gradlew|gradle|xcodebuild|tsup)$/;
const BUILDS_BY_WORD = /^(?:vite|next|astro|react-router|remix|cargo)$/;
/** The tools with commands of their own before what they run on. */
const TOOL_WORDS: Record<string, RegExp> = {
  vitest: /^(?:run|watch|dev|bench)$/,
  playwright: /^test$/,
  cypress: /^run$/,
  biome: /^(?:check|lint|ci|format)$/,
  dprint: /^(?:check|fmt)$/,
};
const anyOf = (option: RegExp) => (args: string[]) => args.some((a) => option.test(a));
/** When a tool only says something of itself or its setup, no check. */
const SAYS: [tool: RegExp, only: (args: string[]) => boolean][] = [
  [TYPES, anyOf(/^(?:--(?:showConfig|listFilesOnly|init|all|clean)|-v)$/)],
  [LINTS, anyOf(/^--(?:print-config|inspect-config|env-info|init)$/)],
  [FORMATS, anyOf(/^--(?:find-config-path|file-info|support-info)(?:=|$)/)],
  [/^xcodebuild$/, anyOf(/^-(?:list|showsdks|showBuildSettings|showdestinations|version)$/)],
  [
    /^gradlew?$/,
    (args) =>
      args.length > 0 &&
      args.every(
        (a, i) =>
          /^(?:-.*|tasks|projects|properties|dependencies)$/.test(a) ||
          /^(?:-[pbcg]|--(?:configuration|console|group|property|project-dir|build-file))$/.test(
            args[i - 1] ?? "",
          ),
      ),
  ],
  [/^(?:nx|turbo)$/, ([first = ""]) => /^(?:graph|show|list|report|ls|login|link)$/.test(first)],
];
/** A shell's words before a command. */
const KEYWORD = /^(?:if|then|else|elif|while|until|do|!)$/;
/** Risa's commands that wait their turn themselves. */
const OWN_TURN = /^(?:check|check-and-land|land|browser|lease)$/;

/** A simple command: its words, their quotes gone, and where each stands in the text (its start and its end). */
type Piece = { words: string[]; spans: [number, number][] };

/**
 * TEXT's simple commands, in order; an operator of the shell ends one. A comment and a heredoc's body are no
 * commands, but for the substitutions in a body whose delimiter isn't quoted. A substitution's are its own, before
 * the command it stands in, quoted or not; there it stays a word's part, as typed. BASE is where TEXT starts in the whole.
 */
function piecesOf(text: string, base = 0): Piece[] {
  const out: Piece[] = [{ words: [], spans: [] }];
  let word: string | null = null;
  let from = 0;
  let docs: { delim: string; dash: boolean; quoted: boolean }[] = [];
  const add = (more: string, at: number) => {
    if (word === null) from = at;
    word = (word ?? "") + more;
  };
  const end = (at: number) => {
    if (word !== null) {
      out.at(-1)!.words.push(word);
      out.at(-1)!.spans.push([base + from, base + at]);
    }
    word = null;
  };
  const cut = () => {
    if (out.at(-1)!.words.length) out.push({ words: [], spans: [] });
  };
  /** The end of the substitution at I, its commands taken; null where none starts. */
  const substitution = (i: number, quoted: boolean): number | null => {
    const tick = text[i] === "`";
    if (!tick && !(text[i + 1] === "(" && (quoted ? "$" : "$<>").includes(text[i]!))) return null;
    const start = i + (tick ? 1 : 2);
    const close = tick ? closeTick(text, start) : closeParen(text, start);
    out.splice(-1, 0, ...piecesOf(text.slice(start, close), base + start));
    return Math.min(close, text.length - 1);
  };
  /** The substitutions in the heredoc's body from START to STOP, their commands taken: a quote is plain text there. */
  const body = (start: number, stop: number) => {
    for (let i = start; i < stop; i++)
      if (text[i] === "\\") i++;
      else i = substitution(i, true) ?? i;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const close = c === "'" || c === '"' ? null : substitution(i, false);
    if (close !== null) {
      add(text.slice(i, close + 1), i);
      i = close;
    } else if (c === "'" || c === '"') {
      add("", i);
      let j = i + 1;
      for (; j < text.length && text[j] !== c; j++) {
        const inner = c === '"' ? substitution(j, true) : null;
        if (inner !== null) {
          add(text.slice(j, inner + 1), i);
          j = inner;
          continue;
        }
        if (c === '"' && text[j] === "\\") j++;
        add(text[j] ?? "", i);
      }
      i = j;
    } else if (c === "$" && text[i + 1] === "{") {
      const brace = text.indexOf("}", i);
      const to = brace < 0 ? text.length : brace + 1;
      add(text.slice(i, to), i);
      i = to - 1;
    } else if (c === "\\" && text[i + 1] === "\n") i++;
    else if (c === "\\") add(text[i + 1] ?? "", i++);
    else if (c === "#" && word === null) {
      const line = text.indexOf("\n", i);
      i = (line < 0 ? text.length : line) - 1;
    } else if (text.startsWith("<<<", i)) {
      add("<<<", i);
      i += 2;
    } else if (text.startsWith("<<", i)) {
      const doc = heredocWord(text, i + 2);
      docs.push(doc);
      i = doc.end - 1;
    } else if (c === "\n" && docs.length) {
      end(i);
      cut();
      for (const { delim, dash, quoted } of docs) {
        const start = i + 1;
        i = heredocEnd(text, start, delim, dash);
        if (!quoted) body(start, i);
      }
      docs = [];
    } else if (
      (/[;&|\n()]/.test(c) && !(c === "&" && /[<>]/.test(text[i - 1] ?? ""))) ||
      // A brace groups commands only as a word of its own: not in `{}` or `{a,b}`.
      (/[{}]/.test(c) && word === null && /^(?:$|[\s;)&|])/.test(text.slice(i + 1, i + 2)))
    ) {
      end(i);
      cut();
    } else if (/\s/.test(c)) end(i);
    else {
      // A redirection typed onto a word is one of its own (`lamp>out.txt`), but for its number (`2>&1`).
      if (/[<>]/.test(c) && word !== null && !/^\d*(?:$|[<>])/.test(text.slice(from, i))) end(i);
      add(c, i);
    }
  }
  end(text.length);
  return out.filter(({ words }) => words.length);
}

/** The words of each of TEXT's simple commands (piecesOf). */
export const commandsOf = (text: string): string[][] => piecesOf(text).map(({ words }) => words);

/** Options whose next word is their value, and those that take none: any other's next word may be either. */
const VALUED =
  /^(?:-[cfgortC]|-o|--(?:config|project|testNamePattern|(?:max|min)Workers|workers|reporter|outputFile|output-file|environment|pool|root|dir|(?:test|hook|teardown)Timeout|timeout|retry|retries|bail|shard|grep|grep-invert|format|formatter|rulesdir|resolve-plugins-relative-to|max-warnings|ext|parser|parser-options|plugin|rule|global|env|ignore-path|ignore-pattern|cache-location|cache-strategy|config-path|stdin-filepath|stdin-filename|log-level|loglevel))$/;
const BARE =
  /^(?:-[hiluwLR]|--(?:run|watch|fix|fix-dry-run|cache|quiet|silent|coverage|passWithNoTests|ui|test|update|headed|debug|verbose|ci|runInBand|check|write|list-different|ignore-unknown|no-\S+|only-changed|unstable\S*|color|allowOnly|standalone|globals))$/;

/** What a command runs in. */
type Ground = {
  project: Project;
  /** Folders from the one the job starts in ("": that one), null one its words don't tell: every folder a `cd` before it may have left it in. */
  dirs: (string | null)[];
};

const DIRTY = /[*?${]/;
/** A file by its name alone, where nothing can be looked up. */
const NAMED_TEST = /[\w-]\.\w[\w.-]*\.[cm]?[jt]sx?$/;
/** And any file, by its ending, where a lenient judge takes its word. */
const NAMED_FILE = /[^\s/.][^\s/]*\.[a-z]\w*$/i;

/**
 * Whether WORD names a file by its look, where a lenient judge takes it: one an earlier command of the line may
 * yet write, a list in braces (`{a,b}.ts`), and with GLOBS a pattern of one folder's files (`src/lamp*`), never `**`.
 */
function looksLikeFile(word: string, tests: boolean, globs: boolean): boolean {
  if (/\*\*/.test(word) || (!globs && /[*?]/.test(word))) return false;
  const last = word.split("/").at(-1)!;
  if (/[*?]/.test(last) && /\w/.test(last)) return true;
  const one = word.replace(/\{([^{},]*),[^{}]*\}/g, "$1");
  return (tests ? NAMED_TEST : NAMED_FILE).test(one);
}

/** Whether WORD names one file: it is there, and for a test run (whose words pick every path that has them, `page.test.ts` one in each folder) has its folder. */
function isOneFile(word: string, { project, dirs }: Ground, tests: boolean, globs: boolean): boolean {
  const path = word.replace(/:\d+$/, "");
  if (project.lenient && /[$`]/.test(path)) return true;
  if (tests && !/[^./][^/]*\//.test(path)) return false;
  if (project.lenient && looksLikeFile(path, tests, globs)) return true;
  if (DIRTY.test(path)) return false;
  return dirs.some((dir) => (dir === null ? NAMED_TEST.test(path) : project.isFile(path, dir)));
}

/**
 * Of a run's WORDS after its program, whether they name files one by one, MOST at most, and nothing
 * wider: a folder, a glob or a filter. A word that may be an option's value or a target counts as a target
 * when it is no file, and as no file when it is one, so what can't be told is heavy.
 */
function namesFiles(words: string[], ground: Ground, { tests = false, most = MOST_FILES } = {}): boolean {
  let files = 0;
  let only = false;
  for (const [i, word] of words.entries()) {
    const before = only ? "" : (words[i - 1] ?? "");
    if (word === "--") only = true;
    else if ((!only && word.startsWith("-")) || /^\d*[<>]/.test(word)) continue;
    else if (/^\d*[<>]{1,2}$/.test(words[i - 1] ?? "") || VALUED.test(before)) continue;
    else if (!isOneFile(word, ground, tests, most === Infinity)) {
      if (!(before.startsWith("-") && /^\d+$/.test(word))) return false;
    } else if (!before.startsWith("-") || before === "--" || before.includes("=") || BARE.test(before))
      files++;
  }
  return files > 0 && files <= most;
}

/** What a command is: heavy, light, one that waits its turn itself, a mix of heavy and such ones, or null: nothing known of it. */
export type Weight = "heavy" | "light" | "own turn" | "mixed" | null;

/** The weight of a line of commands with these WEIGHTS. */
function together(weights: Weight[]): Weight {
  const has = (w: Weight) => weights.includes(w);
  if (has("mixed") || (has("heavy") && has("own turn"))) return "mixed";
  return (["heavy", "own turn", "light"] as const).find(has) ?? null;
}

/** Under pnpm and its like: the words after its own options, the folder it is sent to, and whether it runs in other packages. NPM's `-w` takes a value, pnpm's none. */
function pastOptions(
  words: string[],
  npm = false,
): { rest: string[]; dir: string | null; elsewhere: boolean } {
  let [i, dir, elsewhere] = [0, null as string | null, false];
  for (; i < words.length && words[i]!.startsWith("-"); i++) {
    const word = words[i]!;
    if (/^(?:-r|--recursive|--(?:filter|workspace)=.*|-w=.*|--workspaces|--workspace-root)$/.test(word))
      elsewhere = true;
    else if (/^(?:-F|--filter|-w|--workspace)$/.test(word)) {
      elsewhere = true;
      if (word !== "-w" || npm) i++;
    } else if (/^(?:-C|--dir|--prefix|--cwd)$/.test(word)) dir = words[++i] ?? null;
    else if (/^(?:--loglevel|--reporter|--workspace-concurrency|-p|--package)$/.test(word)) i++;
  }
  return { rest: words.slice(i), dir, elsewhere };
}

/** DIR seen from AT. */
function under(at: string | null, dir: string | null): string | null {
  if (dir === null) return at;
  if (/^[-~]|\$/.test(dir)) return null;
  if (dir.startsWith("/")) return dir;
  return at === null ? null : at ? `${at}/${dir}` : dir;
}

/** pnpm's, npm's, yarn's or bun's own words, ARGS after its name: a script's, a tool's it runs, or its own command's. */
function packaged(npm: boolean, args: string[], { project, dirs }: Ground, depth: number): Weight {
  const asked = pastOptions(args, npm);
  // `run` and `exec` take options of their own, before the script or the tool.
  const own = /^(?:run|run-script|exec|dlx|x)$/.test(asked.rest[0] ?? "")
    ? pastOptions(asked.rest.slice(1), npm)
    : null;
  const rest = own?.rest ?? asked.rest;
  // yarn's `workspace <name> <script>` and `workspaces foreach run <script>`.
  if (/^workspaces?$/.test(rest[0] ?? ""))
    return rest.slice(1).some((w) => CHECK_NAME.test(w)) ? "heavy" : null;
  // npm takes its options after the script's name too, up to a `--`.
  const typed = rest.slice(0, rest.includes("--") ? rest.indexOf("--") : undefined);
  const sent = npm && typed.some((w) => /^(?:-w|--workspaces?)(?:=|$)/.test(w));
  const there = dirs.map((at) => under(under(at, asked.dir), own?.dir ?? null));
  const elsewhere = sent || asked.elsewhere || Boolean(own?.elsewhere);
  const ground: Ground = { project, dirs: elsewhere ? [null] : there };
  if (own && !asked.rest[0]!.startsWith("run"))
    return weightOf(rest.slice(rest[0] === "--" ? 1 : 0), ground, depth + 1);
  const [typedName = "", ...more] = rest;
  const name = /^t(?:st)?$/.test(typedName) ? "test" : typedName;
  const extra = more.filter((a) => a !== "--").map((a) => ` '${a.replaceAll("'", "'\\''")}'`);
  const byName = () =>
    CHECK_NAME.test(name)
      ? BY_FILES.test(name) && namesFiles(more, ground, { tests: /^test/.test(name) })
        ? "light"
        : "heavy"
      : null;
  return together(
    ground.dirs.map((dir) => {
      if (dir === null) return weightOf(rest, ground, depth + 1) ?? byName();
      const body = project.scriptOf(name, dir);
      // No such script: a tool of the project's, by its bare name (`pnpm vitest run x`).
      if (body === null) return weightOf(rest, ground, depth + 1);
      return weigh(body + extra.join(""), { project, dirs: [dir] }, depth + 1) ?? byName();
    }),
  );
}

/** What xcrun, given ARGS, runs: the tool's words; null when it only finds one or says something. Its long options take one dash or two. */
function xcrunRuns(args: string[]): string[] | null {
  let i = 0;
  for (; args[i]?.startsWith("-"); i++) {
    if (/^(?:-f|--?find|--?show-.*|-h|--?help|--?version)$/.test(args[i]!)) return null;
    if (/^--?(?:sdk|toolchain)$/.test(args[i]!)) i++;
  }
  return i < args.length ? args.slice(i) : null;
}

/** Whether a command's WORDS begin with NAMED's, however either was quoted. */
const beginWith = (words: string[], named: string[] = []) =>
  named.length > 0 && named.every((w, i) => words[i] === w);

/** Whether a command's WORDS are one of the project's own light checks, whatever follows it. One with a substitution goes by its text. */
const isLight = (words: string[], project: Project) =>
  Boolean(
    project.light?.some((typed) => {
      const [named, more] = commandsOf(typed);
      return more ? `${words.join(" ")} `.startsWith(`${typed.trim()} `) : beginWith(words, named);
    }),
  );

/**
 * Where in TEXT, a line that begins with one of the project's own light checks of several commands, as typed, that
 * check ends (RISA-6192): the commands begun before it are light, the last with whatever follows it, and those after
 * are judged by themselves. By its text, so that no grouping or operator of the line's own is taken for the entry's. 0: none.
 */
function lightEnd(text: string, project: Project): number {
  const from = text.length - text.trimStart().length;
  const ends = (project.light ?? [])
    .map((typed) => typed.trim())
    .filter(
      (typed) =>
        text.startsWith(typed, from) &&
        // A `<(…)` or `>(…)` typed onto the entry is a part of its last word, no redirection (RISA-6195).
        /^(?:$|[\s;&|]|[<>](?!\())/.test(text.slice(from + typed.length)),
    )
    .filter((typed) => commandsOf(typed).length > 1)
    .map((typed) => from + typed.length);
  return Math.max(0, ...ends);
}

/** Whether a command's WORDS are one the project names heavy, whatever follows it. */
const isNamedHeavy = (words: string[], project: Project) =>
  Boolean(project.heavy?.some((typed) => beginWith(words, commandsOf(typed)[0])));

/** The weight of one command's WORDS on GROUND. */
function weightOf(words: string[], ground: Ground, depth: number): Weight {
  if (depth > DEEPEST) return null;
  const { project } = ground;
  const text = words.join(" ");
  if (isLight(words, project)) return "light";
  if (isNamedHeavy(words, project)) return "heavy";
  if (project.whole.some((w) => w.trim() === text)) return "heavy";
  const [first = "", ...args] = words;
  const again = (rest: string[]) => weightOf(rest, ground, depth + 1);
  if (/^\w+=/.test(first) || KEYWORD.test(first)) return again(args);
  if (BEFORE.test(first)) {
    // A word after an option may be its value or the command (`timeout -s TERM eslint`, `caffeinate -s
    // eslint`): it is read as the command, and so is the next, until one that follows no option.
    const readings: Weight[] = [];
    // What xargs is handed can't be read here.
    if (first === "xargs" && project.lenient) args.push("$files");
    for (const [i, word] of args.entries()) {
      if (/^(?:-|[\d.]+[smhd]?$|\w+=)/.test(word)) continue;
      readings.push(again(args.slice(i)));
      if (!args[i - 1]?.startsWith("-")) break;
    }
    return together(readings);
  }
  const program = first.split("/").at(-1)!;
  if (SHELL.test(first)) {
    if (/^lease(?:-run)?\.sh$/.test(args[0]?.split("/").at(-1) ?? "")) return "own turn";
    const i = args.findIndex((a) => /^-\w*c$/.test(a));
    return i < 0 || !args[i + 1] ? null : weigh(args[i + 1]!, ground, depth + 1);
  }
  if (program === "risa")
    return OWN_TURN.test(args.find((a) => !a.startsWith("-")) ?? "") ? "own turn" : null;
  if (program === "xcrun") {
    const run = xcrunRuns(args);
    return run ? again(run) : "light";
  }
  if (RUNNER.test(program)) return again(pastOptions(args).rest);
  if (PACKAGER.test(program)) return packaged(program === "npm", args, ground, depth);
  if (args.some((a) => /^(?:--version|-v|--help|-h)$/.test(a))) return "light";
  if (SAYS.some(([tool, only]) => tool.test(program) && only(args))) return "light";
  const on = TOOL_WORDS[program]?.test(args[0] ?? "") ? args.slice(1) : args;
  if (program === "node")
    return !args.includes("--test") ? null : namesFiles(args, ground) ? "light" : "heavy";
  if (TESTS.test(program)) {
    if (/^(?:list|init|install|show-report)$/.test(args[0] ?? "")) return "light";
    return args[0] !== "related" && namesFiles(on, ground, { tests: true }) ? "light" : "heavy";
  }
  if (LINTS.test(program)) return namesFiles(on, ground) ? "light" : "heavy";
  if (FORMATS.test(program)) return namesFiles(on, ground, { most: Infinity }) ? "light" : "heavy";
  if (TYPES.test(program) || BUILDS.test(program)) return "heavy";
  if (BUILDS_BY_WORD.test(program)) return args[0] === "build" ? "heavy" : null;
  return null;
}

/**
 * Each of the commands in TEXT with its weight and the ground it was read on. A `cd` before a command may hold for
 * it or not (a subshell's ends with it), so each is read from every folder one may have left it in.
 */
function weighed(text: string, ground: Ground, depth: number) {
  const dirs = [...ground.dirs];
  const light = lightEnd(text, ground.project);
  return piecesOf(text).map((piece) => {
    const { words } = piece;
    const here = { ...ground, dirs: [...dirs] };
    const [first, ...rest] = words.slice(words.findIndex((w) => !KEYWORD.test(w)));
    if (first !== "cd")
      return {
        piece,
        here,
        weight: piece.spans[0]![0] < light ? ("light" as const) : weightOf(words, here, depth),
      };
    const to = rest.find((w) => w !== "--") ?? "~";
    for (const dir of dirs.map((at) => under(at, to))) if (!dirs.includes(dir)) dirs.push(dir);
    return { piece, here, weight: null };
  });
}

/** The weight of the commands in TEXT. The project's own light checks come before its whole ones, as in weightOf. */
function weigh(text: string, ground: Ground, depth: number): Weight {
  const { light = [], whole } = ground.project;
  const names = (list: string[]) => list.some((w) => w.trim() === text.trim());
  if (names(light)) return "light";
  const found = weighed(text, ground, depth);
  const end = lightEnd(text, ground.project);
  const own =
    found.every(({ piece: { spans } }) => spans[0]![0] < end) ||
    (found.length === 1 && isLight(found[0]!.piece.words, ground.project));
  if (names(whole) && !own) return "heavy";
  return together(found.map(({ weight }) => weight));
}

/** What CMD, a command's words typed in PROJECT, is. */
export const checkWeight = (cmd: string[], project: Project): Weight =>
  weightOf(cmd, { project, dirs: [""] }, 0);

/** What runs a part of a line on a condition, over and over, or later. */
const SHAPES = /^(?:if|then|else|elif|while|until|do|for|select|case|function)$/;
/** What keeps a line whole: a group, a substitution, a file or a heredoc as input, a comment. */
const WHOLE = /[()<`#]|(?:^|\s)[{}](?:\s|;|$)/;
/** What stands between two commands where a line may be cut. */
const CUT = /^(?:\s|\\\n)*(?:&&|\|\||;|\n)(?:\s|\\\n)*;?\s*$/;

/**
 * Of TEXT, which has heavy checks and commands that wait their own turn, the part with the heavy ones, as typed:
 * the others are only ever cut off at its start and its end, so what is left is one unbroken piece of it, and runs
 * and ends as it would have. In a `sh -c`, within its words. A script of the project's that has both counts as one
 * that waits. "": no heavy one is left; null: the line can't be cut so.
 */
function heavyPart(text: string, ground: Ground, depth: number): string | null {
  const pieces = weighed(text, ground, depth).map(({ piece: { words, spans }, here, weight }) => {
    const c = words.findIndex((w, j) => /^-\w*c$/.test(w) && words.slice(0, j).some((s) => SHELL.test(s)));
    const shell = weight === "mixed" && c >= 0 && words[c + 1] !== undefined;
    const waits = weight === "own turn" || (weight === "mixed" && !shell);
    return { words, here, weight, waits, shell: shell ? c + 1 : null, spans };
  });
  if (!pieces.some(({ weight, shell }) => weight === "heavy" || shell !== null)) return "";
  if (WHOLE.test(text) || pieces.some(({ words }) => SHAPES.test(words[0]!))) return null;
  const from = (i: number) => pieces[i]!.spans[0]![0];
  const to = (i: number) => pieces[i]!.spans.at(-1)![1];
  const cut = (i: number) => CUT.test(text.slice(to(i - 1), from(i)));
  let [first, last] = [0, pieces.length - 1];
  while (pieces[first]!.waits) first++;
  while (pieces[last]!.waits) last--;
  const kept = pieces.slice(first, last + 1);
  if (kept.some(({ waits }) => waits)) return null;
  for (let i = 1; i <= first; i++) if (!cut(i)) return null;
  for (let i = last + 1; i < pieces.length; i++) if (!cut(i)) return null;
  // With the start cut, an `||` after it would answer for what is gone: only before one command, and no more.
  if (first > 0 && kept.length > 1 && text.slice(to(first - 1), to(last)).includes("||")) return null;
  const inner = kept.find(({ shell }) => shell !== null);
  if (!inner) return text.slice(from(first), to(last));
  // A `sh -c` with both in its words: only by itself.
  const part = kept.length > 1 ? null : heavyPart(inner.words[inner.shell!]!, inner.here, depth + 1);
  if (!part) return part;
  const [start, end] = inner.spans[inner.shell!]!;
  const quoted = /^"[^\\]*"$/.test(text.slice(start, end)) ? `"${part}"` : shellWord(part);
  return text.slice(from(first), start) + quoted + text.slice(end, to(last));
}

/**
 * Why a session's shell may not run COMMAND in PROJECT itself, or "": it has a heavy check, which waits its turn
 * in the machine's check queue. The words give the line that queues it, on RISA, the command's name here. A script
 * of the project's that has both a heavy check and one that waits its own turn runs: no line could part them.
 */
export function heavyRefusal(command: string, project: Project, risa: string): string {
  const ground: Ground = { project: { ...project, lenient: true }, dirs: [""] };
  const weight = weigh(command, ground, 0);
  if (weight !== "heavy" && weight !== "mixed") return "";
  const part = weight === "heavy" ? command : heavyPart(command, ground, 0);
  if (part === "") return "";
  // One command of plain words is queued as it is; any other through a shell, with its own text.
  const queued = (text: string) => {
    const parts = commandsOf(text);
    const plain = parts.length === 1 && parts[0]!.join(" ") === text.trim() && !/[$`*?~<>=#]|^!/.test(text);
    return `  ${risa} job start -- ${(plain ? parts[0]! : ["bash", "-c", text]).map(shellWord).join(" ")}`;
  };
  const how =
    weight === "heavy"
      ? "Run this instead, and read it by its job when it ends:"
      : part
        ? "This line also has a command that waits its own turn: run that by itself, and the rest as a job:"
        : "This line also has a command that waits its own turn, and can't be parted here: type the two apart, and the heavy one's refusal gives the line that queues it.";
  return [
    `Not run: a heavy check (a type check, a build, a whole lint, a folder of tests) waits its turn in the machine's check queue, never straight in a shell. ${how}`,
    ...(part === null ? [] : [queued(part)]),
    "Tests and lint on files named one by one run here. A check of the project's that is light goes in its config's `commands.light`.",
  ].join("\n");
}
