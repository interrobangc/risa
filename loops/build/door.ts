// Build's door (RISA-5043): the only module of build another context imports (seal.json, which also
// lists what it may export and the few taken by path); what build is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with a config that is
// missing or broken. The dispatcher's tick and the slot count load it on every pass, so what is heavy loads on a
// call: the watch's reading, the prompts (whose module ends the process on a broken config), a slice's
// start, the stack's way down, the slots and the down marks.
import { createRequire } from "node:module";
export { sliceMark } from "../shared/slice-subjects.ts";
export { readBranchMerged, sayUnread, sliceMerged, worktreeHeads } from "./slice-merged.ts";
export type { Facts, LockFacts } from "./inventory.ts";
export type { Deps as LanderDeps } from "./lander.ts";
export type { DirOpts } from "./lander-store.ts";
export type { DoneSoFar, Tail } from "./rm-registry.ts";
export type { FirstFacts, Prefixes } from "./rm-rules.ts";
export type { AddFacts, ForwardFacts } from "./new-rules.ts";
export type { FirstFacts as NewFirstFacts, LastFacts, SliceFacts } from "./new-start.ts";
export type { StartWait } from "./slot-wait.ts";
export type { SliceSources } from "./slice-prompt.ts";
export type { StartGiven, StartOptions, StartOutcome } from "./slice-start.ts";
export type { Finding, TidyBranch, TidyLoose, TidyRelease, TidyReleases } from "./tidy-facts.ts";
export type { TopicSources } from "./topic-prompt.ts";
export type { WatchSources } from "./watch-reading.ts";

const require = createRequire(import.meta.url);

// A slice's hand-off and its names (handoff.ts, slice-name.ts), loaded on the first call: both read roles' names,
// which a front that asks the door for a rule alone never needs.
const handoff = (): typeof import("./handoff.ts") => require("./handoff.ts");
export const handoffPath: typeof import("./handoff.ts").handoffPath = (...args) =>
  handoff().handoffPath(...args);
export const handoffSlice: typeof import("./handoff.ts").handoffSlice = (...args) =>
  handoff().handoffSlice(...args);
export const isFinal: typeof import("./handoff.ts").isFinal = (...args) => handoff().isFinal(...args);
export const readHandoff: typeof import("./handoff.ts").readHandoff = (...args) =>
  handoff().readHandoff(...args);
export const sliceOfName: typeof import("./handoff.ts").sliceOfName = (...args) =>
  handoff().sliceOfName(...args);
const sliceName = (): typeof import("./slice-name.ts") => require("./slice-name.ts");
export const handoffMarker: typeof import("./slice-name.ts").handoffMarker = (...args) =>
  sliceName().handoffMarker(...args);
export const recordName: typeof import("./slice-name.ts").recordName = (...args) =>
  sliceName().recordName(...args);
export const recordOf: typeof import("./slice-name.ts").recordOf = (...args) => sliceName().recordOf(...args);
export const sliceWorktree: typeof import("./slice-name.ts").sliceWorktree = (...args) =>
  sliceName().sliceWorktree(...args);

/** Take down a slice's stack at its hand-off (handoff-stack.ts), loaded on the first call. */
export const stackDownAtHandoff: typeof import("./handoff-stack.ts").stackDownAtHandoff = (...args) =>
  (require("./handoff-stack.ts") as typeof import("./handoff-stack.ts")).stackDownAtHandoff(...args);

/** The folder the watch keeps its files in (watch-state.ts), loaded on the first call. */
export const watchDirOf: typeof import("./watch-state.ts").watchDirOf = (...args) =>
  (require("./watch-state.ts") as typeof import("./watch-state.ts")).watchDirOf(...args);

/** What the watch last said of a topic: its pending actions and the marks. */
export const lastWatch: typeof import("./watch-state.ts").lastWatch = (...args) =>
  (require("./watch-state.ts") as typeof import("./watch-state.ts")).lastWatch(...args);

/** Writes the hand-off of the subagent slice whose stop an event is (handoff-write.ts), for an orchestrator's context hook. */
export const runSubagentHandoff: typeof import("./handoff-write.ts").runSubagentHandoff = (...args) =>
  (require("./handoff-write.ts") as typeof import("./handoff-write.ts")).runSubagentHandoff(...args);

