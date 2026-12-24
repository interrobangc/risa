// Whose word a landing that goes past a gate stands on (--force, --no-review): a land skeptic's go
// for this topic, tip and action (`--skeptic <id>`), or the user's (`--by-user`). A record's own rules
// are land-skeptic.ts's, which is asked as a program; here is what its answer means for the landing.
import type { PhaseResult } from "./phase-result.ts";

export type Word = {
  action: "force" | "no-review";
  tip: string;
  byUser: boolean;
  /** the skeptic records' ids given */
  skeptics: string[];
  /** why the action needs a word here, said after a refusal */
  because: string;
  /** what the project calls the tool's own command */
  risa: string;
  /** `land-skeptic.ts check` on the ids: 0 a go, 1 a no-go, past it a crash */
  ask(): { code: number; out: string; crash: string };
  say(line: string): void;
};

/** A go names `verdicts`, the landing report's line on it, and `skeptic_tip`, the tip it is for. */
export function authorize(w: Word): PhaseResult {
  const flag = `--${w.action}`;
  const because = w.because && `; ${w.because}`;
  const no = (why: string): PhaseResult => ({ outcome: "refuse", cause: "skeptic", why, exit: 1 });
  const go = (word: string): PhaseResult => {
    w.say(`${flag}: ${word}`);
    return { outcome: "go", values: { verdicts: `- \`${flag}\`: ${word}\n`, skeptic_tip: w.tip } };
  };
  if (w.byUser) return go("on the user's word (--by-user)");
  if (!w.skeptics.length)
    return no(
      `${flag} needs a skeptic's go (--skeptic <id>: \`${w.risa} prompt skeptic land --evidence <file>\`, then \`${w.risa} skeptic record --kind land --action ${w.action} --tip ${w.tip} …\`) or the user's word (--by-user)${because}`,
    );
  const { code, out, crash } = w.ask();
  if (code === 0) return go(`skeptic ${out}`);
  // A no-go is exit 1; past it is a crash, never read as a refusal (RISA-2804).
  if (code === 1) return no(`${flag} refused: ${out}${because}`);
  return no(
    `${flag}: the skeptic's go couldn't be read (landing/land-skeptic.ts check crashed, exit ${code}: ${out || "no output"}${crash && `; stderr: ${crash}`}); not a refusal: rerun once it reads`,
  );
}
