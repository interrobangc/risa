// Which PR types ask for a Codex review (RISA-4567): `codexReview` in the project's config and in
// the machine's, one flag per type, every type on by default. The project's flag wins over the
// machine's, type by type, as `lander.model` wins over `sessions.landerModel`.
//
//   node codex-types.ts     one line per type: `<type> on|off <the key that decided it>`; exit 2,
//                           one line on stderr, on a config that doesn't load
//
// landing/codex-type.sh reads it for pr.sh, review.sh and land.sh, so the ask, the wait and the
// landing's gate never disagree.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CODEX_REVIEW_TYPES, loadConfig, type CodexReviewType } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";

type Flags = Partial<Record<CodexReviewType, boolean>>;

/** Whether TYPE's PRs ask Codex, and what decided it, in words. */
export function codexAsked(
  type: CodexReviewType,
  config: { codexReview?: Flags } | null | undefined,
  machine: { codexReview?: Flags } | null | undefined,
): { on: boolean; why: string } {
  const own = config?.codexReview?.[type];
  if (own !== undefined) return { on: own, why: `codexReview.${type} in the project's config` };
  const shared = machine?.codexReview?.[type];
  if (shared !== undefined) return { on: shared, why: `codexReview.${type} in the machine config` };
  return { on: true, why: "the default" };
}

const isMain = (): boolean => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path: not run as a command
    return false;
  }
};

if (isMain()) {
  try {
    const { config } = loadConfig();
    const machine = loadMachineConfig();
    for (const type of CODEX_REVIEW_TYPES) {
      const { on, why } = codexAsked(type, config, machine);
      console.log(`${type} ${on ? "on" : "off"} ${why}`);
    }
  } catch (e) {
    console.error(`codex-types: ${(e instanceof Error ? e.message : String(e)).replace(/\n/g, "; ")}`);
    process.exit(2);
  }
}
