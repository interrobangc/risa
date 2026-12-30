// The main backlog chat's reach into the projects that share it (agent-roles-2, RISA-1426): which they are, by their
// digests on the hub, and where the ask a word names is kept. Only a backlog session of the main project (the
// one whose config sets `tool.self`) has any: its main one brings the user their questions, an extra one the user
// asked for may read, answer and dismiss one it names. A researcher's and a task's records are of the kind `backlog`
// too, so a record is judged by its role.
import { AskError, awaitsAnswer, getAsk, listAsks } from "../attention/door.ts";
import type { Ask, AsksAt } from "../attention/door.ts";
import { inboxStore, loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { digestsNow } from "../fleet/door.ts";
import { isLateCard } from "../planning/door.ts";
import { awayNow, CAPTAIN_SESSION, factsPaths, readRecord, sessionPidFor } from "../sessions/door.ts";
import { isSessionName } from "../shared/session-name.ts";
import { keepsWord } from "./answer-word.ts";
import { storeFor } from "../store/private-store-write.ts";

type Env = Record<string, string | undefined>;
type HubCall = (op: string, args?: any) => any;
/** What a call reads by: the asks folder of the caller's own project, its ENV and the hub call. */
type Reading = { dir: string; env?: Env; hub?: HubCall };

/**
 * What the calling session is to the shared projects: the main chat, an extra one, or null: neither. It must be the
 * record's own, by its launch or, one in a terminal tab, by its pid: another project's backlog session run in this
 * checkout has the same name.
 */
export function chatOf({ dir, env = process.env }: Reading): "main" | "extra" | null {
  const name = env.RISA_SESSION_NAME;
  if (!name || !isSessionName(name)) return null;
  if (loadConfig({ env }).config.tool?.self !== true) return null;
  const record = readRecord(factsPaths(dir, env).sessionsDir, name);
  if (record?.kind !== "backlog" || record.role) return null;
  const launch = record.launchId || record.sessionId;
  const launched = launch && env.RISA_SESSION_ID === launch;
  if (!launched && sessionPidFor(env as NodeJS.ProcessEnv, record, null) === null) return null;
  return name === CAPTAIN_SESSION ? "main" : "extra";
}

/** Every project's digest as it is now; none without an inbox store. */
function digestsOf({ env = process.env, hub }: Omit<Reading, "dir">) {
  const inbox = inboxStore(loadConfig({ env }).config);
  if (!inbox) return {};
  return digestsNow({ store: storeFor(inbox.repo, { env }), env: env as NodeJS.ProcessEnv, hub });
}

/** Whether PROJECT's release is known to keep the word an answer is given on. */
export const keepsWordIn = (project: string, reading: Omit<Reading, "dir"> = {}): boolean =>
  keepsWord(digestsOf(reading)[project]);

/** The projects that share the main backlog chat, by name, as their digests say it now; none without an inbox store. */
export function sharingNow(reading: Omit<Reading, "dir"> = {}): string[] {
  const digests = digestsOf(reading);
  return Object.keys(digests)
    .filter((project) => digests[project]?.shared === true)
    .sort();
}

/** The projects that share the chat of the project ENV's config is; none for any but the main project. */
export const sharingWith = (env: Env): string[] =>
  loadConfig({ env }).config.tool?.self === true ? sharingNow({ env }) : [];

/** Where the ask WORD names is kept, and its id there: `a5` in the caller's own project, `<project>/a5` in one that shares its chat. */
export function askAt(word: string, reading: Reading): { at: AsksAt; id: string } {
  const [, project, id] = /^([^/\s]+)\/([^/\s]+)$/.exec(word) ?? [];
  if (!project || !id) return { at: reading.dir, id: word };
  const { env = process.env } = reading;
  if (project === storeNameOf(loadConfig({ env }).config)) return { at: reading.dir, id };
  if (!chatOf(reading))
    throw new AskError(
      `${word}: another project's asks are named only by a backlog session of the main project; run this in ${project}'s checkout`,
    );
  if (!sharingNow(reading).includes(project))
    throw new AskError(
      `${word}: ${project} doesn't share this backlog chat: its own sessions answer its asks`,
    );
  return { at: { project }, id };
}

/** askAt for an answer that SETTLES: another project's is refused, as settling needs that project's records. */
export function answerAt(word: string, settles: boolean, reading: Reading): { at: AsksAt; id: string } {
  const found = askAt(word, reading);
  if (settles && typeof found.at !== "string") {
    const { project } = found.at;
    throw new AskError(
      `${word}: ${project}'s coordinator settles its questions, never this chat: bring it to the user, or ask \`${toolCmd.prd} message ${project} --to coordinator "<text>"\``,
    );
  }
  return found;
}

/**
 * askAt for a dismissal: while away mode is on, another project's question that waits on the user is theirs to end, as
 * no session's answer to one stands for theirs.
 */
export function dismissAt(word: string, reading: Reading): { at: AsksAt; id: string } {
  const found = askAt(word, reading);
  if (typeof found.at === "string") return found;
  const ask = getAsk(found.at, found.id);
  const { env = process.env } = reading;
  if (ask && awaitsAnswer(ask) && awayNow({ env }).row?.on)
    throw new AskError(`${word}: away mode is on, and this question waits for the user: it isn't dismissed`);
  return found;
}

/** askAt for a relay mark: another project's is the main chat's alone, as a marked one is neither listed nor pushed again. */
export function markAt(word: string, reading: Reading): { at: AsksAt; id: string } {
  const found = askAt(word, reading);
  if (typeof found.at !== "string" && chatOf(reading) !== "main")
    throw new AskError(`${word}: only the main backlog session relays another project's questions`);
  return found;
}

/** The listed asks of a project that shares the chat, each with its `project`; UNREAD: why they couldn't be read. */
export type SharedAsks = { project: string; asks: Ask[] } | { project: string; unread: string };

/** What stands for the project's name where the projects themselves couldn't be listed. */
const ALL_SHARED = "the projects that share this chat";
const wordsOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Every shared project's listed asks, for the main chat alone. One that can't be read doesn't stop the rest. */
export function sharedAsks(reading: Reading): SharedAsks[] {
  if (chatOf(reading) !== "main") return [];
  let projects: string[];
  try {
    projects = sharingNow(reading);
  } catch (e) {
    return [{ project: ALL_SHARED, unread: wordsOf(e) }];
  }
  return projects.map((project) => {
    try {
      const asks = listAsks({ project }, { owed: isLateCard }, { hub: reading.hub });
      return { project, asks: asks.map((a) => ({ ...a, project })) };
    } catch (e) {
      return { project, unread: wordsOf(e) };
    }
  });
}

/** This project's own listed asks by READ, beside THEIRS: a failed read is thrown only when nothing else was read. */
export function ownBeside(
  read: () => Ask[],
  theirs: SharedAsks[],
  env: Env = process.env,
): { asks: Ask[]; unread: { project: string; unread: string }[] } {
  try {
    return { asks: read(), unread: [] };
  } catch (e) {
    if (!theirs.some((s) => "asks" in s)) throw e;
    return { asks: [], unread: [{ project: storeNameOf(loadConfig({ env }).config), unread: wordsOf(e) }] };
  }
}

/** The line on a project whose asks couldn't be read. */
export const unreadLine = ({ project, unread }: { project: string; unread: string }): string =>
  `${project}: questions couldn't be read (${unread}); they are not in this list`;
