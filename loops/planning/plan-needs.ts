// What a plan says its topic needs of a machine (RISA-6299): one line of its text, `Needs: none` or
// `Needs: ios-build, safari`, whose words are the needs' ids (config/machine-needs.ts). The plan's
// landing marks the topic's row by it, and `check-plan --plan` asks for it before the plan is reviewed.
import { NEEDS } from "../config/machine-needs.ts";
import { fenceReader } from "../shared/headings.ts";

/** What a plan says it needs, each id once; or why its line can't be taken. */
export type PlanNeeds = { ok: true; needs: string[] } | { ok: false; why: string };

const IDS: readonly string[] = NEEDS.map((n) => n.id);
/** The line to write, as a refusal says it. */
const ASKED = `write one line, \`Needs: none\` or those of ${IDS.join(", ")} it needs of a machine (\`Needs: ${IDS[0]}, ${IDS[2]}\`)`;

/** TEXT's `Needs:` line, at the start of a line and outside code fences; null TEXT: there is no plan. */
export function planNeeds(text: string | null): PlanNeeds {
  const fenced = fenceReader();
  const lines = (text ?? "").split(/\r?\n/).filter((line) => !fenced(line) && /^Needs:/.test(line));
  if (!lines.length) return { ok: false, why: `the plan doesn't say what it needs: ${ASKED}` };
  if (lines.length > 1) return { ok: false, why: `the plan has ${lines.length} \`Needs:\` lines: ${ASKED}` };
  const words = lines[0]!
    .slice("Needs:".length)
    .split(",")
    .map((w) => w.trim());
  if (words.length === 1 && words[0] === "none") return { ok: true, needs: [] };
  const unknown = words.filter((w) => !IDS.includes(w));
  if (unknown.length)
    return {
      ok: false,
      why: `the plan's \`Needs:\` line names ${unknown.map((w) => `"${w}"`).join(", ")}, which isn't a need: ${ASKED}`,
    };
  return { ok: true, needs: [...new Set(words)] };
}