const inventories = (): typeof import("./inventory.ts") => require("./inventory.ts");

/** What each worktree is and what a recover does about it, from the facts (inventory.ts). */
export const inventory: typeof import("./inventory.ts").inventory = (...args) =>
  inventories().inventory(...args);

/** An inventory as text. */
export const formatInventory: typeof import("./inventory.ts").formatInventory = (...args) =>
  inventories().formatInventory(...args);

/** The free disk under which it is low. */
export const minFreeGb: typeof import("./inventory.ts").minFreeGb = (...args) =>
  inventories().minFreeGb(...args);

const tidyFacts = (): typeof import("./tidy-facts.ts") => require("./tidy-facts.ts");
const tidyText = (): typeof import("./tidy-text.ts") => require("./tidy-text.ts");

/** What tidy's collector measures by: the ages a leftover goes at, the walk's bounds, a release's name. */
export const tidyLimits: typeof import("./tidy-facts.ts").tidyLimits = () => tidyFacts().tidyLimits();

/** What tidy may remove, asks about and keeps, from the facts (tidy.ts). */
export const tidy: typeof import("./tidy.ts").tidy = (...args) =>
  (require("./tidy.ts") as typeof import("./tidy.ts")).tidy(...args);

/** What holds a merged slice's worktree, or nothing. */
export const sliceHeld: typeof import("./tidy-work.ts").sliceHeld = (...args) =>
  (require("./tidy-work.ts") as typeof import("./tidy-work.ts")).sliceHeld(...args);

/** Tidy's lists as text. */
export const formatTidy: typeof import("./tidy-text.ts").formatTidy = (...args) =>
  tidyText().formatTidy(...args);

/** What tidy asks about, as one report's text. */
export const reportText: typeof import("./tidy-text.ts").reportText = (...args) =>
  tidyText().reportText(...args);

/** The releases always kept, of a list of names. */
export const newestReleases: typeof import("./tidy-machine.ts").newestReleases = (...args) =>
  (require("./tidy-machine.ts") as typeof import("./tidy-machine.ts")).newestReleases(...args);

const recoverRules = (): typeof import("./recover-rules.ts") => require("./recover-rules.ts");

/** What a down stops now (recover-rules.ts). */
export const upNow: typeof import("./recover-rules.ts").upNow = (...args) => recoverRules().upNow(...args);

/** The down record, merged with one already there. */
export const mergeRecord: typeof import("./recover-rules.ts").mergeRecord = (...args) =>
  recoverRules().mergeRecord(...args);

/** The epoch second of the next HH:MM. */
export const nextTime: typeof import("./recover-rules.ts").nextTime = (...args) =>
  recoverRules().nextTime(...args);

/** The next sleep of a wait until a time. */
export const waitUntil: typeof import("./recover-rules.ts").waitUntil = (...args) =>
  recoverRules().waitUntil(...args);

/** Why a stale lock stays, or "". */
export const mayClearLock: typeof import("./recover-rules.ts").mayClearLock = (...args) =>
  recoverRules().mayClearLock(...args);

/** What becomes of a stack's migrate marker. */
export const stackUpChoice: typeof import("./recover-rules.ts").stackUpChoice = (...args) =>
  recoverRules().stackUpChoice(...args);

/** Whether what failed keeps the dispatcher shut. */
export const holdsDispatcher: typeof import("./recover-rules.ts").holdsDispatcher = (...args) =>
  recoverRules().holdsDispatcher(...args);

/** What follows once the machine is back. */
export const afterInfrastructure: typeof import("./recover-rules.ts").afterInfrastructure = (...args) =>
  recoverRules().afterInfrastructure(...args);

/** What is said in place of an unattended recover's report, or "". */
export const saysReport: typeof import("./recover-rules.ts").saysReport = (...args) =>
  recoverRules().saysReport(...args);

/** What rm decides of a worktree before it removes anything and of its branch after (rm-rules.ts), loaded on the first call. */
export const rmRules = (): typeof import("./rm-rules.ts") => require("./rm-rules.ts");

