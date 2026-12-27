// The machine record (fleet-placement, RISA-1194): what each machine says it can run, so
// placement and the user both see the fleet's room. One inbox-store file a machine,
// `<machine>.machine.json` (`<machine>` the machine's name), written only by that
// machine's inbox keeper's dispatcher (inbox-keeper.ts inboxKeeper). The store module
// (loops/store/private-store-read.ts and private-store-write.ts) does every git step.
//
// machineRecordOf (pure) builds it from the facts the tick gathered:
//
//   { v: 1, machine, at, load: { five, cores, busy }, lanes: { cap, running },
//     accounts: [{ name, fiveHour, sevenDay, resetsAt, stalled, last }], tags,
//     projects: [{ project, ready, why }] }
//
// `lanes.cap` is machine.json's `lanes` (null: no machine-wide cap); `running`, the lanes
// running now, counted by the caller. Each account's numbers are its merged usage reading (usage's
// accountReading); `stalled`, whether a stall holds; `last` ({ windows: [{ percent, resetsAt }],
// limitedUntil, limitedAt, changedAt }), what was last known of it, however old, while it can still hold
// (left out by a release before RISA-4771, which then says nothing of an idle account), with when its limit
// was met and when a figure of it last changed here (usage's own times; RISA-5158: a later change on any
// machine ends a limit another recorded). `projects`, ready.ts readyAll's
// readings from the last fetched copy.
//
// machineStep writes it when one is due (machineDue, pure, the digest's rules without the
// urgent one): anything but `at` differs from the last write and 5 minutes have passed
// ("changed"), or 30 minutes have ("heartbeat"). The last write's hash and time are the
// dispatcher's state (its `machine`). A dry run prints what it would write;
// a store failure is one line and a retry at the next due tick.
//
// machinesNow reads every machine's record from the store's last fetched copy; one whose
// `at` is over 60 minutes old (its machine is off or cut off) is left out, as is one that
// doesn't parse. With LASTFIGURES an older one, up to a week (the longest window), is kept for its
// accounts' last figures and unreset stalls alone: an account's use doesn't fall while a machine is off.
//
// On the hub (fleet-state-2-2: `machines` in the store's marker, live-backend.ts), the
// step writes the record as the `records` row of kind `machine` keyed by the machine
// (hub-records.ts putRecord), with no store commit; a hub that can't serve is the failed
// write's line, the state unchanged. machinesNow reads the rows (listRecords) and filters
// them as the files; a hub that can't serve throws HubDown (no fallback). Before that
// cutover, a step given MIRROR (the dispatcher's) puts the row on a configured hub too
// after the store write (hub-records.ts mirrorLines, RISA-2933). parseMachineRecord refuses a file that isn't JSON or carries another `v`,
// naming the file.
import { createHash } from "node:crypto";
import { backendOf, listRecords, mirrorLines, putRecord } from "../store/hub-records.ts";
import { tickForget, tickRead } from "../shared/tick-memo.ts";

/** The record's format version. */
export const MACHINE_V = 1;
/** A changed record waits this long after the last write. */
export const CHANGED_MS = 5 * 60_000;
/** With nothing changed, the record is written again this often. */
export const HEARTBEAT_MS = 30 * 60_000;
/** A record older than this is left out by machinesNow. */
export const STALE_MS = 60 * 60_000;
/** The longest usage window: past it no figure of a record can still hold. */
const WEEK_MS = 7 * 24 * 60 * 60_000;

/** A machine record file's suffix: `<machine>.machine.json`. */
export const MACHINE_SUFFIX = ".machine.json";
const SUFFIX = MACHINE_SUFFIX;
/** The marker kind of the machine records, and their `records` kind on the hub. */
const MARKER_KIND = "machines";
const RECORD_KIND = "machine";

/** A record that can't be read: not JSON, not an object, or another version. */
export class MachineRecordError extends Error {
  /** When the record was written, by its `at`; null: it doesn't say. */
  at: number | null;
  constructor(message: string, at: unknown = null) {
    super(message);
    this.name = "MachineRecordError";
    const ms = typeof at === "string" ? Date.parse(at) : NaN;
    this.at = Number.isFinite(ms) ? ms : null;
  }
}

