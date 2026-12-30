// Whether a command is a check heavy enough to wait its turn for a lease (RISA-5772): a job that
// starts one queues it. Light, and free to run beside the queue: tests and
// lint on files named one by one, and formatting them. Heavy: any of these that names a folder, a filter or
// nothing, a type check, a build, and the project's own whole checks. Only the command's words are
// read, with the scripts of the package it runs in: what a script file of its own starts isn't known.

/** What the judge asks of the project. */
export type Project = {
  /** The body of the script NAME of the package in folder DIR, from the one the command starts in (null: that one); null when there is none. */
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
const CHECK_NAME = /^(?:build|check|fmt|format|lint|static|test|typecheck)(?::|$)/;
const TESTS = /^(?:vitest|jest|mocha|ava|playwright|cypress)$/;
const LINTS = /^(?:eslint|biome|oxlint|stylelint)$/;
const FORMATS = /^(?:prettier|dprint|oxfmt)$/;
const TYPES = /^(?:tsc|tsgo|vue-tsc)$/;
const BUILDS = /^(?:webpack|rollup|turbo|nx|gradlew|gradle|xcodebuild|tsup)$/;
const BUILDS_BY_WORD = /^(?:vite|next|astro|react-router|remix|cargo)$/;
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)(?::\d+)?$/;
/** Any file, by its ending: a formatter's. */
const ANY_FILE = /[^/.][^/]*\.\w+$/;
/** A tool's own command before what it runs on. */
const TOOL_WORD = /^(?:run|test|watch|dev|bench|check|lint|ci|format|fmt|related)$/;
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
    } else if (c === "$" && text[i + 1] === "{") {
      const close = text.indexOf("}", i);
      const to = close < 0 ? text.length : close + 1;
      word = (word ?? "") + text.slice(i, to);
      i = to - 1;
    } else if (c === "\\") word = (word ?? "") + (text[++i] ?? "");
    else if (/[;&|\n(){}]/.test(c) && !(c === "&" && /[<>]/.test(text[i - 1] ?? ""))) {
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

/**
 * Of a run's WORDS after its program, whether they name files one by one (FILE), and nothing wider: a
 * folder, a glob or a filter. A word that may be an option's value or a target counts as a target when it
 * is no file, and as no file when it is one, so what can't be told is heavy.
 */
function namesFiles(words: string[], file = SOURCE, most = MOST_FILES): boolean {
  let files = 0;
  let only = false;
  for (const [i, word] of words.entries()) {
    const before = only ? "" : (words[i - 1] ?? "");
    if (word === "--") only = true;
    else if ((!only && word.startsWith("-")) || /^\d*[<>]/.test(word)) continue;
    else if (/^\d*[<>]{1,2}$/.test(words[i - 1] ?? "") || VALUED.test(before)) continue;
    else if (!file.test(word) || /[*?$]/.test(word)) {
      if (!(before.startsWith("-") && /^\d+$/.test(word))) return false;
    } else if (!before.startsWith("-") || before === "--" || before.includes("=") || BARE.test(before))
      files++;
  }
  return files > 0 && files <= most;
}

/** What a command is: heavy, light, one that waits its turn itself, or null: nothing known of it. */
type Weight = "heavy" | "light" | "own turn" | null;

/** The heaviest of WEIGHTS. A heavy one beside one that waits its turn itself is still queued: a `lease run` under a lease of `lease run` goes on under that one (lease-run.sh). */
const heaviest = (weights: Weight[]): Weight =>
  (["heavy", "own turn", "light"] as const).find((w) => weights.includes(w)) ?? null;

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
    else if (/^(?:--loglevel|--reporter|--workspace-concurrency|-p|--package)$/.test(word)) i++;
  }
  return { rest: words.slice(i), dir, elsewhere };
}

/** A tool's ARGS after its own command (`run`, `lint`). */
const past = (args: string[]) => args.slice(TOOL_WORD.test(args[0] ?? "") ? 1 : 0);

