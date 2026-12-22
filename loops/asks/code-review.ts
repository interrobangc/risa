// A topic's code review as one call (landing-call-0): it picks the round, writes the diff, the
// evidence and the brief, runs the reviewer, reads its answer and records it. `risa check-and-land`
// runs it as a child beside its other checks; whether a tip needs a review at all is the landing's
// code gate's to say (landing/land-skeptic.ts codeGo), which the command asks first.
//
//   node code-review.ts <topic> --tip <40-hex sha> --dir <folder> --main <main checkout>
//        --answer <file> --minutes <n>
//
// Run in the topic's worktree, with RISA_SKEPTIC_DIR set as `risa prompt skeptic` has it. Its
// files go in the folder (code-review.diff, -evidence.md, -earlier.md, -brief.md, -answer.md), its
// answer (landing/check-answer.ts) in --answer. Exit 0 once it has answered, whatever the answer.
//
// Nothing is reviewed, and the stored findings come back, where no round is left (codeNextRound's 0
// and 4) or the branch has no commit of its own since the blockers (unfixed): a rerun would spend
// a round on nothing. An answer that can't be read is recorded nowhere and has no second try.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import "../config/config-or-exit.ts";
import { describe } from "../roles/door.ts";
import { loadConfig } from "../config/config.ts";
import { type CheckAnswer, type CheckFinding, notRun, writeAnswer } from "../landing/check-answer.ts";
import { ciListPaths } from "../landing/codex-review.ts";
import { rowFlags } from "../sessions/builder-topic.ts";
import { isMain } from "../shared/is-main.mjs";
import { isGoalLine } from "./card-goals.ts";
import { SKEPTIC_DIR_VAR, skepticDir } from "./card-section.ts";
import { fixDiff, gitOut, trunkRef } from "./code-diff.ts";
import { runSkeptic } from "./skeptic-run.ts";
import {
  FIX_FIRST,
  type Finding,
  NO_ROUND_4,
  SkepticError,
  type SkepticRecord,
  codeNextRound,
  codeReviewedBelow,
  getRecord,
  lastCodeReview,
  parseFindings,
} from "./skeptics.ts";

const SKEPTIC = join(import.meta.dirname, "skeptic.ts");

/** The trailer on the commit `risa check-and-land` makes of what `hooks.landPrepare` changed: no fix of the branch's own. */
export const PREPARE_TRAILER = "Risa-Land-Prepare";

/** A finding as the answer's form has it (skeptics.ts FINDING_LINE). */
const findingLine = (f: Finding): string =>
  `${f.level} ${f.where} ${f.slice == null ? "" : `slice ${f.slice}: `}${f.what}`;

const asFinding = (f: Finding): CheckFinding => ({ where: f.where, what: f.what, level: f.level });

/** FINDINGS split into those that block and the rest. */
const split = (findings: Finding[]) => ({
  findings: findings.filter((f) => f.level === "blocker").map(asFinding),
  others: findings.filter((f) => f.level !== "blocker").map(asFinding),
});

/**
 * A reviewer's final message read: the verdict on its first line, the why on its second, then its
 * findings. Anything else throws a SkepticError: the verdict is never guessed. Its goal lines are
 * the skeptic's `record` to read, which knows the card's goals.
 */
