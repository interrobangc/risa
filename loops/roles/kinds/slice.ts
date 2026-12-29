// The prompt of the agent that builds one slice of a topic's plan. What it reads of the plan and the
// PRD is at its end, so it never opens the whole files.
import type { CommonFacts, Composer, Prompt } from "../compose.ts";

const WORDS = new URL("../words/slice.md", import.meta.url);

/** COMMANDS are those it runs where it works: a side project's check and formatter, for a slice there. */
export type SliceFacts = CommonFacts & {
  topic: string;
  hasPrd: boolean;
  n: number;
  /** An earlier agent worked in its worktree and stopped. */
  continuing: boolean;
  worktree: string;
  branch: string;
  /** The topic's branch, which it starts from. */
  topicBranch: string;
  /** The scope of its commit subjects. */
  scope: string;
  /** Its fields from the plan, a line each, and what is missing or wrong in them. */
  fields: readonly string[];
  warnings: readonly string[];
  /** The other project its code is in, and this topic's worktree, where its items' notes are written; null: none. */
  side: { project: string; home: string } | null;
  /** How its commit subjects end. */
  commitTail: string;
  /** Its section and what that needs of the plan and the PRD; null: the plan has no such slice. */
  brief: string | null;
  /** The file that says why it is built again; null: none, or it leads the session's first message. */
  redoBrief: string | null;
  /** The plan names test files of its own, and the project can run one file. */
  testFile: boolean;
  /** It is a session of its own, not a subagent. */
  ownSession: boolean;
  /** Its stack, and the variable that also holds the dev server's port; null: it has none. */
  stack: { portEnv: string | null } | null;
  /** The commits of the attempt it builds again, on a stronger model; null: none to review. */
  attempt: { tag: string; base: string } | null;
  /** It may ask for a stronger model. */
  mayStepUp: boolean;
};

/** The most words of the fields' warnings a prompt quotes: a plan's malformed value can be of any length. */
const WARNED = 10;
const cut = (text: string) => {
  const words = text.split(/\s+/);
  return words.length > WARNED ? `${words.slice(0, WARNED).join(" ")} …` : text;
};

export function slice(c: Composer, facts: SliceFacts): Prompt {
  const { side, stack, attempt } = facts;
  c.fill({
    topic: facts.topic,
    n: String(facts.n),
    worktree: facts.worktree,
    slice_branch: facts.branch,
    prd_branch: facts.topicBranch,
    fields: facts.fields.map((f) => `  - ${f}`).join("\n"),
    scope: facts.scope,
    commit_tail: facts.commitTail,
  });
  if (facts.hasPrd) c.switch("has-prd");
  if (side) {
    c.choose("side");
    c.fill({ repo: side.project, here: side.home });
  }
  if (facts.redoBrief) {
    c.choose("redo-brief");
    c.fill({ redo_brief: facts.redoBrief });
  }
  if (facts.testFile) c.choose("test-file");
  // The two wait on a long check differently (RISA-3695).
  if (facts.ownSession) c.choose("headless");
  if (facts.warnings.length) {
    c.choose("fields-warning");
    c.fill({ warnings: cut(facts.warnings.join("; ")) });
  }
  if (stack) {
    c.choose("stack");
    if (stack.portEnv) {
      c.switch("port-env");
      c.fill({ port_env: stack.portEnv });
    }
  }
  if (facts.commands.format) c.choose("format");
  // Built again, it reviews the attempt: `rerun` stands in for the continue lines that trust it.
  if (attempt) {
    c.choose("rerun");
    c.fill({ attempt_tag: attempt.tag, attempt_base: attempt.base });
  } else if (facts.mayStepUp) c.choose("step-up");
  if (facts.continuing) c.choose("continue");
  if (facts.brief) {
    c.choose("brief");
    c.fill({ brief: facts.brief });
  }
  return c.print(WORDS);
}