/** Where a command runs: a folder from the one the job starts in ("": that one), or null: one its words don't tell. */
type At = string | null;
const under = (at: At, dir: string | null): At => {
  if (dir === null) return at;
  if (/^[-~]|\$/.test(dir)) return null;
  return at === null && !dir.startsWith("/") ? null : dir.startsWith("/") || !at ? dir : `${at}/${dir}`;
};

function weightOf(words: string[], project: Project, depth: number, at: At): Weight {
  if (depth > DEEPEST) return null;
  const text = words.join(" ");
  if (project.whole.some((w) => w.trim() === text)) return "heavy";
  const [first = "", ...args] = words;
  const again = (rest: string[]) => weightOf(rest, project, depth + 1, at);
  if (/^\w+=/.test(first)) return again(args);
  if (BEFORE.test(first)) {
    const i = args.findIndex((a) => !/^(?:-|\d+$|\w+=)/.test(a));
    return i < 0 ? null : again(args.slice(i));
  }
  const program = first.split("/").at(-1)!;
  if (SHELL.test(first)) {
    if (/^lease(?:-run)?\.sh$/.test(args[0]?.split("/").at(-1) ?? "")) return "own turn";
    const i = args.findIndex((a) => /^-\w*c$/.test(a));
    return i < 0 || !args[i + 1] ? null : weigh(args[i + 1]!, project, depth + 1, at);
  }
  if (program === "risa")
    return OWN_TURN.test(args.find((a) => !a.startsWith("-")) ?? "") ? "own turn" : null;
  if (RUNNER.test(program)) return again(pastOptions(args).rest);
  if (PACKAGER.test(program)) {
    const asked = pastOptions(args);
    // `run` and `exec` take options of their own, before the script or the tool.
    const own = /^(?:run|run-script|exec|dlx|x)$/.test(asked.rest[0] ?? "")
      ? pastOptions(asked.rest.slice(1))
      : null;
    const rest = own?.rest ?? asked.rest;
    const there = under(under(at, asked.dir), own?.dir ?? null);
    const elsewhere = asked.elsewhere || Boolean(own?.elsewhere) || there === null;
    if (own && !asked.rest[0]!.startsWith("run"))
      return weightOf(rest.slice(rest[0] === "--" ? 1 : 0), project, depth + 1, there);
    const [name = "", ...more] = rest;
    const body = elsewhere ? null : project.scriptOf(name === "t" ? "test" : name, there || null);
    const extra = more.filter((a) => a !== "--").map((a) => `'${a.replaceAll("'", "'\\''")}'`);
    const known = body === null ? null : weigh([body, ...extra].join(" "), project, depth + 1, there);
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
    return args[0] !== "related" && namesFiles(past(args)) ? "light" : "heavy";
  }
  if (LINTS.test(program)) return namesFiles(past(args)) ? "light" : "heavy";
  if (FORMATS.test(program)) return namesFiles(past(args), ANY_FILE, Infinity) ? "light" : "heavy";
  if (TYPES.test(program) || BUILDS.test(program)) return "heavy";
  if (BUILDS_BY_WORD.test(program)) return args[0] === "build" ? "heavy" : null;
  return null;
}

/** The weight of the commands in TEXT, a `cd` before one moving where it runs. */
function weigh(text: string, project: Project, depth: number, from: At): Weight {
  let at = from;
  return heaviest(
    commandsOf(text).map((words) => {
      if (words[0] !== "cd") return weightOf(words, project, depth, at);
      at = under(at, words.slice(1).find((w) => w !== "--") ?? "~");
      return null;
    }),
  );
}

/** Whether CMD, a command's words, is heavy in PROJECT and waits no turn of its own. */
export const isHeavy = (cmd: string[], project: Project): boolean =>
  weightOf(cmd, project, 0, "") === "heavy";
