// The machine-wide out-of-credits mark (RISA-1458): landing/review.sh's word to the user
// that Codex has run out of credits, once per outage. Adding credits is the
// user's call, so they hear of it; landings meanwhile go ahead with --no-review.
//
// The mark is a file in the main checkout's .loops/ (.codex-credits.json:
// { since, pr, head, branch }). The first out-of-credits verdict with no mark
// writes it (exclusively: two reviews at once file one report) and files one
// report (commands/ask-front.ts's `ask --report`, the CLI); while it stands, more out-of-credits
// verdicts, on any PR, file nothing. A real review of a head (clean, not carried,
// or findings) clears it and files a short "reviews again" report, counting the
// landings since `since` when the run log can be read (land-end events that
// landed a PR). Anything else (waiting, stale, a carried clean) leaves it be.
//
//   node landing/codex-credits.ts --mark <file> --asks <dir> --loops <folder> --cmd <risa>
//     --branch <b> --pr <n>   the verdict's JSON on stdin
//
// --loops is the folder whose run log is read (RISA_RUN_LOG over it); --log names the file itself, as
// an older review.sh passes it. It prints a line when it files a report; a failure warns on stderr and exits 0:
// the review's verdict never waits on it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { topicOfBranch } from "./run-log.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The verdict fields the mark reads (codex-verdict.ts's verdict). */
export type Verdict = {
  state?: string;
  carriedFrom?: string | null;
  outOfCreditsAt?: string | null;
  headSha?: string | null;
};

/** The mark file's content: {} when it can't be parsed. */
type Mark = { since?: string; pr?: number; head?: string | null; branch?: string };

/** Did Codex itself answer on the head: a findings verdict, or a clean one not carried from an older head? */
export const realReview = (v: Verdict) => v.state === "findings" || (v.state === "clean" && !v.carriedFrom);

/** Whether Codex is out of credits, as the mark in MAIN, the main checkout, says. */
export const codexOut = (main: string): boolean => existsSync(join(main, ".loops", ".codex-credits.json"));

const readMark = (file: string): Mark | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`codex-credits: can't read the mark ${file}: ${(e as Error).message}`);
    return existsSync(file) ? {} : null;
  }
};

/** PR landings in the run log at or after since, or null when the log can't be read. */
export function landingsSince(log: string, since: string) {
  let text: string;
  try {
    text = readFileSync(log, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`codex-credits: can't read the run log ${log}: ${(e as Error).message}`);
    return null;
  }
  let n = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e.kind === "land-end" && e.landed === true && e.path === "pr" && String(e.time) >= String(since))
        n++;
    } catch {
      // fallback: a torn line counts for nothing
    }
  }
  return n;
}

/**
 * What a verdict does to the mark: { report, topic } to file, or null. Writes or
 * removes the mark file as it goes; file(text, topic) files the report.
 */
export function noteVerdict(
  v: Verdict,
  {
    mark,
    log,
    cmd = "risa",
    branch,
    pr,
    now = new Date(),
  }: { mark: string; log: string; cmd?: string; branch: string; pr: number; now?: Date },
) {
  const topic = topicOfBranch(branch) || "review";
  if (v.state === "out-of-credits") {
    const since = v.outOfCreditsAt || now.toISOString();
    mkdirSync(dirname(mark), { recursive: true });
    try {
      writeFileSync(mark, JSON.stringify({ since, pr, head: v.headSha ?? null, branch }) + "\n", {
        flag: "wx",
      });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return null; // There already: this outage is reported.
      throw e;
    }
    return {
      topic,
      report:
        `Codex is out of credits since ${since} (seen on PR #${pr}, ${branch}). ` +
        `Landings go ahead with --no-review (CI and the land gates still run) until credits are added; ` +
        `once they are, \`${cmd} review ${topic} --again\` asks Codex again.`,
    };
  }
  if (!realReview(v)) return null;
  const was = readMark(mark);
  if (!was) return null;
  rmSync(mark, { force: true });
  const n = was.since ? landingsSince(log, was.since) : null;
  const count = n == null ? "" : `; ${n === 0 ? "no" : n} landing${n === 1 ? "" : "s"} went without it`;
  return {
    topic,
    report: `Codex reviews again since ${now.toISOString()} (PR #${pr}, ${branch})${count}.`,
  };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    const v = JSON.parse(readFileSync(0, "utf8"));
    const out = noteVerdict(v, {
      mark: opt("mark"),
      log: opt("log") ?? runLogIn(process.env, opt("loops") ?? ".loops"),
      cmd: opt("cmd"),
      branch: opt("branch"),
      pr: Number(opt("pr")),
    });
    if (out) {
      const r = spawnSync(
        process.execPath,
        [join(HERE, "..", "commands", "ask-front.ts"), "ask", "--topic", out.topic, "--report", out.report],
        {
          stdio: ["ignore", "ignore", "inherit"],
          env: { ...process.env, RISA_ASKS_DIR: process.env.RISA_ASKS_DIR || opt("asks") },
        },
      );
      if (r.status !== 0) console.error(`review: couldn't file the report: ${out.report}`);
      else console.error(`review: told the user: ${out.report}`);
    }
  } catch (e) {
    console.error(`review: the out-of-credits mark failed (${(e as Error).message}); ignored`);
  }
}
