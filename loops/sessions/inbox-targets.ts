// The sessions the inbox sweep posts to (messaging's SweepTarget): every record that names an
// `inboxSocket`, whether it is live, the mailboxes it reads, and the post into its socket.
//
// Who reads what is the hook's rule (context.ts): the backlog session its own folder (each message
// marked done once shown) and, with no coordinator live (coordinatorLiveBy), the project mailbox
// (ownMailbox); the coordinator the project mailbox, less the reports the tender holds; any other
// session its own folder (sessionMailbox). A record named backlog or coordinator of another kind
// reads neither (RISA-2388).
//
// A session's socket is `<folder>/<pid>.sock` (CLAUDE_CODE_MESSAGING_SOCKET), recorded only by
// its own hook. A Claude daemon restart brings a headless session back under a new pid (sessions.ts
// liveState), and an idle one takes no turn to record its new socket. So when the
// recorded socket file is gone, or its post fails, and the pid liveState read runs the session
// now differs from the file name's, `<same folder>/<that pid>.sock` is posted to when it exists,
// and the record takes it as its `inboxSocket` (writeRecord's ifPid, and only while it still names
// the socket read, so a hook re-recording meanwhile wins). No such socket: the post fails as ever.
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { backlogMailbox, ownMailbox, sessionMailbox } from "../messaging/door.ts";
import type { PostResult, Reading, SweepTarget } from "../messaging/door.ts";
import { coordinatorLiveBy } from "./coordinator-live.ts";
import { inboxText, postToInbox } from "./inbox-post.ts";
import type { MailBox } from "./inbox-post.ts";
import type { liveState } from "./liveness.ts";
import { readRecord, sessionsDirOf, writeRecord } from "./record.ts";
import { sessionFacts } from "./session-facts.ts";

type Env = Record<string, string | undefined>;
type Out = (line: string) => void;
/** The write of TEXT into SOCKET. */
export type Post = (socket: string, text: string) => Promise<PostResult>;
/** liveState's read of a program's service, stood in for by tests. */
export type Daemon = NonNullable<Parameters<typeof liveState>[1]>["daemon"];
/** Where a session is posted: its recorded socket, and the pid liveState read running it, if any. */
type Target = { socket: string; pid?: number };
/** A mailbox a session reads, and which one it is, for the note's words. */
type Box = Omit<Reading, "post"> & { box: MailBox };

/**
 * MAIN's sessions that take posts, each as the sweep takes it. ENV: the mailboxes' (RISA_MESSAGES_DIR
 * names the project's); OUT: a line for a record that can't take a moved socket; POST: the socket write;
 * DAEMON stands in for liveState's daemon read (tests); STATE judges in its place, for one who sweeps on and on.
 */
export function inboxTargets({
  main,
  env,
  now,
  out,
  post = postToInbox,
  daemon,
  state,
}: {
  main: string;
  env: Env;
  now: number;
  out: Out;
  post?: Post;
  daemon?: Daemon;
  state?: typeof liveState;
}): SweepTarget[] {
  const sessions = sessionsDirOf(main);
  const facts = sessionFacts(sessions, { now, daemon, state, unended: true });
  return facts.seats
    .map(({ name }) => ({ name, record: facts.recordOf(name) as any }))
    .filter(({ record }) => record?.inboxSocket && !record.ended && record.started)
    .map(({ name, record }) => {
      const target: Target = { socket: record.inboxSocket };
      const penv = env as NodeJS.ProcessEnv;
      return {
        name,
        started: record.started,
        // A failed read (unknown) is taken as live, never as dead (liveness.ts recordLive).
        live: () => {
          const live = facts.liveOf(name);
          target.pid = live.state === "live" ? live.pid : undefined;
          return live.state !== "dead";
        },
        readings: () =>
          readingOf(main, name, record, env, now, state).map(({ box, ...reading }) => ({
            ...reading,
            post: async (messages: any[]) =>
              postTo(target, inboxText(messages, penv, now, { box, main }), {
                post,
                sessions,
                name,
                record,
                out,
              }),
          })),
      };
    });
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The socket of PID beside SOCKET (`<same folder>/<pid>.sock`) when SOCKET is named for another
 * pid and that file exists; else null. A daemon restart moved the session (header).
 */
export function movedSocket(socket: string, pid: number | undefined): string | null {
  const named = /^(\d+)\.sock$/.exec(basename(socket));
  if (!named || !pid || Number(named[1]) === pid) return null;
  const next = join(dirname(socket), `${pid}.sock`);
  return existsSync(next) ? next : null;
}

/**
 * Post TEXT to TARGET's socket, or to the moved session's (movedSocket) when the recorded file is
 * gone or its post fails; a post that went there records it as NAME's `inboxSocket` in SESSIONS,
 * only while the record names RECORD's pid and the socket read (a hook's own write wins), and
 * TARGET takes it for the session's other mailboxes.
 */
async function postTo(
  target: Target,
  text: string,
  {
    post,
    sessions,
    name,
    record,
    out,
  }: { post: Post; sessions: string; name: string; record: any; out: Out },
): Promise<PostResult> {
  const moved = movedSocket(target.socket, target.pid);
  if (!moved) return post(target.socket, text);
  if (existsSync(target.socket)) {
    const r = await post(target.socket, text);
    if (r.ok) return r;
  }
  const r = await post(moved, text);
  if (!r.ok) return r;
  const read = target.socket;
  target.socket = moved;
  try {
    const current = readRecord(sessions, name);
    if (current && !current.ended && current.inboxSocket === read)
      writeRecord(sessions, name, { inboxSocket: moved }, { ifPid: record.pid });
  } catch (e) {
    out(`inbox: ${name} was posted at ${moved}, but its record can't name it: ${why(e)}`);
  }
  return r;
}

/** The mailboxes session NAME (its RECORD) reads now, by the hook's rule. */
function readingOf(
  main: string,
  name: string,
  record: any,
  env: Env,
  now: number,
  state?: typeof liveState,
): Box[] {
  const penv = env as NodeJS.ProcessEnv;
  if (name === "backlog" || name === "coordinator") {
    if (record.kind !== name) return [];
    const project = { dir: ownMailbox(main, penv), box: "project" as const };
    if (name === "coordinator") return [{ ...project, held: true }];
    const own = { dir: backlogMailbox(main), box: "backlog" as const, done: true };
    return coordinatorLiveBy(state)(sessionsDirOf(main), now) ? [own] : [own, project];
  }
  return [{ dir: sessionMailbox(main, name, penv), box: "session" }];
}