/** The store file of machine NAME's record. */
export const machineFileFor = (name: string) => `${name}${SUFFIX}`;

const iso = (t: number | null | undefined) =>
  typeof t === "number" && Number.isFinite(t) ? new Date(t).toISOString() : null;

export type MachineRecord = {
  v: 1;
  machine: string;
  at: string;
  load: { five: number | null; cores: number; busy: boolean };
  lanes: { cap: number | null; running: number };
  accounts: {
    name: string;
    fiveHour: number | null;
    sevenDay: number | null;
    resetsAt: string | null;
    stalled: boolean;
    last?: {
      windows: { percent: number; resetsAt: string | null }[];
      limitedUntil: string | null;
      /** When that limit was met, and when a figure of the account last changed on this machine (RISA-5158); a release before them says neither. */
      limitedAt?: string | null;
      changedAt?: string | null;
    };
  }[];
  tags: string[];
  projects: { project: string; ready: boolean; why: string[] }[];
};

/**
 * The record from the tick's facts. Pure. load: the load gate (queueing/load-gate.ts
 * readLoadGate); accounts: each account's merged reading (usage's accountReading; null:
 * none); projects: readyAll's readings.
 */
export function machineRecordOf({
  machine,
  now,
  load,
  lanes,
  accounts,
  tags,
  projects,
}: {
  machine: string;
  now: number;
  load: { load: number | null; cores: number; busy: boolean };
  lanes: { cap: number | null; running: number };
  accounts: {
    name: string;
    usage: Record<string, any> | null;
    last?: {
      windows: { percent: number; resetsAt: number }[];
      limitedUntil: number | null;
      limitedAt?: number | null;
      changedAt?: number | null;
    };
  }[];
  tags: string[];
  projects: { project: string; ready: boolean; why: string[] }[];
}): MachineRecord {
  return {
    v: MACHINE_V,
    machine,
    at: iso(now) as string,
    load: {
      five: typeof load.load === "number" ? Math.round(load.load * 100) / 100 : null,
      cores: load.cores,
      busy: Boolean(load.busy),
    },
    lanes: { cap: lanes.cap ?? null, running: lanes.running },
    accounts: accounts.map(({ name, usage, last }) => ({
      name,
      fiveHour: usage?.known ? (usage.fiveHour?.percent ?? null) : null,
      sevenDay: usage?.known ? (usage.sevenDay?.percent ?? null) : null,
      resetsAt: usage?.known || usage?.stalled?.length ? iso(usage.resetsAt) : null,
      stalled: Boolean(usage?.stalled?.length),
      ...(last && {
        last: {
          windows: last.windows.map((w) => ({ percent: w.percent, resetsAt: iso(w.resetsAt) })),
          limitedUntil: iso(last.limitedUntil),
          limitedAt: iso(last.limitedAt),
          changedAt: iso(last.changedAt),
        },
      }),
    })),
    tags: [...tags],
    projects: projects.map((p) => ({ project: p.project, ready: p.ready, why: [...p.why] })),
  };
}

/** The record's file text. Pure. */
export const machineText = (r: MachineRecord) => `${JSON.stringify(r, null, 2)}\n`;

/**
 * A record file's object. Throws a MachineRecordError naming FILE when it isn't JSON,
 * isn't one object, or carries a `v` this release doesn't read.
 */
export function parseMachineRecord(text: string, file: string): MachineRecord {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new MachineRecordError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new MachineRecordError(`${file}: must hold one JSON object`);
  if (raw.v !== MACHINE_V)
    throw new MachineRecordError(
      `${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${MACHINE_V}`,
      raw.at,
    );
  return raw;
}

/** The record's hash but `at`. Pure. */
export const machineHash = (r: MachineRecord) => {
  const { at: _at, ...rest } = r;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
};

/** The dispatcher's state's `machine`. */
export type MachineState = { at?: number; hash?: string };

/**
 * Whether a write is due, and why. Pure. STATE: the last write's time and hash.
 */
