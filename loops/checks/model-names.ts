// A model is named in one place (loops/roles/PAGE.md, RISA-4803): this check fails a model's name
// in quotes, after `--model`, or given to a shell variable or as its default, in a module or script outside the role
// table. Tests, comments and the files of ALLOWED are left alone.
//   node loops/checks/model-names.ts
//     Each hit as `<file>:<line>: <text>`, then what to do; exit 1 on one, 2 when git fails.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";

/** The files that may name a model, each with why. */
export const ALLOWED: Readonly<Record<string, string>> = Object.freeze({
  "loops/roles/table.ts": "the role table",
  "loops/usage/token-price.ts": "prices",
  "loops/planning/plan-check.ts": "checks a plan's typed model",
  "loops/planning/slice-fields.ts": "the models a plan may type",
  "loops/sessions/slice-failures.ts": "acts on the plan's own word",
  "loops/sessions/slice-step-up.ts": "acts on the plan's own word",
  "loops/sessions/slice-redo.ts": "acts on the plan's own word",
  "loops/review/findings.ts": "a filter",
  "loops/review/spending.ts": "who decided",
  "backlog/ranks.ts": "who set a rank",
  "loops/fleet/fleet-budget.ts": "who set a budget",
  "loops/fleet/fleet-records.ts": "who set a budget",
  "loops/fleet/fleet.ts": "who set a budget",
});

/** A provider's own adapter names its models. */
const PROVIDERS = "loops/providers/";
const CODE = /^(loops|backlog|ci|release|bin)\/.*(\.(ts|mjs|sh)$|\/risa$|^bin\/[^.]+$)/;
const TEST = /\.test\.(mjs|ts)$|-fixture\.(mjs|ts)$|^loops\/test-support\//;

const NAME = String.raw`(?:(?:claude-)?(?:opus|sonnet|haiku|fable)(?:-[\w.-]+)?|gpt-[\w.-]+)`;
const NAMED = new RegExp(
  [
    `(["'\`])${NAME}\\1`,
    `--model[= ]["']?${NAME}\\b`,
    `\\b\\w*model\\w*=["']?${NAME}\\b`,
    // A shell default: `${model:-opus}`.
    `\\$\\{\\w+:?[-=]["']?${NAME}["']?\\}`,
  ].join("|"),
  "i",
);

/** FILE's lines of TEXT that name a model outside a comment, as `<file>:<line>: <text>`. */
export function modelNames(file: string, text: string): string[] {
  if (Object.hasOwn(ALLOWED, file) || file.startsWith(PROVIDERS)) return [];
  const comment = file.endsWith(".ts") || file.endsWith(".mjs") ? /^\s*(\/\/|\/?\*)/ : /^\s*#/;
  return text
    .split("\n")
    .flatMap((line, i) =>
      !comment.test(line) && NAMED.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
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
    console.error(`model-names: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  const hits = files
    .filter((f) => CODE.test(f) && !TEST.test(f))
    .flatMap((f) => {
      try {
        return modelNames(f, readFileSync(join(root, f), "utf8"));
      } catch (e) {
        // A deleted file git still lists names nothing.
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
      }
    });
  if (hits.length) {
    console.error(hits.join("\n"));
    console.error(
      "model-names: a role's model is asked of describe (loops/roles/door.ts) and set in loops/roles/table.ts",
    );
    process.exit(1);
  }
}
