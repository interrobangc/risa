// Which PR types ask for a Codex review (RISA-4567): `codexReview` in the project's config and in
// the machine's, one flag per type, every type on by default. The project's flag wins over the
// machine's, type by type, as `lander.model` wins over `sessions.landerModel`.
//
//   node codex-types.ts     one line per type: `<type> on|off <the key that decided it>`; exit 2,
//                           one line on stderr, on a config that doesn't load
//   node codex-types.ts for hotfix|prd [<row>]
//                           one branch's PR: `on|off <the key>`, or `row` when the two types a prd/ branch
//                           can be differ and its row (code-row.ts) isn't given
//
// A landing's phases ask codexFor, and landing/codex-type.sh the program, for pr.sh and review.sh, so the
// ask, the wait and the landing's gate never disagree.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CODEX_REVIEW_TYPES, loadConfig, type CodexReviewType } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import type { Row } from "./pr-ready.ts";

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

type Config = Parameters<typeof codexAsked>[1];

/**
 * Whether a branch's PR asks Codex: a hotfix's by `hotfix`, a prd/ branch's by `fixTopic` where its ROW is
 * standing (a builder's too), else by `topic`. A row that couldn't be read asks when either of the two
 * does. Null: the two differ, and there is no ROW to tell by.
 */
export function codexFor(
  kind: "hotfix" | "prd",
  row: Row,
  config: Config,
  machine: Config,
): { on: boolean; why: string } | null {
  const asked = (type: CodexReviewType) => codexAsked(type, config, machine);
  if (kind === "hotfix") return asked("hotfix");
  const [topic, fixTopic] = [asked("topic"), asked("fixTopic")];
  if (topic.on === fixTopic.on) return topic;
  if (!row) return null;
  if (row === "unread") return topic.on ? topic : fixTopic;
  return row === "topic" ? topic : fixTopic;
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
    const [verb, kind, row = ""] = process.argv.slice(2);
    if (verb === "for") {
      const asked = codexFor(kind === "hotfix" ? "hotfix" : "prd", row as Row, config, machine);
      console.log(asked ? `${asked.on ? "on" : "off"} ${asked.why}` : "row");
    } else
      for (const type of CODEX_REVIEW_TYPES) {
        const { on, why } = codexAsked(type, config, machine);
        console.log(`${type} ${on ? "on" : "off"} ${why}`);
      }
  } catch (e) {
    console.error(`codex-types: ${(e instanceof Error ? e.message : String(e)).replace(/\n/g, "; ")}`);
    process.exit(2);
  }
}
