// The facts the tender plans over (cut from tend.ts), gathered from the main checkout's .loops, the hub and the
// session records; tend.ts's head says which.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  fromHere,
  leftToTender,
  listAsks,
  reportMinOf,
  staleUndone,
  undoneMinOf,
} from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { STUCK_SESSION, dispatcherHere, pathsOf, staleLimitS } from "../dispatch/door.ts";
import { listMessagesHere, mayHold, ownMailbox } from "../messaging/door.ts";
import { isLateCard } from "../planning/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import { factsPaths, liveState, passProbe, readRecords, rolesElsewhere, whoIsLive } from "./door.ts";
import { inboxPending } from "./tend-inbox.ts";
import { TENDER, tenderMail } from "./tend-mail.ts";
import type { TendFacts } from "./tend-plan.ts";
import { waitingSessions } from "./tend-waiting.ts";
import type { LiveRecord } from "./tend-waiting.ts";

/** The files, from the asks folder: the main checkout's .loops is its parent. */
export function tendPaths(asksDir: string, env = process.env) {
  const loops = dirname(asksDir);
  return {
    main: dirname(loops),
    asks: asksDir,
    sessions: factsPaths(asksDir, env).sessionsDir,
    state: join(loops, ".tender.json"),
  };
}

const unread = (file: string, e: Error) => console.error(`tend: can't read ${file}: ${e.message}`);
/** FILE's object, {} with none; one that can't be read is said. */
export const readJson = (file: string) => {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch (e) {
    // A file not written yet is normal.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread(file, e as Error);
    return {};
  }
};

/**
 * Says a mailbox that can't be read once per kind of error (its code, else its name) until one
 * is read again: a `--watch` reads it every poll, and one outage's HubDown has two texts
 * (RISA-3515). WHAT names the box and what is left out; each box has a teller of its own, so
 * one box's good read never resets another's outage (RISA-4524).
 */
export function mailTeller(
  say: (line: string) => void = (line) => console.error(line),
  what = { box: "the mailbox", left: "its reports are" },
) {
  let told: string | null = null;
  return {
    read: () => void (told = null),
    failed: (e: any) => {
      const kind = String(e?.code ?? e?.name);
      if (kind !== told) say(`tend: ${what.box} can't be read, so ${what.left} left out: ${e?.message}`);
      told = kind;
    },
  };
}
const mailbox = mailTeller();
export const tenderBox = mailTeller(undefined, { box: "the tender's own box", left: "its mail is" });

/**
 * The facts and the tender's liveness, gathered from the files; `fetch` fetches the inbox
 * store before counting its lines. Exported for its test.
 */
export async function gather(p: ReturnType<typeof tendPaths>, env = process.env, { fetch = false } = {}) {
  const now = Date.now();
  // A lock that can't be read is no dispatcher, and is not said.
  const { lock } = pathsOf(p.main, env);
  const here = dispatcherHere(p.main, { now, env, unread: (f, e) => f !== lock && unread(f, e) });
  let sessions: { name: string; kind?: string; live: boolean }[] = [];
  let liveRecords: LiveRecord[] = [];
  let tenderStarted: string | null = null;
  try {
    const read = readRecords(p.sessions);
    tenderStarted = read.find((r: any) => r.name === TENDER)?.record?.started ?? null;
    const probe = passProbe(read, now);
    const records = read.map((r: any) => {
      const st = liveState(r.record, { now, probe });
      return { ...r, live: st.state !== "dead", pid: st.state === "live" ? st.pid : undefined };
    });
    sessions = records.map(({ name, record, live }: any) => ({ name, kind: record.kind, live }));
    // The waiting pass reuses this probe (RISA-2528): one ps and one daemon read a
    // poll; a moved headless session's live pid finds its heartbeat (RISA-3357).
    liveRecords = records
      .filter((r: any) => r.live)
      .map(({ name, record, pid }: any) => ({ name, record, ...(pid ? { pid } : {}) }));
  } catch (e) {
    console.error(`tend: can't list the sessions, so none count as live: ${(e as Error).message}`);
  }
  let asks: Ask[] = [];
  let asksError: unknown;
  try {
    // This machine's dispatcher's only (RISA-1798): another's stall question is its own tender's.
    asks = listAsks(p.asks, { owed: isLateCard }).filter(
      (a) => a.session === STUCK_SESSION && fromHere(a, thisMachine(env)),
    );
  } catch (e) {
    // No asks folder is normal: no open questions.
    // Another error is the caller's to say: once a run, or once an outage (tend-backoff.ts).
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") asksError = e;
  }
  let project;
  try {
    project = storeNameOf(loadConfig({ env }).config);
  } catch {
    // fallback: no loadable config: the line names a placeholder
  }
  // Here alone: the two share this machine's mailbox, whose reports are held for the tender.
  const coordinator = whoIsLive(sessions).coordinator;
  let reports: { id: string; text: string }[] = [];
  let undone: { id: string; sentAt: string }[] = [];
  try {
    const reportMin = reportMinOf(env);
    const own = ownMailbox(p.main, env);
    const mail = mayHold(own, now) ? await listMessagesHere(own, { now }) : [];
    const tenders = (m: any) => leftToTender(m, { tender: true, coordinator }, now, reportMin);
    reports = mail.filter(tenders).map((m) => ({ id: m.id, text: m.text }));
    if (coordinator)
      undone = staleUndone(
        mail.filter((m) => !tenders(m)),
        now,
        undoneMinOf(env),
      ).map((m) => ({ id: m.id, sentAt: m.sentAt }));
    mailbox.read();
  } catch (e) {
    // An unreadable mailbox, or one on a hub that can't serve: no reports, said once per kind.
    mailbox.failed(e);
  }
  // The tender's own box (RISA-4138): mail sent `--to tender`.
  let own: Awaited<ReturnType<typeof tenderMail>> | null = null;
  try {
    own = await tenderMail(p.main, tenderStarted, env, now);
    tenderBox.read();
  } catch (e) {
    tenderBox.failed(e);
  }
  const facts: TendFacts = {
    stuck: here.stuck,
    asks,
    lock: { pid: here.pid, alive: here.alive },
    stopped: here.stopped,
    tickAge: here.tickAge,
    staleS: staleLimitS(env),
    coordinator: coordinator || rolesElsewhere(p.main, { env }).has("coordinator"),
    project,
    reports,
    undone,
    inboxNew: await inboxPending(p.main, { fetch }),
    waiting: waitingSessions(p.sessions, { now, live: liveRecords }),
    mail: (own?.mail ?? []).map(({ fresh: _, ...m }) => m),
  };
  return {
    facts,
    live: whoIsLive(sessions).tender,
    coordinator: facts.coordinator === true,
    asksError,
    own,
    start: here.start,
  };
}