/** What rm decides of a topic's row: done, parked, work left, --replan's tail (rm-registry.ts), loaded on the first call. */
export const rmRegistry = (): typeof import("./rm-registry.ts") => require("./rm-registry.ts");

/** What new decides of a worktree before it makes one, a rule each (new-rules.ts), loaded on the first call. */
export const newRules = (): typeof import("./new-rules.ts") => require("./new-rules.ts");

/** The order of a start's refusals: newFirst, newSlice, newLast (new-start.ts), loaded on the first call. */
export const newStart = (): typeof import("./new-start.ts") => require("./new-start.ts");

/** What stack, gc and reclaim decide: a stack word's worktree and guards, a free slot, what gc clears and reclaim frees (stack-rules.ts), loaded on the first call. */
export const stackRules = (): typeof import("./stack-rules.ts") => require("./stack-rules.ts");

/** A start's wait for a slice slot (slot-wait.ts' waitAtStart, its limits and its queue), loaded on the first call. */
export const slotWait = (): typeof import("./slot-wait.ts") => require("./slot-wait.ts");

const slots = (): typeof import("./slots.ts") => require("./slots.ts");

/** Every stack slot leased in a checkout: its folder and the worktree it names (slots.ts). */
export const slotLeases: typeof import("./slots.ts").slotLeases = (...args) => slots().slotLeases(...args);

/** The names a checkout's slots hold. */
export const slotNames: typeof import("./slots.ts").slotNames = (...args) => slots().slotNames(...args);

/** The folder of the slot a worktree holds, or null. */
export const slotOf: typeof import("./slots.ts").slotOf = (...args) => slots().slotOf(...args);

/** Whether a slot's folder is there at all, whatever holds it. */
export const slotTaken: typeof import("./slots.ts").slotTaken = (...args) => slots().slotTaken(...args);

/** A slot leased for a worktree; false when it is held. */
export const leaseSlot: typeof import("./slots.ts").leaseSlot = (...args) => slots().leaseSlot(...args);

/** Every lease a worktree holds, dropped. */
export const releaseSlot: typeof import("./slots.ts").releaseSlot = (...args) => slots().releaseSlot(...args);

const downMarks = (): typeof import("./down-marks.ts") => require("./down-marks.ts");

/** A checkout's down record and its path (down-marks.ts). */
export const readDownRecord: typeof import("./down-marks.ts").readDownRecord = (...args) =>
  downMarks().readDownRecord(...args);

/** The down record written at the path down.sh gives. */
export const writeDownRecord: typeof import("./down-marks.ts").writeDownRecord = (...args) =>
  downMarks().writeDownRecord(...args);

/** A checkout's stay-down mark, or null. */
export const readStayDown: typeof import("./down-marks.ts").readStayDown = (...args) =>
  downMarks().readStayDown(...args);

/** Whether a checkout has a stay-down mark, readable or not. */
export const stayDownMark: typeof import("./down-marks.ts").stayDownMark = (...args) =>
  downMarks().stayDownMark(...args);

/** The stay-down mark written at the path down.sh gives. */
export const writeStayDown: typeof import("./down-marks.ts").writeStayDown = (...args) =>
  downMarks().writeStayDown(...args);

/** Whether a recover runs in a checkout, and its pid. */
export const readRecoverLock: typeof import("./down-marks.ts").readRecoverLock = (...args) =>
  downMarks().readRecoverLock(...args);

const landerStore = (): typeof import("./lander-store.ts") => require("./lander-store.ts");

/** Whether the lander has a wave to step here: a marker, or a topic's session marked `running` (lander-store.ts). */
export const landerWork: typeof import("./lander-store.ts").landerWork = (...args) =>
  landerStore().landerWork(...args);

/** The ids of the jobs the lander's waves here name, which a tick keeps. */
export const namedJobs: typeof import("./lander-store.ts").namedJobs = (...args) =>
  landerStore().namedJobs(...args);

/** Whether a topic holds the lander's marker here. */
export const hasMarker: typeof import("./lander-store.ts").hasMarker = (...args) =>
  landerStore().hasMarker(...args);

