// `risa ask --evidence <file>`: a question's skeptic, run by the command that files it. It
// writes the evidence (the question and options exactly as they will be filed, the session's
// own file, then each backlog item either names, since the skeptic can't read the hub), runs
// the skeptic role's one-shot on the ask brief, reads its answer and records the verdict.
// ask-filing.ts files by what it returns. An answer that can't be read, a failed run or the time
// limit throws a SkepticError and records nothing; the folder it names keeps the brief, the
// evidence and any answer. RISA_ASK_SKEPTIC_MIN: the limit in minutes (10; fractions allowed).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backlogIds, loadConfig } from "../config/config.ts";
import { briefParts, joinParts } from "./skeptic-briefs.ts";
import { runSkeptic } from "./skeptic-run.ts";
import { getRecord } from "./record-store.ts";
import { recordVerdict } from "./records.ts";
import { type FixRules, readRules } from "./review-rules.ts";
import { SkepticError } from "./verdict-values.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const BACKLOG = join(import.meta.dirname, "../commands/backlog-front.ts");

/** How long an ask's skeptic may take, in minutes. */
const LIMIT_MIN = 10;

const limitMs = () => {
  const n = Number(process.env.RISA_ASK_SKEPTIC_MIN);
  return (n > 0 ? n : LIMIT_MIN) * 60_000;
};

export type AskAnswer = {
  verdict: "ask" | "decide";
  option: string | null;
  why: string;
  wording: string | null;
};

/** A verdict line: `ask`, or `decide <option>`, perhaps in Markdown's marks. */
const VERDICT = /^[*`\s]*(ask|decide)\b[*`:]*\s*(.*?)\s*$/i;
const WORDING = /^[*`\s]*Wording:[*`]*\s*/i;
/** A wording part that asks for nothing. */
const NO_CHANGE = /^(none|n\/a|unchanged|no changes?)\b[^\n]{0,20}$/i;

