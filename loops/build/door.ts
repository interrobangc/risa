// Build's door (RISA-5043): the only module of build another context imports (seal.json, which also
// lists what it may export and the few taken by path); what build is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with a config that is
// missing or broken. The lander and the slot count load it on every pass, so what is heavy loads on a
// call: the watch's reading, the prompts (whose module ends the process on a broken config), a slice's
// start and the stack's way down.
import { createRequire } from "node:module";
export { handoffPath, handoffSlice, isFinal, readHandoff, sliceOfName } from "./handoff.ts";
export { readBranchMerged, sayUnread, worktreeHeads } from "./slice-merged.ts";
export { handoffMarker, recordName, recordOf } from "./slice-name.ts";

const require = createRequire(import.meta.url);

/** Take down a slice's stack at its hand-off (handoff-stack.ts), loaded on the first call. */
export const stackDownAtHandoff: typeof import("./handoff-stack.ts").stackDownAtHandoff = (...args) =>
  (require("./handoff-stack.ts") as typeof import("./handoff-stack.ts")).stackDownAtHandoff(...args);

// These load with import(), so each answers with a promise: what they reach awaits at its top, or ends
// the process on a broken config, and require() refuses the first.

/** One pass of the watch over a topic's slices (sessions/watch.ts). */
export const reading = async (...args: Parameters<typeof import("../sessions/watch.ts").reading>) =>
  (await import("../sessions/watch.ts")).reading(...args);

/** The prompt of a slice's agent (slice-prompt.ts). */
export const slicePrompt = async (...args: Parameters<typeof import("./slice-prompt.ts").slicePrompt>) =>
  (await import("./slice-prompt.ts")).slicePrompt(...args);

/** The prompt of the session that carries a whole topic (topic-prompt.ts). */
export const topicPrompt = async (...args: Parameters<typeof import("./topic-prompt.ts").topicPrompt>) =>
  (await import("./topic-prompt.ts")).topicPrompt(...args);

/** A headless slice's first prompt, from its slice prompt and brief (sessions/slice-session.ts). */
export const headlessPrompt = async (
  ...args: Parameters<typeof import("../sessions/slice-session.ts").headlessPrompt>
) => (await import("../sessions/slice-session.ts")).headlessPrompt(...args);
