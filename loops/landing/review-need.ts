// Which reviews a change is owed before it lands, by what it is (RISA-5872, the user's pick of 2026-12-30):
//
//   none    ordinary docs and moves of the Risa pin alone
//   code    the code review alone: Markdown that agents act on (a prompt, a skill, a role doc), and docs and
//           tooling, a change that proposes no CI tier
//   codex   the code review and Codex's: the rest, and whatever git, the config or the check plan can't say
//
//   node landing/review-need.ts <repo> <base> <tip>
//       one line: `none`, `code <what turns Codex's review off>` or `codex`; exit 2 on a wrong call.
//       landing-lib.sh's review_need, for pr.sh and review.sh
//
// Which PR types ask Codex at all is the config's to say (codex-types.ts), asked beside this.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { CONFIG_DIR, CONFIG_FILE, CONFIG_NAME, loadConfig } from "../config/config.ts";
import { PROMPT_TEXT, pinOnlyFiles, readPackages } from "../package-diff.ts";
import { isMain } from "../shared/is-main.mjs";
import { type GitIn, gitIn } from "./phase-run.ts";
import { must } from "./trunk-drift.ts";

const CHECK_PLAN = join(import.meta.dirname, "..", "check-plan.mjs");

/** What the rule reads of a project's config. */
type Roles = { roles?: Record<string, { additions?: string; replacement?: string }> };

/** The Markdown agents act on in any project, as a RegExp source on the whole path: Risa's own prompts and role docs, and folders of prompts, skills, agents or commands. */
const ACTED_ON = [
  PROMPT_TEXT,
  "loops/docs/.+",
  "(?:.*/)?(?:prompts|skills)/.+",
  "(?:.*/)?\\.claude/(?:agents|commands)/.+",
];

const literal = (path: string) => path.replace(/^\.\//, "").replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** The project's own config, or with none that loads, said on stderr, no role's file. */
function ownConfig(): Roles {
  try {
    return loadConfig().config;
  } catch (e) {
    console.error(
      `review-need: no role doc of the project's is told from its other docs: the config didn't load (${e instanceof Error ? e.message : e})`,
    );
    return {};
  }
}

/**
 * The docs no review is owed, as a RegExp source: Markdown, but what agents act on, a file CONFIG's `roles` names
 * included. A code review's go carries over a later commit of these alone (land-skeptic.ts codeGo).
 */
export function ordinaryDocs(config: Roles = ownConfig()): string {
  const named = Object.values(config.roles ?? {})
    .flatMap((role) => [role.additions, role.replacement])
    .filter((file) => file !== undefined)
    .map((file) => `${literal(file)}$`);
  return `^(?!${[...ACTED_ON, ...named].join("|")}).*\\.md$`;
}

/** The files BASE...TIP changes, both sides of a rename, and where the two parted. */
function changedFrom(git: GitIn, base: string, tip: string): { files: string[]; from: string } {
  // -z: git quotes a name with other than plain letters in it, and its `.md` then ends in a quote.
  const files = must(git, "diff", "--name-only", "--no-renames", "-z", `${base}...${tip}`)
    .split("\0")
    .filter(Boolean);
  return { files, from: files.length ? must(git, "merge-base", base, tip) : base };
}

/**
 * Whether BASE...TIP in REPO changes something and none of it is owed a review: every file one of DOCS, a RegExp
 * source, or moving the Risa pin alone. Throws where git can't say.
 */
export function nothingToReview(repo: string, base: string, tip: string, docs = ordinaryDocs()): boolean {
  const { files, from } = changedFrom(gitIn(repo), base, tip);
  const doc = new RegExp(docs);
  const rest = files.filter((file) => !doc.test(file));
  if (!rest.length) return files.length > 0;
  const configs = [CONFIG_NAME, `${CONFIG_DIR}/${CONFIG_FILE}`];
  const pins = pinOnlyFiles(readPackages(rest, { repo, base: from, head: tip, configs }));
  return rest.every((file) => pins.has(file));
}

/** The CI tier BASE...TIP proposes by its own files, no wave's floor on it; "" when the check plan can't say. */
function proposedBy(repo: string, base: string, tip: string): string {
  const args = [CHECK_PLAN, "--propose", "--repo", repo, "--base", base, "--head", tip];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.status === 0) return r.stdout.split("\n")[0]!;
  console.error(`review-need: the check plan can't say the change's tier: ${r.stderr.trim()}`);
  return "";
}

/**
 * What turns Codex's review of BASE...TIP in REPO off, in words that follow "turned off by": it is Markdown alone, or
 * docs and tooling. "" where Codex is asked, or nothing can say.
 */
export function codexOffBy(repo: string, base: string, tip: string): string {
  const { files } = changedFrom(gitIn(repo), base, tip);
  if (!files.length) return "";
  if (files.every((file) => file.endsWith(".md"))) return "what the change is, Markdown alone";
  return proposedBy(repo, base, tip) === "none"
    ? "what the change is, docs and tooling alone (tier none)"
    : "";
}

/** The command's line: what BASE...TIP in REPO is owed. Throws where git can't say. */
export function reviewNeed(repo: string, base: string, tip: string): string {
  if (nothingToReview(repo, base, tip)) return "none";
  const off = codexOffBy(repo, base, tip);
  return off ? `code ${off}` : "codex";
}

if (isMain(import.meta.url)) {
  const [repo, base, tip] = process.argv.slice(2);
  if (!repo || !base || !tip) {
    console.error("usage: review-need.ts <repo> <base> <tip>");
    process.exit(2);
  }
  try {
    console.log(reviewNeed(repo, base, tip));
  } catch (e) {
    // The strictest answer: a change nobody could read is owed both.
    console.error(`review-need: ${e instanceof Error ? e.message : e}`);
    console.log("codex");
  }
}