export function machineDue(
  state: MachineState | undefined,
  record: MachineRecord,
  now: number,
): "changed" | "heartbeat" | null {
  const since = typeof state?.at === "number" ? now - state.at : Infinity;
  if (machineHash(record) !== state?.hash && since >= CHANGED_MS) return "changed";
  if (since >= HEARTBEAT_MS) return "heartbeat";
  return null;
}

/**
 * One tick's machine step: builds the record only when a write may be due by time, and
 * writes it through the store when one is. Returns the lines and the next state (a dry
 * run, a store failure and no write: the state as it was). hub, env, log: the hub call, its
 * env and the hub's log line (hub-records.ts), defaulted; mirror: before the cutover, put
 * the row on a configured hub too (mirrorLines).
 */
export function machineStep({
  store,
  machine,
  state = {},
  build,
  now,
  dryRun = false,
  hub,
  env,
  log,
  mirror = false,
}: {
  store: {
    write: (
      file: string,
      edit: (t: string | null) => string | null,
      message: string,
      opts?: { log?: (l: string) => void },
    ) => string | null;
    read?: (file: string, opts?: { fetch?: boolean }) => string | null;
    repo?: string;
  };
  machine: string;
  state?: MachineState;
  build: () => MachineRecord;
  now: number;
  dryRun?: boolean;
  hub?: (op: string, args?: any) => any;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  mirror?: boolean;
}): { lines: string[]; state: MachineState } {
  const since = typeof state.at === "number" ? now - state.at : Infinity;
  if (since < CHANGED_MS) return { lines: [], state };
  const record = build();
  const why = machineDue(state, record, now);
  if (!why) return { lines: [], state };
  const file = machineFileFor(machine);
  const text = machineText(record);
  const what = `${file} (${why})`;
  if (dryRun) return { lines: [`fleet: would write ${what}`], state };
  let where = "";
  const row = {
    store,
    markerKind: MARKER_KIND,
    kind: RECORD_KIND,
    key: machine,
    record,
    at: record.at,
    ...hubOpts({ hub, env, log }),
  };
  try {
    const put = putRecord(row);
    if ("backend" in put)
      store.write(file, () => text, `fleet: ${machine}'s machine record (${why})`, { log: () => {} });
    else where = " on the hub";
    tickForget(textsKey(store));
  } catch (e) {
    return {
      lines: [
        `fleet: couldn't write ${file} (${e instanceof Error ? e.message : e}); tried again next due tick`,
      ],
      state,
    };
  }
  const lines = [`fleet: wrote ${what}${where}`];
  if (!where && mirror) lines.push(...mirrorLines(row, file));
  return { lines, state: { at: now, hash: machineHash(record) } };
}

