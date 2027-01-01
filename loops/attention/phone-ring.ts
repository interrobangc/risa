// A phone notice's way out: filed on the hub, whose console sends it; with a hub that can't take it, sent at once by
// this machine's own sender (phone-send.ts). An alarm that rang so is kept (phone-kept.ts), so its outage rings once
// from here, and is filed as sent once the hub is back (`fileRang`). A hub that fails in any way counts as down: a
// second ring beats a missed one.
import { randomUUID } from "node:crypto";
import type { MachinePhone } from "../config/machine.ts";
import { defaultHub, thisMachine } from "../store/live-backend.ts";
import { headOf } from "../shared/is-main.mjs";
import { LAPSE_HOURS } from "./hub-phone.ts";
import type { PhoneKind, PhoneNotice } from "./hub-phone.ts";
import { keepPhone, phoneKept } from "./phone-kept.ts";
import { sendNotice } from "./phone-send.ts";
import type { Sent } from "./phone-send.ts";

/** What a push shows of a title and of a text. */
const MAX_TITLE = 200;
const MAX_WORDS = 800;

export type NewNotice = {
  kind: PhoneKind;
  project: string;
  title: string;
  text: string;
  session?: string | null;
  /** An alarm's outage. */
  tag?: string | null;
  /** The user's words it was asked for by. */
  said?: string | null;
};
export type RingBy = {
  phone: MachinePhone | null;
  env?: NodeJS.ProcessEnv;
  hub?: (op: string, args?: any) => any;
  send?: (notice: PhoneNotice, phone: MachinePhone | null) => Sent;
  now?: number;
};
/** `open`: that alarm is open already, and nothing rang. `failed`: nothing rang, nor will by itself. */
export type Rung = { how: "filed" | "sent"; id: string } | { how: "open"; open: PhoneNotice } | Failed;
export type Ended = { how: "ended"; told: boolean } | { how: "none" } | Failed;
type Failed = { how: "failed"; why: string };

const cut = (text: string, max: number) => (text.length <= max ? text : `${headOf(text, max - 1)}…`);
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const hubBy = ({ env = process.env, hub }: RingBy) => hub ?? defaultHub(env);

/** N as the hub would give it, made now on this machine. */
function noticeNow(n: NewNotice, { env = process.env, now = Date.now() }: RingBy): PhoneNotice {
  return {
    id: randomUUID(),
    kind: n.kind,
    project: n.project,
    session: n.session ?? null,
    title: cut(n.title, MAX_TITLE),
    text: cut(n.text, MAX_WORDS),
    tag: n.tag ?? null,
    machine: thisMachine(env),
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + LAPSE_HOURS[n.kind] * 3_600_000).toISOString(),
    sent_at: null,
  };
}

const live = (n: PhoneNotice, now: number) => Date.parse(n.expires_at) > now;

/** Files the alarms that rang from here with the hub down, as sent. Throws when the hub can't take one, which stays kept. */
export function fileRang(by: RingBy) {
  const { env = process.env } = by;
  for (const { id, created_at, sent_at, expires_at: _, ...n } of phoneKept(env).rang ?? []) {
    hubBy(by)("phone.file", { ...n, id, createdAt: created_at, sentAt: sent_at });
    dropRang(env, id);
  }
}

const dropRang = (env: NodeJS.ProcessEnv, id: string) =>
  keepPhone(env, (kept) => {
    kept.rang = (kept.rang ?? []).filter((n) => n.id !== id);
  });

const sendBy = (notice: PhoneNotice, { phone, send = sendNotice }: RingBy) => send(notice, phone);

/** Rings the user's phone for N. */
export function ring(n: NewNotice, by: RingBy): Rung {
  const { env = process.env, now = Date.now() } = by;
  const notice = noticeNow(n, by);
  let down: string;
  try {
    fileRang(by);
    const { id, kind, project, session, title, text, tag, machine } = notice;
    const asked = { id, kind, project, session, title, text, tag, machine, said: n.said ?? null };
    const { filed, open } = hubBy(by)("phone.file", asked);
    return filed ? { how: "filed", id } : { how: "open", open };
  } catch (e) {
    down = wordsOf(e);
  }
  if (n.kind === "alarm") {
    const open = phoneKept(env).rang?.find((r) => r.tag === notice.tag && live(r, now));
    if (open) return { how: "open", open };
  }
  const sent = sendBy(notice, by);
  if (sent.taken === false)
    return { how: "failed", why: `the hub couldn't take it (${down}), nor a phone (${sent.why})` };
  if (n.kind === "alarm")
    try {
      keepPhone(env, (kept) => {
        kept.rang = [...(kept.rang ?? []), { ...notice, sent_at: notice.created_at }];
      });
    } catch (e) {
      // It rang all the same: whoever asked keeps its id, and doesn't ring again.
      console.error(`phone: the alarm ${notice.id} rang, but couldn't be kept: ${wordsOf(e)}`);
    }
  return { how: "sent", id: notice.id };
}

/** Ends the open alarm ID, saying TEXT on the phone where the alarm rang there. */
export function endAlarm(
  { id, title, text }: { id: string; title: string; text: string },
  by: RingBy,
): Ended {
  const { env = process.env } = by;
  let down: string;
  try {
    fileRang(by);
    const words = { title: cut(title, MAX_TITLE), text: cut(text, MAX_WORDS) };
    const { ended, over } = hubBy(by)("phone.over", { id, ...words, machine: thisMachine(env) });
    return ended ? { how: "ended", told: over !== null } : { how: "none" };
  } catch (e) {
    down = wordsOf(e);
  }
  const rang = phoneKept(env).rang?.find((r) => r.id === id);
  if (!rang) return { how: "failed", why: `the hub, which has the alarm, couldn't end it (${down})` };
  const { project, session, tag } = rang;
  const sent = sendBy(noticeNow({ kind: "over", project, session, tag, title, text }, by), by);
  if (sent.taken === false)
    return { how: "failed", why: `no phone took the word that it is over (${sent.why})` };
  dropRang(env, id);
  return { how: "ended", told: true };
}

/** The open alarms: the hub's, or with it down those that rang from here. */
export function openAlarms(by: RingBy): PhoneNotice[] {
  const { env = process.env, now = Date.now() } = by;
  try {
    fileRang(by);
    return hubBy(by)("phone.open");
  } catch {
    // fallback: with no hub to ask, what this machine rang is all it can end
    return (phoneKept(env).rang ?? []).filter((n) => live(n, now));
  }
}
