// Each kind's prompt from fictional facts, in one place: the tests of which sections a fact turns on
// (roles/prompt.test.mjs) and of how long a prompt may be (commands/prompt-size.test.mjs) make theirs
// from these. Pure: no process starts.
import { prompt, type CommonFacts, type Prompt, type PromptFacts, type PromptKind } from "../roles/door.ts";

export const COMMON: CommonFacts = {
  commands: {
    prd: "bake",
    backlog: "bake list",
    check: "bake check",
    toolingTests: "bake check tools",
    log: "bake log",
    docBudget: "bake budget",
    format: "bake format",
  },
  paths: {
    agentsDoc: "BAKERS.md",
    plans: "work/plans",
    docs: "work/docs",
    inbox: "work/inbox.md",
    preferences: "work/taste.md",
  },
  prefixes: { id: "SAM-", prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "mend/" },
  project: "bakery",
  trunk: "dev",
  main: "/srv/bakery",
  loopsDir: "/srv/bakery/.loops",
  roleDocs: { config: {}, root: "/srv/bakery" },
  prefsInStore: false,
  noAgentTool: false,
};
/** What a kind's facts hold beside the common ones. */
type Own<K extends PromptKind> = Omit<PromptFacts[K], keyof CommonFacts>;

const BACKLOG: Own<"backlog"> = {
  ...{ brief: null, peers: [], fleetLine: "", memoryLine: "", waits: [], persona: null },
  ...{ extra: null, interactive: true, hub: true, sharing: [] },
};
const HOTFIX: Own<"hotfix"> = { name: "trim", by: null, item: null, fix: null, persona: null, hub: true };
const TRUNK_INBOX: Own<"inbox"> = {
  mainPrd: "bake -C /srv/bakery",
  inbox: { command: "bake -C /srv/bakery list" },
  persona: null,
};
const TOPIC = {
  topic: "loaf",
  storeTopic: false,
  hasPrd: true,
  fixes: false,
  auto: false,
  resume: false,
  waits: [],
};
const LED = { waves: "itself" as const, standing: false };
const PLANNED: Own<"plan"> = {
  topic: "loaf",
  storeTopic: false,
  builder: false,
  fixes: false,
  auto: false,
  items: [],
  checkPlan: "/srv/check-plan",
  waits: [],
};
export const SLICE: Own<"slice"> = {
  topic: "loaf",
  hasPrd: true,
  n: 3,
  continuing: false,
  worktree: "/srv/bakery/.loops/loaf-3",
  branch: "slice/loaf/3",
  topicBranch: "prd/loaf",
  scope: "loaf",
  fields: ["Stack: no", "Reads: none"],
  warnings: [],
  side: null,
  commitTail: ", ending `(slice 3, SAM-9)`",
  brief: null,
  redoBrief: null,
  testFile: false,
  ownSession: false,
  stack: null,
  attempt: null,
  mayStepUp: false,
};
const RESEARCHER: Own<"researcher"> = {
  name: "flows",
  brief: null,
  persona: null,
  interactive: true,
  hub: true,
};
const LEAD: Own<"lead"> = {
  area: "ovens",
  brief: null,
  notes: { charter: "lead-charter-bakery--ovens", standing: "lead-record-bakery--ovens" },
  chat: "bakery",
};
export const WORN = { persona: { rank: "Admiral", name: "Morrow" }, flavor: "starfleet" };

/** One kind's prompt: facts of its own, then of every kind's. */
type Maker<K extends PromptKind> = (extra?: Partial<Own<K>>, common?: Partial<CommonFacts>) => Prompt;

export const backlog: Maker<"backlog"> = (extra, common) =>
  prompt("backlog", { ...COMMON, ...common, ...BACKLOG, ...extra });
export const guide: Maker<"backlog-guide"> = (extra, common) =>
  prompt("backlog-guide", { ...COMMON, ...common, dispatcher: null, ...extra });
export const orchestrator: Maker<"orchestrator"> = (extra, common) =>
  prompt("orchestrator", { ...COMMON, ...common, ...TOPIC, ...LED, ...extra });
export const builder: Maker<"builder"> = (extra, common) =>
  prompt("builder", { ...COMMON, ...common, ...TOPIC, card: null, ...extra });
export const plan: Maker<"plan"> = (extra, common) =>
  prompt("plan", { ...COMMON, ...common, ...PLANNED, ...extra });
export const slice: Maker<"slice"> = (extra, common) =>
  prompt("slice", { ...COMMON, ...common, ...SLICE, ...extra });
export const hotfix: Maker<"hotfix"> = (extra, common) =>
  prompt("hotfix", { ...COMMON, ...common, ...HOTFIX, ...extra });
export const inbox: Maker<"inbox"> = (extra, common) =>
  prompt("inbox", { ...COMMON, ...common, ...TRUNK_INBOX, ...extra });
export const researcher: Maker<"researcher"> = (extra, common) =>
  prompt("researcher", { ...COMMON, ...common, ...RESEARCHER, ...extra });
export const lead: Maker<"lead"> = (extra, common) =>
  prompt("lead", { ...COMMON, ...common, ...LEAD, ...extra });
export const task: Maker<"task"> = (extra, common) =>
  prompt("task", { ...COMMON, ...common, name: "ship-v1", brief: "Ship it.", ...extra });
export const coordinator: Maker<"coordinator"> = (extra, common) =>
  prompt("coordinator", { ...COMMON, ...common, waits: [], chat: null, ...extra });

/** Each kind with the least its facts may hold. */
export const LEAST: Record<PromptKind, (common?: Partial<CommonFacts>) => Prompt> = {
  orchestrator: (common) => orchestrator({}, common),
  builder: (common) => builder({}, common),
  plan: (common) => plan({}, common),
  slice: (common) => slice({}, common),
  backlog: (common) => backlog({}, common),
  "backlog-guide": (common) => guide({}, common),
  coordinator: (common) => coordinator({}, common),
  hotfix: (common) => hotfix({}, common),
  inbox: (common) => inbox({}, common),
  lead: (common) => lead({}, common),
  recover: (common) => prompt("recover", { ...COMMON, ...common }),
  researcher: (common) => researcher({}, common),
  task: (common) => task({}, common),
  tender: (common) => prompt("tender", { ...COMMON, ...common }),
  tidy: (common) => prompt("tidy", { ...COMMON, ...common }),
};