/** The hub options given, without the ones left unset (hub-records.ts defaults them). */
const hubOpts = (o: Record<string, any>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** R, an old record, with its accounts' figures as their last ones, and only the stalls with a reset. Pure. */
function lastFiguresOf(r: MachineRecord): MachineRecord {
  const accounts = (r.accounts ?? []).map((a) => {
    const figures = [a.fiveHour, a.sevenDay].filter((p) => typeof p === "number");
    return {
      ...a,
      ...(!a.last && figures.length
        ? { last: { windows: [{ percent: Math.max(...figures), resetsAt: a.resetsAt }], limitedUntil: null } }
        : {}),
      fiveHour: null,
      sevenDay: null,
      stalled: a.stalled && a.resetsAt !== null,
    };
  });
  return { ...r, accounts };
}

type RecordStore = {
  /** Which store it is; without one its records are read anew each time. */
  repo?: string;
  names: (o?: { fetch?: boolean; strict?: boolean }) => string[];
  read: (file: string, o?: { fetch?: boolean; strict?: boolean }) => string | null;
};
/**
 * The records as they are kept: each one's text or why it can't be read; WHOLE: why they can't be told as a
 * whole, those found given all the same; DOWN: what listRecords threw, with nothing found.
 */
type Texts = {
  texts: { file: string; text: string | null; why?: string }[];
  whole?: unknown;
  down?: unknown;
};
const textsKey = (store: { repo?: string }) => `machine records of ${store.repo}`;
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The records' texts, or how reading them failed, once a tick: every start decided in it asks for them (RISA-5466). */
function textsOf(store: RecordStore, opts: { hub?: any; env?: any; log?: any }): Texts {
  const read = (): Texts => {
    const how = { fetch: false, strict: true };
    let whole: unknown;
    let backend: "git" | "hub" = "git";
    try {
      backend = backendOf(store, MARKER_KIND);
    } catch (e) {
      whole = e;
    }
    let listed: ReturnType<typeof listRecords>;
    try {
      listed = listRecords({ store, markerKind: MARKER_KIND, kind: RECORD_KIND, backend, ...hubOpts(opts) });
    } catch (e) {
      return { texts: [], down: e };
    }
    if ("rows" in listed)
      return {
        texts: listed.rows.map((r) => ({ file: machineFileFor(r.key), text: JSON.stringify(r.record) })),
      };
    let names: string[] = [];
    try {
      names = store.names(how);
    } catch (e) {
      whole ??= e;
    }
    const texts = names
      .filter((n) => n.endsWith(SUFFIX))
      .map((file) => {
        try {
          return { file, text: store.read(file, how) };
        } catch (e) {
          return { file, text: null, why: wordsOf(e) };
        }
      });
    return whole === undefined ? { texts } : { texts, whole };
  };
  return store.repo ? tickRead(textsKey(store), read) : read();
}

/** Whether R names its machine, its tags and its projects, and which are ready, as a start is placed by them. */
const placeable = (r: MachineRecord) =>
  typeof r.machine === "string" &&
  !!r.machine &&
  Array.isArray(r.tags) &&
  r.tags.every((t) => typeof t === "string") &&
  Array.isArray(r.projects) &&
  r.projects.every((p) => typeof p?.project === "string" && typeof p.ready === "boolean");

/**
 * Every machine's record, by machine: the hub's rows when the marker lists `machines`
 * (a hub that can't serve throws HubDown), else the store's last fetched copy's files. One
 * over STALE_MS old, without a readable `at`, or that doesn't parse is left out: UNREAD, given one, is told
 * why for each that can't be read and may be fresh, and a store that can't be listed throws then, so that a
 * caller for whom a missing machine matters knows it from one that isn't there (RISA-5484).
 */
export function machinesNow({
  store,
  now,
  lastFigures = false,
  unread,
  hub,
  env,
  log,
}: {
  store: RecordStore;
  now: number;
  lastFigures?: boolean;
  unread?: (why: string) => void;
  hub?: (op: string, args?: any) => any;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}): Record<string, MachineRecord> {
  const { texts, whole, down } = textsOf(store, { hub, env, log });
  if (down !== undefined) throw down;
  if (whole !== undefined) {
    if (unread) throw whole;
    console.error(`fleet: the machines' records may be unread, those found are used: ${wordsOf(whole)}`);
  }
  const oldest = lastFigures ? WEEK_MS : STALE_MS;
  const out: Record<string, MachineRecord> = {};
  for (const { file, text, why } of texts) {
    if (why !== undefined) {
      if (unread) unread(`${file}: ${why}`);
      else console.error(`fleet: ${file} couldn't be read, left out: ${why}`);
    }
    if (text === null) continue;
    let r;
    try {
      r = parseMachineRecord(text, file);
    } catch (e) {
      if (!(e instanceof MachineRecordError)) throw e;
      // One of another version, a newer release's, still says when it was written.
      if (!(now - (e.at ?? now) > oldest)) unread?.(e.message);
      continue;
    }
    const at = Date.parse(r.at ?? "");
    if (!Number.isFinite(at)) unread?.(`${file}: it doesn't say when it was written`);
    if (!Number.isFinite(at) || now - at > oldest) continue;
    if (unread && !placeable(r)) {
      unread(`${file}: its machine, its tags or its projects can't be made out`);
      continue;
    }
    out[r.machine || file.slice(0, -SUFFIX.length)] = now - at > STALE_MS ? lastFiguresOf(r) : r;
  }
  return out;
}
