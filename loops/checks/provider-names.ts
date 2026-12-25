// An agent program is told by its adapter alone (loops/providers/PAGE.md, RISA-4804): this check fails a
// program's id in quotes, or given to `--cli`, in a module, and one tested in a shell script, outside
// loops/providers/. What a program can do is asked of the door (`can`). Tests, comments and the files of
// ALLOWED are left alone.
//   node loops/checks/provider-names.ts
//     Each hit as `<file>:<line>: <text>`, then what to do; exit 1 on one, 2 when git fails.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { programIds } from "../config/names.ts";
import { isMain } from "../shared/is-main.mjs";

/** The files that may name a program, each with why. */
export const ALLOWED: Readonly<Record<string, string>> = Object.freeze({
  "loops/config/names.ts": "the default program's id",
  "loops/config/machine.ts": "words shown to a person: an example entry",
  "loops/cost/metrics.ts": "the pull request reviewer: its log line's kind",
  "loops/build/lander-landing-steps.ts": "the pull request reviewer: its job's kind",
  "loops/build/lander-wave.ts": "the pull request reviewer: its job's kind",
  "loops/build/lander-state.ts": "the pull request reviewer: its job's kind",
  "loops/landing/outcome.ts": "the pull request reviewer: its verdict's record",
  "loops/landing/phase-result.ts": "the pull request reviewer: a refusal's cause",
  "loops/landing/pr-ready.ts": "the pull request reviewer: a refusal's cause",
  "loops/landing/refusal-cause.ts": "the pull request reviewer: a refusal's cause",
  "loops/fleet/workspace-steps.ts":
    "a move's step, by its name in the journal: the folders a move takes along",
});

const PROVIDERS = "loops/providers/";
const CODE = /^(loops|backlog|ci|release|bin)\/.*(\.(ts|mjs|sh)$|\/risa$|^bin\/[^.]+$)/;
const TEST = /\.test\.(mjs|ts)$|-fixture\.(mjs|ts)$|^loops\/test-support\//;

const ID = `(?:${programIds().join("|")})`;
const NAMED = new RegExp(`(["'\`])${ID}\\1|--cli[= ]["']?${ID}\\b`);
/** In a script also a test's bare word, and a case's pattern. */
const TESTED = new RegExp(
  `${NAMED.source}|\\s(?:==?|!=|=~)\\s*["']?${ID}\\b|(?:^|\\bin|;;|\\|)\\s*["']?${ID}["']?\\s*(?:\\|[^|]*)?\\)`,
);

/** FILE's lines of TEXT that name a program outside a comment, as `<file>:<line>: <text>`. */
export function providerNames(file: string, text: string): string[] {
  if (Object.hasOwn(ALLOWED, file) || file.startsWith(PROVIDERS)) return [];
  const module = file.endsWith(".ts") || file.endsWith(".mjs");
  const comment = module ? /^\s*(\/\/|\/?\*)/ : /^\s*#/;
  const named = module ? NAMED : TESTED;
  return text
    .split("\n")
    .flatMap((line, i) =>
      !comment.test(line) && named.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
    );
}

if (isMain(import.meta.url)) {
  const root = join(import.meta.dirname, "..", "..");
  let files: string[] = [];
  try {
    files = execFileSync("git", ["-C", root, "ls-files", "-co", "--exclude-standard"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }).split("\n");
  } catch (e) {
    console.error(`provider-names: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  const hits = files
    .filter((f) => CODE.test(f) && !TEST.test(f))
    .flatMap((f) => {
      try {
        return providerNames(f, readFileSync(join(root, f), "utf8"));
      } catch (e) {
        // A deleted file git still lists names nothing.
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
      }
    });
  if (hits.length) {
    console.error(hits.join("\n"));
    console.error(
      "provider-names: ask what the program can do (`can`, loops/providers/door.ts), or go through every program (`adapters`)",
    );
    process.exit(1);
  }
}
