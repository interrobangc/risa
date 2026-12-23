// The code review of `risa check-and-land` (review/door.ts codeReview), which runs this as a child beside
// its other checks: what the review is told is gathered here, and what it says becomes the landing's
// answer. Whether a tip needs a review at all is the landing's code gate's to say
// (landing/land-skeptic.ts codeGo), which the command asks first.
//
//   node code-review-front.ts <topic> --tip <40-hex sha> --dir <folder> --main <main checkout>
//        --answer <file> --minutes <n>
//
// Run in the topic's worktree, with RISA_SKEPTIC_DIR set as `risa prompt skeptic` has it. The review's
// files go in the folder, its answer (landing/check-answer.ts) in --answer. Exit 0 once it has
// answered, whatever the answer. A config that doesn't load is one line, and exit 2.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { type CodeReviewed, SkepticError, codeReview, skepticDir } from "../review/door.ts";
import { loadConfigOrExit } from "../config/config.ts";
import { type CheckAnswer, writeAnswer } from "../landing/check-answer.ts";
import { rowFlags } from "../planning/door.ts";
import { describe } from "../roles/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { reviewerLaunch } from "./reviewer-launch.ts";

const SKEPTIC = join(import.meta.dirname, "skeptic-front.ts");

/** The reviewer's model for TOPIC, by its row's flags in MAIN's registry (roles/table.ts). */
function modelOf(topic: string, main: string): string {
  let flags: string[] = [];
  try {
    flags = rowFlags(topic, main, process.env);
  } catch (e) {
    console.error(
      `code-review: ${topic}'s row can't be read (${e instanceof Error ? e.message : e}), so the review runs on its usual model`,
    );
  }
  return describe("review", { when: "job", flags }).model.claude ?? "";
}

/** The skeptic's command on ARGS, its records in RECORDS: its stdout, or a SkepticError with its stderr. */
function skeptic(args: string[], records: string): string {
  const r = spawnSync(process.execPath, [SKEPTIC, ...args], {
    env: { ...process.env, RISA_SKEPTIC_DIR: records },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status === 0) return r.stdout;
  throw new SkepticError(
    `skeptic ${args[0]}: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim()}`,
  );
}

/** What the review said, as the landing's answer. */
const answerOf = ({ round, goals, files, ...said }: CodeReviewed): CheckAnswer => ({
  result: said.result,
  note: said.note,
  findings: said.findings,
  others: said.others,
  ...(round ? { round } : {}),
  ...(goals ? { goals } : {}),
  ...(files.length ? { files } : {}),
});

/** The review the arguments name, its answer written and told. */
async function main([topic, ...argv]: string[]): Promise<void> {
  const { config } = loadConfigOrExit("code-review");
  // On a call: only past the check of the config.
  const { ciListPaths } = await import("../landing/codex-review.ts");
  const opts = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) opts.set(argv[i]!, argv[i + 1] ?? "");
  const need = (name: string): string => {
    const v = opts.get(name);
    if (!v)
      throw new Error(
        "usage: code-review-front.ts <topic> --tip <sha> --dir <d> --main <main> --answer <file> --minutes <n>",
      );
    return v;
  };
  const of = topic || need("<topic>");
  const [tip, checkout] = [need("--tip"), need("--main")];
  const records = skepticDir(checkout);
  const at = (round: number) => ["--topic", of, "--tip", tip, "--round", String(round)];
  const said = await codeReview({
    topic: of,
    tip,
    dir: need("--dir"),
    cwd: process.cwd(),
    records,
    trunk: config.branches.trunk,
    lists: ciListPaths(config),
    timeLimit: Number(need("--minutes")) * 60_000,
    model: () => modelOf(of, checkout),
    launch: reviewerLaunch,
    brief: (round, { evidence, earlier }) =>
      skeptic(
        [
          ...["brief", "code", ...at(round), "--evidence", evidence],
          ...(earlier ? ["--earlier", earlier] : []),
        ],
        records,
      ),
    record: (round, { verdict, why, answer }) =>
      skeptic(
        ["record", "--kind", "code", ...at(round), "--verdict", verdict, "--why", why, "--findings", answer],
        records,
      ).split("\n")[0]!,
  });
  const answer = answerOf(said);
  writeAnswer(need("--answer"), answer);
  console.log(`${answer.result}: ${answer.note}`);
}

if (isMain(import.meta.url)) await main(process.argv.slice(2));