/** The model a setting names for a lander topic's orchestrator, or undefined (lander-model.ts). */
export const landerSetting: typeof import("./lander-model.ts").landerSetting = (...args) =>
  (require("./lander-model.ts") as typeof import("./lander-model.ts")).landerSetting(...args);
/** The model a topic's orchestrator runs on, by its row, its record and the two keys (lander-model.ts). */
export const orchestratorModel: typeof import("./lander-model.ts").orchestratorModel = (...args) =>
  (require("./lander-model.ts") as typeof import("./lander-model.ts")).orchestratorModel(...args);

// These load with import(), so each answers with a promise: what they reach awaits at its top, or ends
// the process on a broken config, and require() refuses the first.

/** One pass of the watch over a topic's slices (watch-reading.ts). */
export const reading = async (...args: Parameters<typeof import("./watch-reading.ts").reading>) =>
  (await import("./watch-reading.ts")).reading(...args);

/** The first pass with something to act on, or null at its timeout. */
export const nextReading = async (...args: Parameters<typeof import("./watch-reading.ts").nextReading>) =>
  (await import("./watch-reading.ts")).nextReading(...args);

/** A pass in words. */
export const formatReading = async (...args: Parameters<typeof import("./watch-reading.ts").formatReading>) =>
  (await import("./watch-reading.ts")).formatReading(...args);

/** A slice's hand-off read out, and so read (watch-acts.ts). */
export const readHandoffOut = async (...args: Parameters<typeof import("./watch-acts.ts").readHandoffOut>) =>
  (await import("./watch-acts.ts")).readHandoffOut(...args);

/** What an orchestrator did about a slice, marked. */
export const markSlice = async (...args: Parameters<typeof import("./watch-acts.ts").markSlice>) =>
  (await import("./watch-acts.ts")).markSlice(...args);

/** The prompt of a slice's agent (slice-prompt.ts). */
export const slicePrompt = async (...args: Parameters<typeof import("./slice-prompt.ts").slicePrompt>) =>
  (await import("./slice-prompt.ts")).slicePrompt(...args);

/** The prompt of the session that carries a whole topic (topic-prompt.ts). */
export const topicPrompt = async (...args: Parameters<typeof import("./topic-prompt.ts").topicPrompt>) =>
  (await import("./topic-prompt.ts")).topicPrompt(...args);

/** A headless slice's first prompt, from its slice prompt and brief (slice-start.ts). */
export const headlessPrompt = async (...args: Parameters<typeof import("./slice-start.ts").headlessPrompt>) =>
  (await import("./slice-start.ts")).headlessPrompt(...args);

/** A slice's own session started, or why it wasn't. */
export const startSlice = async (...args: Parameters<typeof import("./slice-start.ts").startSlice>) =>
  (await import("./slice-start.ts")).startSlice(...args);

/** A slice's session stopped, then started again. */
export const restartSlice = async (...args: Parameters<typeof import("./slice-start.ts").restartSlice>) =>
  (await import("./slice-start.ts")).restartSlice(...args);

/** The id of the session a slice runs in now, or "". */
export const sliceHolder = async (topic: string, n: string) =>
  (await import("./slice-start.ts")).sliceHolder(topic, n);

/** Whether a slice's record is live and headless. */
export const sliceLive = async (topic: string, n: string) =>
  (await import("./slice-start.ts")).sliceLive(topic, n);

/** A slice readied for its rerun (redo.ts). */
export const redoSlice = async (...args: Parameters<typeof import("./redo.ts").redoSlice>) =>
  (await import("./redo.ts")).redoSlice(...args);

/** What a slice's start reads first, in tagged lines (start-probe.ts). */
export const startProbe = async (...args: Parameters<typeof import("./start-probe.ts").startProbe>) =>
  (await import("./start-probe.ts")).startProbe(...args);

/** The lander's command line, on the facts its front hands it: the exit (lander.ts). */
export const landerMain = async (...args: Parameters<typeof import("./lander.ts").main>) =>
  (await import("./lander.ts")).main(...args);
