// What a caller must tell a project's own session (PAGE.md): a filing the queue refused, a frozen
// file an older release wrote. The backlog says what and never who hears of it: a run gathers its
// notices, and its caller asks what of each is still to tell (`telling`), sends that and then says so
// (`told`). One never said to be told comes back with a later run, under the same id, so a caller
// that dies before the send loses nothing and one that dies after it is told once.
import { FROZEN_FILES, markTold as markFrozen, toldMark } from "./storage/frozen.ts";
import { markTold as markRefused, queueDir, queueOf, refusedText, tellingOf } from "./storage/queue.ts";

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

/** One message to send: its ID, the same whenever it is tried again, what it tells of and its text. */
export interface Telling {
  main: string;
  id: string;
  ids: string[];
  text: string;
}

const numberOf = (id: string) => Number(id.slice(1));

/** What of NOTICE no one has told since it was found, as the messages to send now; none once all is told. */
export function telling({ main, ids, text }: Notice): Telling[] {
  const frozen = ids.filter(isFrozen);
  const seen = frozen.length ? toldMark(main) : new Set<string>();
  const entries = ids.filter((id) => !isFrozen(id)).map(numberOf);
  const dir = queueDir(main);
  return [
    ...frozen
      .filter((id) => !seen.has(id))
      .map((id) => ({ main, id: `frozen-${id.replace(":", "-")}`, ids: [id], text })),
    ...(entries.length ? tellingOf(dir, entries) : []).map((t) => ({
      main,
      id: `refused-${queueOf(dir).id}-${t.message}`,
      ids: t.entries.map((e) => `f${e.n}`),
      text: refusedText(t.entries),
    })),
  ];
}

/** Those IDS were told: they come back in no other notice. */
export function told({ main, ids }: Pick<Telling, "main" | "ids">): void {
  for (const id of ids.filter(isFrozen)) markFrozen(main, id);
  const entries = ids.filter((id) => !isFrozen(id)).map(numberOf);
  if (entries.length) markRefused(queueDir(main), entries);
}

/** NOTICES after a later run's FOUND: one that run found again, alone or with more, is not kept twice. */
export const withFound = (notices: Notice[], found: Notice[]): Notice[] => [
  ...notices.filter((n) => !n.ids.every((id) => found.some((f) => f.ids.includes(id)))),
  ...found,
];
