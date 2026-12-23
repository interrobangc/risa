// What a wait's record says of its telling, and which message is a wait's (RISA-1708). jobs keeps these
// facts with the wait (its `data`) and never reads them. Pure.
import type { JobRecord } from "../jobs/door.ts";

/** What a wait's declarer hands in for the telling: read back by `toldOf`, printed beside `watch`'s own fields. */
export type Told = {
  /** The role to tell. */
  tell: string;
  note: string;
  /** The declarer's commit. */
  since: string | null;
  /** The declaring checkout's top. */
  checkout?: string;
  /** In the message's `storeId`, so a second try writes no second message and no other project can name a local wait. */
  tellKey: string;
};

/** What a topic's name may be. */
export const TOPIC_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Wait RECORD's facts for the telling; none for a record with none. */
export const toldOf = (record: JobRecord): Partial<Told> => record.data?.watch ?? {};

/** The store id of the message wait ID writes. */
export const waitStoreId = (id: string, tellKey: string) => `wait:${id}:${tellKey}`;

/** `waitStoreId`'s parts. */
const STORE_ID = /^wait:([A-Za-z0-9][A-Za-z0-9._-]*):([0-9a-f]+)$/;

/**
 * Whether MESSAGE is a local wait's: marked `via: "wait"`, its storeId `wait:<id>:<key>`
 * naming a wait READRECORD finds whose data has that key. Another project's
 * message can't know a local key.
 */
export function waitMessage(message: any, readRecordOf: (id: string) => JobRecord | null) {
  if (message?.via !== "wait") return false;
  const m = STORE_ID.exec(String(message.storeId ?? ""));
  if (!m) return false;
  const record = readRecordOf(m[1]);
  return Boolean(record?.watch) && record !== null && toldOf(record).tellKey === m[2];
}
