// The brief of a slice that reruns after a code review blocked it (RISA-3092). Its words are words.md's.
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { RedoRefusal } from "./redo-log.ts";

type Finding = { level: string; where: string; what: string; slice?: number };

/** A part of the rerun brief (words.md), read when called. */
const part = (name: string, values: Record<string, unknown>, on: string[] = []) =>
  fragmentText(name, wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map(Object.entries(values).map(([k, v]) => [k, String(v)])),
    on: new Set(on),
  });

/**
 * Slice N's code-blocker rerun brief: the latest blockers code review's findings for it, and
 * the review id; refuses (RedoRefusal) with no blockers recorded or none for slice N.
 */
export async function codeBlockerBrief(
  main: string,
  topic: string,
  n: number | string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ id: string; text: string }> {
  const { codeRecordsSince, skepticDir } = await import("../review/door.ts");
  const dir = skepticDir(main, env);
  const slice = Number(n);
  const review = codeRecordsSince(dir, topic).findLast((r: { verdict?: string }) => r.verdict === "blockers");
  if (!review)
    throw new RedoRefusal(
      `${topic} has no code review with blockers recorded since its last landing: no code-blocker rerun of slice ${slice}`,
    );
  const findings: Finding[] = review.findings ?? [];
  const named = findings.some((f) => f.slice != null);
  const mine = named ? findings.filter((f) => f.slice === slice) : findings;
  if (!mine.length)
    throw new RedoRefusal(
      `code review ${review.id} (${topic}'s latest with blockers) names no finding on slice ${slice}: no code-blocker rerun`,
    );
  const findingLines = mine.map((f) =>
    part("code-blocker-finding", { level: f.level, where: f.where, what: f.what }),
  );
  const text = part(
    "code-blocker",
    { id: review.id, why: review.why, findings: findingLines.join("\n") },
    review.why ? ["why"] : [],
  );
  return { id: review.id, text: `${text}\n` };
}
