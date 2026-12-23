// What a slice is called (RISA-5043): its hand-off's line, its session's record, its worktree and the tag
// its first attempt is kept under. Its branch's name is the config's (branchKinds).
import { join } from "node:path";
import { nameOf } from "../roles/door.ts";

/** The first line of a headless slice's final hand-off. */
export const handoffMarker = (n: number | string) => `Hand-off: slice ${n}`;

/** The slice's session record name. Pure. */
export const recordName = (topic: string, n: number | string) => nameOf("slice", topic, n);

/** The session record name of the slice whose worktree folder is WORKTREE (`<topic>-<n>`). Pure. */
export const recordOf = (worktree: string) => nameOf("slice", worktree);

/** Slice N's worktree, in the main checkout MAIN. Pure. */
export const sliceWorktree = (main: string, topic: string, n: number | string) =>
  join(main, ".loops", `${topic}-${n}`);

/** The tag slice N's attempt is kept under when it reruns. Pure. */
export const attemptTag = (topic: string, n: number | string) => `sonnet-attempt/${topic}/${n}`;
