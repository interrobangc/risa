// What a caller must tell a project's own session (PAGE.md): a filing the queue refused, a frozen
// file an older release wrote. The backlog says what and never who hears of it: a run gathers its
// notices, its caller sends each and then says so (`told`). One never said to be told comes back
// with a later run, so a caller that dies before that word loses nothing.
import { FROZEN_FILES, markTold as markFrozen } from "./storage/frozen.ts";
import { markTold as markRefused, queueDir } from "./storage/queue.ts";

export interface Notice {
  /** The main checkout and the store name of the project it is about. */
  main: string;
  project: string;
  /** What it tells of: a refused entry's `f<n>`, or a frozen file with its hash. */
  ids: string[];
  text: string;
  /** How a line begins that says it couldn't be told. */
  untold: string;
}

/** The frozen file's change that ID names (`backlog:<hash>`), not a queue's entry. */
const isFrozen = (id: string) => FROZEN_FILES.some((f) => id.startsWith(`${f}:`));

/** NOTICE was told: what it tells of comes back in no other. */
export function told({ main, ids }: Notice): void {
  for (const id of ids.filter(isFrozen)) markFrozen(main, id);
  const entries = ids.filter((id) => !isFrozen(id)).map((id) => Number(id.slice(1)));
  if (entries.length) markRefused(queueDir(main), entries);
}

/** NOTICES after a later run's FOUND: one that run found again, alone or with more, is not kept twice. */
export const withFound = (notices: Notice[], found: Notice[]): Notice[] => [
  ...notices.filter((n) => !n.ids.every((id) => found.some((f) => f.ids.includes(id)))),
  ...found,
];