const unmarked = (s: string) => s.replace(/^[*`"']+|[*`"']+$/g, "").trim();

/** The one of OPTIONS that NAMED is: its exact text, else the only one that is it but for case. */
const offered = (named: string, options: string[]): string | null => {
  for (const name of [named.trim(), unmarked(named)]) {
    const exact = options.find((o) => o.trim() === name);
    if (exact != null) return exact;
    const folded = options.filter((o) => o.trim().toLowerCase() === name.toLowerCase());
    if (folded.length === 1) return folded[0]!;
  }
  return null;
};

/** The skeptic's ANSWER to a question with OPTIONS, or a string saying why it can't be read. */
export function readAnswer(answer: string, options: string[]): AskAnswer | string {
  const lines = answer.split("\n");
  const first = lines.findIndex((l) => l.trim());
  const [, word = "", rest = ""] = VERDICT.exec(lines[first] ?? "") ?? [];
  const verdict = word.toLowerCase();
  if (verdict !== "ask" && verdict !== "decide")
    return "its first line is no verdict (ask, or decide <option>)";
  if (verdict === "ask" && /\w/.test(rest)) return "its first line says more than `ask`";
  const option = verdict === "decide" ? offered(rest, options) : null;
  if (verdict === "decide" && option == null) return `it decided "${rest}", which isn't one of the options`;
  const after = lines.slice(first + 1);
  const why = after.find((l) => l.trim())?.trim() ?? "";
  if (!why || WORDING.test(why)) return "it gave no line of why";
  const at = after.findIndex((l) => WORDING.test(l));
  const wording = at < 0 ? "" : after.slice(at).join("\n").replace(WORDING, "").trim();
  return { verdict, option, why, wording: wording && !NO_CHANGE.test(wording) ? wording : null };
}

/** Every backlog item TEXT names, as `backlog show` prints it, or a line saying it couldn't be read. */
function itemsNamed(text: string, config: Record<string, any>): string[] {
  const { lookupPattern, normalize } = backlogIds(config as Parameters<typeof backlogIds>[0]);
  const ids = new Set((text.match(new RegExp(`\\b${lookupPattern}\\b`, "g")) ?? []).map(normalize));
  return [...ids].map((id) => {
    const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, "show", id], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const why = (r.stderr || r.error?.message || `exit ${r.status}`).trim().split("\n")[0];
    return `## The item ${id}\n\n${r.status === 0 ? r.stdout.trim() : `It couldn't be read: ${why}`}`;
  });
}

export type Question = {
  question: string;
  options: string[];
  recommended: string | null;
  askerClass: "defaults" | "waits";
  topic: string;
};

const questionPart = ({ question, options, recommended, askerClass, topic }: Question) =>
  [
    "## The question, exactly as it will be filed",
    `Topic: ${topic}`,
    question,
    options.length ? `Options:\n\n${options.map((o) => `- ${o}`).join("\n")}` : "It offers no options.",
    recommended == null ? "The session recommends none." : `The session recommends: ${recommended}`,
    askerClass === "defaults"
      ? "With no answer, it takes the recommendation (`--defaults`)."
      : "It waits for the user however long that takes (`--waits`), so only `ask` fits.",
  ].join("\n\n");

/**
 * Ask a fresh skeptic about a question and record its verdict. FILE: the session's evidence;
 * FIXRULES: what reads the fix topics' rules (readRules').
 * `note` is set when its `decide` was taken as `ask`: a --waits question is always the user's.
 */
export async function askSkeptic(
  asked: Question & { file: string; skepticDir: string; session: string | null; fixRules: FixRules },
): Promise<AskAnswer & { id: string; note: string | null }> {
  const { file, skepticDir, session, fixRules, ...q } = asked;
  let evidence;
  try {
    evidence = readFileSync(file, "utf8").trim();
  } catch {
    throw new SkepticError(`can't read the evidence file ${file}; nothing was filed`);
  }
  if (!evidence) throw new SkepticError(`the evidence file ${file} is empty; nothing was filed`);
  // A store that can't answer would refuse the verdict after the run: ask it first.
  getRecord(skepticDir, "s1");
  const { config, root } = loadConfig();
  const rules = readRules(root, fixRules, config);
  const whole = [
    questionPart(q),
    `## The session's evidence\n\n${evidence}`,
    ...itemsNamed(`${q.question}\n${q.options.join("\n")}\n${evidence}`, config),
  ].join("\n\n");
  const brief = joinParts(
    briefParts("ask", { evidence: whole, rules, plan: { topic: q.topic, text: null } }),
  );

  const kept = mkdtempSync(join(tmpdir(), "risa-ask-skeptic-"));
  const briefFile = join(kept, "brief.md");
  writeFileSync(briefFile, brief);
  let read: AskAnswer | string;
  try {
    const answer = await runSkeptic({
      brief: briefFile,
      out: join(kept, "answer.md"),
      cwd: process.cwd(),
      agent: "risa-skeptic",
      timeLimit: limitMs(),
    });
    read = readAnswer(answer, q.options);
    if (typeof read === "string") throw new SkepticError(`${read}. It said:\n${answer.trim()}\n`);
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    throw new SkepticError(
      `no verdict from the skeptic: ${e.message}\nNothing was recorded or filed. Its brief and any answer are in ${kept}`,
      e.code,
    );
  }
  rmSync(kept, { recursive: true, force: true });

  const barred = read.verdict === "decide" && q.askerClass === "waits";
  const got: AskAnswer = barred
    ? { ...read, verdict: "ask", option: null }
    : { ...read, wording: read.verdict === "ask" ? read.wording : null };
  const { id } = recordVerdict(skepticDir, {
    kind: "ask",
    verdict: got.verdict,
    why: got.why,
    option: got.option,
    topic: q.topic,
    session,
    question: q.question,
    offers: q.options,
    askerClass: q.askerClass,
    wording: got.wording,
  });
  const note = barred
    ? `The skeptic would decide "${read.option}", but a question that waits for the user is theirs: it goes to them.`
    : null;
  return { ...got, id, note };
}
