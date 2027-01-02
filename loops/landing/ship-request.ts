// The ship task a "Tag v<x>" answer opens: its name, its brief, the words asking the coordinator to open
// it, and whether a session is that task.
//
//   shipBrief(version, ids, answered)   the brief of the ship task a yes opens, its directive
//                         under `## From the user` (the yes quoted, dated): `risa ship <x> --by user`
//                         from the main checkout, the version re-derived if a breaking commit
//                         landed since, `risa doc ship` on a refusal, anything else off the path
//                         to the coordinator, and the drafted _Unreleased_ lines quoted in its
//                         report (the yes tags them unread)
//   shipTaskYes(session, version, asks, asker)   whether SESSION is the ship task a yes opens for VERSION
//                         and ASKS hold the user's own "Tag v<VERSION>" to a proposal of ASKER's: what
//                         `risa ship --by user` passes it on (ship-starter.ts, RISA-4560)
import { dirname, join } from "node:path";
import { type Ask, decidedForYou } from "../attention/door.ts";
import { describe } from "../roles/door.ts";
import { sessionNameOf } from "../sessions/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { TAG_TOPIC } from "./tag-rules.ts";

/** The ship request's name for VERSION: `ship-v0-1-1` (request names are lowercase words and dashes). */
export const shipRequestName = (version: string) =>
  `ship-v${version
    .trim()
    .replace(/^v/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")}`;

/**
 * Whether SESSION is named as VERSION's ship task: a task's name, or the one it had before tasks had
 * names of their own (`backlog-ship-…`), for a ship open while the release goes in.
 */
export const isShipTask = (session: string | null | undefined, version: string) => {
  const name = shipRequestName(version);
  return session === sessionNameOf(name, "task") || session === sessionNameOf(name);
};

/**
 * Whether SESSION is the ship task for VERSION with the user's recorded yes: its name is
 * VERSION's own, and one of ASKS is a tag proposal of ASKER's (the dispatcher's session) the user (no default, no triager) answered
 * "Tag v<VERSION>". The name alone never passes. Pure.
 */
export const shipTaskYes = (
  session: string | null | undefined,
  version: string,
  asks: Ask[],
  asker: string,
) =>
  isShipTask(session, version) &&
  asks.some(
    (a) =>
      a.topic === TAG_TOPIC &&
      a.session === asker &&
      !!a.answeredAt &&
      a.answer === `Tag v${version}` &&
      !decidedForYou(a),
  );

/**
 * The brief of the ship task a "Tag v<VERSION>" answer opens, for the fixes IDS, the yes
 * given at ANSWERED (ISO). Its directive sits under `## From the user`: the task prompt reads
 * only that heading's lines as the user's word, the rest as context.
 */
export function shipBrief(version: string, ids: string[], answered: string | null = null) {
  const day = answered ? String(answered).slice(0, 10) : null;
  const values = new Map(Object.entries({ version, topic: TAG_TOPIC, ids: ids.join(", "), day: day ?? "" }));
  const text = fragmentText("ship-brief", wordsAt(new URL("./words.md", import.meta.url)), {
    values,
    on: new Set(day ? ["answered"] : []),
  });
  return `${text}\n`;
}

/** The ship brief's file for VERSION, kept beside the dispatcher's state FILE until the ship clears. */
export const shipBriefFile = (state: string, version: string) =>
  join(dirname(state), `.${shipRequestName(version)}-brief.md`);

/**
 * The coordinator's message's store id: one per version, proposal and route, so a repeat posts
 * once and a later proposal's yes for the same version posts afresh (the mailbox dedups a store
 * id against its done messages too).
 */
export const shipStoreId = (version: string, proposal: string, refiles: number) =>
  `ship-v${version}-${proposal}-${refiles}`;

/** The ship task's model: a requested task's. */
export const shipModel = () => describe("task", { when: "request" }).model.claude ?? "";

/**
 * The message asking the coordinator to open the ship task: the user's yes quoted, the
 * exact request line. WORDS: the brief itself, for a coordinator on another machine than the file's.
 */
export function shipMessage(
  version: string,
  brief: string,
  answered: string | null,
  words: string | null = null,
) {
  const day = answered ? ` (${String(answered).slice(0, 10)})` : "";
  return (
    `The user answered the tag proposal${day}: "Tag v${version}". Open the ship task, ` +
    `unless one is open: risa session request task ${shipRequestName(version)} --brief ${words === null ? brief : "<file>"} --model ${shipModel()}` +
    (words === null ? "" : `\n\nThe brief, to write to that <file> as it stands:\n\n${words}`)
  );
}
