// Whether a command is a check heavy enough to wait its turn for a lease (RISA-5772): a job that
// starts one queues it. Light, and free to run beside the queue: tests and
// lint on files named one by one, and formatting them. Heavy: any of these that names a folder, a filter or
// nothing, a type check, a build, and the project's own whole checks. Only the command's words are
// read, with the scripts of the package it runs in: what a script file of its own starts isn't known.
// A session's own shell is held to the same (RISA-6020): heavyRefusal, for the hook on its calls.
import { shellWord } from "../shared/rerun-words.ts";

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
/** A shell's words before a command. */
const KEYWORD = /^(?:if|then|else|elif|while|until|do|!)$/;
/** Risa's commands that wait their turn themselves. */
const OWN_TURN = /^(?:check|check-and-land|land|browser|lease)$/;

/** The heredoc opened by the `<<` before AT in TEXT: the line that ends it, whether tabs may stand before that (`<<-`), and where its word ends. */
function heredocAt(text: string, at: number): { ends: string; tabs: boolean; after: number } {
  const m = /^(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])*)/.exec(text.slice(at))!;
  return { ends: m[2]!.replace(/['"\\]/g, ""), tabs: m[1] === "-", after: at + m[0].length };
}

/**
 * TEXT's simple commands, each its words with their quotes gone; an operator of the shell ends one. A comment
 * and a heredoc's body are no commands.
 */
export function commandsOf(text: string): string[][] {
  const out: string[][] = [[]];
  let word: string | null = null;
  let docs: { ends: string; tabs: boolean }[] = [];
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
    } else if (c === "$" && text[i + 1] === "{") {
      const close = text.indexOf("}", i);
      const to = close < 0 ? text.length : close + 1;
      word = (word ?? "") + text.slice(i, to);
      i = to - 1;
    } else if (c === "\\") word = (word ?? "") + (text[++i] ?? "");
    else if (c === "#" && word === null) {
      const line = text.indexOf("\n", i);
      i = (line < 0 ? text.length : line) - 1;
    } else if (text.startsWith("<<<", i)) {
      word = (word ?? "") + "<<<";
      i += 2;
    } else if (text.startsWith("<<", i)) {
      const doc = heredocAt(text, i + 2);
      docs.push(doc);
      i = doc.after - 1;
    } else if (c === "\n" && docs.length) {
      end();
      if (out.at(-1)!.length) out.push([]);
      for (const { ends, tabs } of docs)
        for (let line: string | null = null; line !== ends && i < text.length;) {
          const next = text.indexOf("\n", i + 1);
          line = text.slice(i + 1, next < 0 ? text.length : next);
          if (tabs) line = line.replace(/^\t+/, "");
          i = next < 0 ? text.length : next;
        }
      docs = [];
    } else if (
      (/[;&|\n()]/.test(c) && !(c === "&" && /[<>]/.test(text[i - 1] ?? ""))) ||
      // A brace groups commands only as a word of its own: not in `{}` or `{a,b}`.
      (/[{}]/.test(c) && word === null && /^(?:$|[\s;)&|])/.test(text.slice(i + 1, i + 2)))
    ) {
      end();
      if (out.at(-1)!.length) out.push([]);
    } else if (/\s/.test(c)) end();
    else word = (word ?? "") + c;
  }
  end();
  return out.filter((words) => words.length);
}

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

/** Whether WORD names one file: it is there, and for a test run (whose words pick every path that has them, `page.test.ts` one in each folder) has its folder. */
function isOneFile(word: string, { project, dirs }: Ground, tests: boolean): boolean {
  const path = word.replace(/:\d+$/, "");
  if (project.lenient && /[$`]/.test(path)) return true;
  if (DIRTY.test(path) || (tests && !/[^./][^/]*\//.test(path))) return false;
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
    else if (!isOneFile(word, ground, tests)) {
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
      ? namesFiles(more, ground, { tests: /^test/.test(name) })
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

/** The weight of one command's WORDS on GROUND. */
function weightOf(words: string[], ground: Ground, depth: number): Weight {
  if (depth > DEEPEST) return null;
  const { project } = ground;
  const text = words.join(" ");
  if (project.light?.some((w) => `${text} `.startsWith(`${w.trim()} `))) return "light";
  if (project.whole.some((w) => w.trim() === text)) return "heavy";
  const [first = "", ...args] = words;
  const again = (rest: string[]) => weightOf(rest, ground, depth + 1);
  if (/^\w+=/.test(first) || KEYWORD.test(first)) return again(args);
  if (BEFORE.test(first)) {
    // A word after an option may be its value or the command (`timeout -s TERM eslint`, `caffeinate -s
    // eslint`): it is read as the command, and so is the next, until one that follows no option.
    const readings: Weight[] = [];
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
  if (RUNNER.test(program)) return again(pastOptions(args).rest);
  if (PACKAGER.test(program)) return packaged(program === "npm", args, ground, depth);
  if (args.some((a) => /^(?:--version|-v|--help|-h)$/.test(a))) return "light";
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
 * The weight of the commands in TEXT. A `cd` before a command may hold for it or not (a subshell's ends
 * with it), so each is read from every folder one may have left it in.
 */
function weigh(text: string, ground: Ground, depth: number): Weight {
  if (ground.project.whole.some((w) => w.trim() === text.trim())) return "heavy";
  const dirs = [...ground.dirs];
  return together(
    commandsOf(text).map((words) => {
      const [first, ...rest] = words.slice(words.findIndex((w) => !KEYWORD.test(w)));
      if (first !== "cd") return weightOf(words, { ...ground, dirs: [...dirs] }, depth);
      const to = rest.find((w) => w !== "--") ?? "~";
      for (const dir of dirs.map((at) => under(at, to))) if (!dirs.includes(dir)) dirs.push(dir);
      return null;
    }),
  );
}

/** What CMD, a command's words typed in PROJECT, is. */
export const checkWeight = (cmd: string[], project: Project): Weight =>
  weightOf(cmd, { project, dirs: [""] }, 0);

/**
 * Why a session's shell may not run COMMAND in PROJECT itself, or "": it has a heavy check, which waits its turn
 * in the machine's check queue. The words give the line that queues it, on RISA, the command's name here.
 */
export function heavyRefusal(command: string, project: Project, risa: string): string {
  const judge = { ...project, lenient: true };
  const weight = weigh(command, { project: judge, dirs: [""] }, 0);
  if (weight !== "heavy" && weight !== "mixed") return "";
  const queued = (words: string[]) => `${risa} job start -- ${words.map(shellWord).join(" ")}`;
  const why = `Not run: a heavy check (a type check, a build, a whole lint, a folder of tests) waits its turn in the machine's check queue, never straight in a shell.`;
  const own = `Tests and lint on files named one by one run here. A check of the project's that is light goes in its config's \`commands.light\`.`;
  const parts = commandsOf(command);
  if (weight === "mixed") {
    const heavy = parts.filter((words) => weightOf(words, { project: judge, dirs: [""] }, 0) === "heavy");
    const lines = heavy.map((words) => `  ${queued(words)}`);
    return `${why} This line also has a command that waits its own turn, so queue the heavy part by itself:\n${lines.join("\n")}\n${own}`;
  }
  // One command of plain words is queued as it is; any other through a shell, with its own text.
  const plain = parts.length === 1 && parts[0]!.join(" ") === command.trim() && !/[$`*?~<>=#]/.test(command);
  return `${why} Run this instead, and read it by its job when it ends:\n  ${queued(plain ? parts[0]! : ["bash", "-c", command])}\n${own}`;
}
