// What a slice is called (RISA-5043): its hand-off's line, its session's record and its worktree. Its branch's name is the config's (branchKinds).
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
