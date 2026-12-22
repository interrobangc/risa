// A kind's prompt (door.ts), from the facts its caller gathered: the whole text and the sections it
// chose, or a thrown fault and nothing. Each kind's facts are typed, so a missing one doesn't compile.
// The words are Markdown, words/<kind>.md; what a kind turns on is its module in kinds/; how, and the
// rules several share, compose.ts.
import { Composer } from "./compose.ts";
import type { CommonFacts, Prompt } from "./compose.ts";
import { backlog, backlogGuide } from "./kinds/backlog.ts";
import type { BacklogFacts, GuideFacts } from "./kinds/backlog.ts";
import { hotfix } from "./kinds/hotfix.ts";
import type { HotfixFacts } from "./kinds/hotfix.ts";
import { inbox } from "./kinds/inbox.ts";
import type { InboxFacts } from "./kinds/inbox.ts";
import { coordinator, recover, researcher, task, tender, tidy } from "./kinds/standing.ts";
import type { CoordinatorFacts, ResearcherFacts, TaskFacts } from "./kinds/standing.ts";

/** Each kind's facts. */
export type PromptFacts = {
  backlog: BacklogFacts;
  "backlog-guide": GuideFacts;
  coordinator: CoordinatorFacts;
  hotfix: HotfixFacts;
  inbox: InboxFacts;
  recover: CommonFacts;
  researcher: ResearcherFacts;
  task: TaskFacts;
  tender: CommonFacts;
  tidy: CommonFacts;
};
export type PromptKind = keyof PromptFacts;

const KINDS: { [K in PromptKind]: (c: Composer, facts: PromptFacts[K]) => Prompt } = {
  backlog,
  "backlog-guide": backlogGuide,
  coordinator,
  hotfix,
  inbox,
  recover,
  researcher,
  task,
  tender,
  tidy,
};

/** KIND's prompt for FACTS. A fault in the words, or a value they print that has none, throws. */
export function prompt<K extends PromptKind>(kind: K, facts: PromptFacts[K]): Prompt {
  return KINDS[kind](new Composer(kind === "backlog-guide" ? "backlog" : kind, facts), facts);
}
