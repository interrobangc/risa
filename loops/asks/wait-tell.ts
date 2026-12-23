// Telling a role that its wait ended (RISA-1708): the follow-up of every `risa job watch`.
//
//   wait-tell.ts tell <id>
//       one message, marked `via: "wait"`, to the mailbox of the role's session in the wait's main
//       checkout (its record's `cwd`). Exits 0 when it is told, 1 when it couldn't be: the tick then
//       runs it again, and in the end tells it from its own copy (job-lost.ts). Its key was made with the wait, so a try after one that wrote the message and
//       then died writes no second one.
//   wait-tell.ts told <session>
//       the live waits that will tell SESSION, one line each: id, condition, note (tabs)
//
// `tell` reads neither RISA_SESSION_NAME nor RISA_MESSAGES_DIR: it works from the record, so a wait
// the dispatcher brought back tells whom its declarer asked for. `backlog` is the project's mailbox,
// which the coordinator reads while one is live, else the backlog session; a wait the main backlog
// session declared (its record's owner) wakes that session's own folder instead while it is live
// (messages.ts backlogMailbox, RISA-1761).
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import "../config/config-or-exit.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { JobRefusal, readRecord, readRecords, resultOf, runToExit, waitExitOf } from "../jobs/door.ts";
import type { JobRecord, Jobs } from "../jobs/door.ts";
import { backlogLiveIn } from "../sessions/coordinator-live.ts";
import { headOf, isMain } from "../shared/is-main.mjs";
import {
  backlogMailbox,
  deliverLocal,
  listMessages,
  mailboxDir,
  movedBox,
  sessionMailbox,
} from "../messaging/door.ts";
import { sessionOf, told, toldOf, waitStoreId } from "./wait-rules.ts";

/** The longest result and note a message carries. */
const MAX_RESULT = 300;
const MAX_NOTE = 1000;

/** This project's name: its config's store name, else its main checkout's folder. */
const projectOf = (main: string, env: Record<string, string | undefined>) => {
  try {
    return storeNameOf(loadConfig({ env }).config);
  } catch (e) {
    console.error(
      `wait-tell.ts: couldn't load the config for the project name: ${e instanceof Error ? e.message : String(e)}`,
    );
    return basename(main);
  }
};

/**
 * The mailbox a wait's wake goes to in MAIN: its role's session mailbox, but for a
 * `backlog` wait the main backlog session declared (its record's owner `backlog`) the
 * backlog session's own folder while that session is live (RISA-1761).
 */
const tellBox = (main: string, session: string, owner: unknown) =>
  session === "backlog" && owner === "backlog" && backlogLiveIn(join(main, ".loops", ".sessions"))
    ? backlogMailbox(main)
    : roleBox(main, session);

/** A role's session mailbox in MAIN, `backlog`'s the project mailbox (sessionMailbox names its own folder). */
const roleBox = (main: string, session: string) =>
  session === "backlog" ? mailboxDir(main) : sessionMailbox(main, session, {});

/**
 * Whether a `backlog` wake from a backlog-owned wait is already in either of the pair's
 * folders (the backlog session's own and the project mailbox), done ones too (RISA-2210):
 * a try that wrote into one, then died, finds it whichever folder the
 * backlog session's liveness picks now. Every other tell has one folder: false. So does a
 * moved checkout (movedBox): the row's id is the wait's own, so a second try writes nothing.
 */
const toldElsewhere = (main: string, session: string, owner: unknown, storeId: string, now: number) =>
  session === "backlog" &&
  owner === "backlog" &&
  !movedBox(mailboxDir(main)) &&
  [backlogMailbox(main), roleBox(main, session)].some((box) =>
    listMessages(box, { now, done: true }).some((m: any) => m.storeId === storeId),
  );

/** A text cut to MAX characters, never inside one. */
const cut = (s: string, max: number) => (s.length > max ? `${headOf(s, max - 1)}…` : s);

/** A wait's result line, from its log. */
function resultIn({ id, log }: JobRecord): string {
  try {
    return resultOf(readFileSync(log, "utf8")) ?? "(no result line)";
  } catch (e) {
    console.error(
      `wait-tell.ts: couldn't read the log of ${id}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "(no result line)";
  }
}

/** The message for an ended wait, or null for one that tells nothing (stopped, or still live). */
function tellText(record: JobRecord): string | null {
  const { note } = toldOf(record);
  const after = note ? ` ${cut(note, MAX_NOTE)}` : "";
  const wait = `wait ${record.id} (${record.label || "wait"})`;
  if (record.state === "done") return `${wait} ended: ${cut(resultIn(record), MAX_RESULT)}.${after}`;
  if (record.state === "failed")
    return `${wait} failed (exit ${waitExitOf(record, "failed")}): risa job show ${record.id}.${after}`;
  return null;
}

/** Tells wait ID's role; returns the message written, or null when there was nothing to write. */
export function tell(
  id: string,
  {
    jobs,
    now = Date.now(),
    project,
    machine,
    env = process.env,
  }: {
    jobs: Jobs;
    now?: number;
    project?: string;
    machine?: string;
    env?: Record<string, string | undefined>;
  },
) {
  const record = readRecord(jobs, id);
  if (!record) throw new JobRefusal(`no job ${id}`);
  const { tell: role, tellKey } = toldOf(record);
  if (!record.watch || !role || !tellKey) throw new JobRefusal(`job ${id} is no wait that tells a role`);
  const text = record.watch.stopAsked ? null : tellText(record);
  if (!text) return null;
  const main = record.cwd;
  const session = sessionOf(role);
  const storeId = waitStoreId(id, tellKey);
  if (toldElsewhere(main, session, record.owner, storeId, now)) return null;
  const from = {
    project: project ?? projectOf(main, env),
    machine: machine ?? machineName(env),
    session: "wait",
  };
  const message = deliverLocal(
    tellBox(main, session, record.owner),
    { from, to: session, text, storeId, via: "wait", now },
    { env },
  );
  return message && { to: session, ...message };
}

function main([sub, value]: string[]): number {
  if (!value || (sub !== "tell" && sub !== "told"))
    throw new JobRefusal("usage: wait-tell.ts tell <id> | told <session>");
  const jobs = { env: process.env, cwd: process.cwd() };
  if (sub === "tell") {
    const m = tell(value, { jobs });
    console.log(m ? `told ${m.to}: ${m.id}` : `wait ${value}: nothing to tell`);
    return 0;
  }
  for (const r of told(readRecords(jobs), value))
    console.log([r.id, r.watch?.condition, toldOf(r).note ?? ""].join("\t"));
  return 0;
}

if (isMain(import.meta.url)) runToExit(() => main(process.argv.slice(2)));