export function readCodeAnswer(text: string): {
  verdict: "go" | "blockers";
  why: string;
  findings: Finding[];
} {
  const [first = "", second = "", ...rest] = text.split("\n").filter((l) => l.trim());
  // The marks a model puts round a word are no other word.
  const verdict = first.replace(/[\s*`]/g, "");
  if (verdict !== "go" && verdict !== "blockers")
    throw new SkepticError(`its first line is no verdict (go or blockers): ${first.trim()}`, "verdict-line");
  if (!second || isGoalLine(second) || parseFindings(`${verdict}\n\n${second}`).length)
    throw new SkepticError("it has no why on its second line", "why-line");
  return { verdict, why: second.trim(), findings: parseFindings([verdict, second, ...rest].join("\n")) };
}

/** Whether COMMIT only takes the trunk's copies of CI's LISTS, as `risa sync` commits them. */
function takesLists(repo: string, trunk: string, commit: string, lists: string[]): boolean {
  const files = (gitOut(repo, "show", "--format=", "--name-only", "--no-renames", "-z", commit) ?? "")
    .split("\0")
    .map((f) => f.trim())
    .filter(Boolean);
  return (
    files.length > 0 &&
    files.every((file) => {
      if (!lists.includes(file)) return false;
      const blob = gitOut(repo, "rev-parse", "-q", "--verify", `${commit}:${file}`)?.trim();
      return !!blob && !!gitOut(repo, "log", "-1", "--format=%H", `--find-object=${blob}`, trunk, "--", file);
    })
  );
}

/**
 * Whether TIP has no commit of the branch's own since REVIEWED, an earlier reviewed tip. A merge
 * of TRUNK (a ref), a commit only taking its CI lists and the commit made for `hooks.landPrepare`
 * are no fix. A commit of docs or tests is one.
 */
export function unfixed(
  repo: string,
  trunk: string,
  reviewed: string,
  tip: string,
  lists: string[] = ciListPaths(),
): boolean {
  const own = gitOut(
    repo,
    "log",
    "--no-merges",
    `--format=%H%x09%(trailers:key=${PREPARE_TRAILER},valueonly,separator=%x2C)`,
    `${reviewed}..${tip}`,
    "--not",
    trunk,
  );
  if (own === null)
    throw new SkepticError(`can't read the commits ${reviewed.slice(0, 7)}..${tip.slice(0, 7)}`);
  return own
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t"))
    .every(([sha, prepared]) => !!prepared || takesLists(repo, trunk, sha!, lists));
}

/** The reviewer's model for TOPIC, by its row's flags in MAIN's registry (roles/table.ts). */
export function codeReviewModel(topic: string, main: string, env: NodeJS.ProcessEnv = process.env): string {
  let flags: string[] = [];
  try {
    flags = rowFlags(topic, main, env);
  } catch (e) {
    console.error(
      `code-review: ${topic}'s row can't be read (${e instanceof Error ? e.message : e}), so the review runs on its usual model`,
    );
  }
  return describe("review", { when: "job", flags }).model.claude ?? "";
}

/** A child's stdout, or a SkepticError with its stderr: one step of the review through the skeptic's own command. */
function skeptic(args: string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const r = spawnSync(process.execPath, [SKEPTIC, ...args], {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status === 0) return r.stdout;
  throw new SkepticError(
    `skeptic ${args[0]}: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim()}`,
  );
}

/** Past the round-3 blockers of the review ID, with a commit on top: what is left to do. */
export const usersCall = (id: string): string =>
  `a commit is on top of ${id}'s round-3 blockers, and there is no round 4 to review it: it is the user's call. Once the other checks pass, ask them; on their word the same command with --by-user lands it, else close it for a replan`;

/** Review TOPIC at TIP in the worktree CWD (see the header); never throws for a reviewer that gave no answer. */
export async function codeReview({
  topic,
  tip,
  dir,
  cwd,
  main,
  timeLimit,
  env = process.env,
}: {
  topic: string;
  tip: string;
  /** the folder its files go in */
  dir: string;
  cwd: string;
  main: string;
  /** milliseconds */
  timeLimit: number;
  env?: NodeJS.ProcessEnv;
}): Promise<CheckAnswer> {
  const records = skepticDir(main, env);
  const { config } = loadConfig({ env });
  const trunk = trunkRef(cwd, config.branches.trunk);
  if (!trunk) throw new SkepticError(`no trunk ${config.branches.trunk} in ${cwd}`);
  const last = lastCodeReview(records, topic, tip, cwd);
  const blocked = last?.verdict === "blockers" ? last : null;
  const round = codeNextRound(records, topic, tip, cwd);
  const stored = (r: SkepticRecord | null, note: string): CheckAnswer => {
    const { findings, others } = split(r?.findings ?? []);
    return {
      result: "failed",
      note,
      findings: findings.length ? findings : [{ where: topic, what: note }],
      others,
      ...(r?.round ? { round: r.round } : {}),
      ...(r?.goals ? { goals: r.goals } : {}),
    };
  };
  const onTop = blocked && !unfixed(cwd, trunk, blocked.tip!, tip, ciListPaths(config));
  // Its findings may be fixed and no review will say so: they aren't listed as to fix (RISA-4727).
  if (round === 4 && onTop) return { ...stored(blocked, usersCall(blocked.id)), findings: [], others: [] };
  if (round === 4) return stored(blocked, NO_ROUND_4);
  if (round === 0) return stored(blocked, FIX_FIRST);
  if (blocked && !onTop)
    return stored(
      blocked,
      `${blocked.id} found blockers, and no commit of the branch's own is on top: these are its findings, with no new review`,
    );

  mkdirSync(dir, { recursive: true });
  const file = (name: string) => join(dir, `code-review${name}`);
  const reviewed = codeReviewedBelow(records, topic, tip, cwd, trunk);
  const diff = fixDiff(cwd, trunk, tip, reviewed?.tip ?? null);
  if (diff === null) throw new SkepticError(`can't read the diff to ${tip.slice(0, 7)}`);
  writeFileSync(file(".diff"), diff);
  writeFileSync(file("-evidence.md"), `The diff to review is the file ${file(".diff")}\n`);
  const earlier = reviewed?.verdict === "blockers" ? reviewed : null;
  if (earlier)
    writeFileSync(
      file("-earlier.md"),
      `${["blockers", earlier.why, ...(earlier.findings ?? []).map(findingLine)].join("\n")}\n`,
    );
  const sub: NodeJS.ProcessEnv = { ...env, [SKEPTIC_DIR_VAR]: records };
  const at = ["--topic", topic, "--tip", tip, "--round", String(round)];
  const brief = skeptic(
    [
      ...["brief", "code", ...at, "--evidence", file("-evidence.md")],
      ...(earlier ? ["--earlier", file("-earlier.md")] : []),
    ],
    cwd,
    sub,
  );
  writeFileSync(file("-brief.md"), brief);

  const answerFile = file("-answer.md");
  let text;
  try {
    text = await runSkeptic({
      brief: file("-brief.md"),
      out: answerFile,
      cwd,
      agent: "risa-code-skeptic",
      model: codeReviewModel(topic, main, env),
      timeLimit,
    });
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    return notRun(e.message, { round });
  }
  try {
    const { verdict, why, findings } = readCodeAnswer(text);
    const id = skeptic(
      ["record", "--kind", "code", ...at, "--verdict", verdict, "--why", why, "--findings", answerFile],
      cwd,
      sub,
    ).split("\n")[0];
    const goals = getRecord(records, id)?.goals;
    return {
      result: verdict === "go" ? "passed" : "failed",
      note: `${id} ${verdict}: ${why}`,
      ...split(findings),
      round,
      ...(goals ? { goals } : {}),
      files: [answerFile],
    };
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    return notRun(`the reviewer's answer, ${answerFile}, can't be read and isn't recorded: ${e.message}`, {
      round,
      files: [answerFile],
    });
  }
}

if (isMain(import.meta.url)) {
  const [topic, ...argv] = process.argv.slice(2);
  const opts = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) opts.set(argv[i]!, argv[i + 1] ?? "");
  const need = (name: string): string => {
    const v = opts.get(name);
    if (!v)
      throw new Error(
        "usage: code-review.ts <topic> --tip <sha> --dir <d> --main <main> --answer <file> --minutes <n>",
      );
    return v;
  };
  let answer: CheckAnswer;
  try {
    answer = await codeReview({
      topic: topic || need("<topic>"),
      tip: need("--tip"),
      dir: need("--dir"),
      cwd: process.cwd(),
      main: need("--main"),
      timeLimit: Number(need("--minutes")) * 60_000,
    });
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    answer = notRun(e.message);
  }
  writeAnswer(need("--answer"), answer);
  console.log(`${answer.result}: ${answer.note}`);
}
