// The digest (RISA-794): what a project's home dispatcher writes to the inbox store so
// any machine can see the project's state. One file a project, `<project>.status.json`
// (`<project>` config.ts storeNameOf), written only by the machine that holds
// the project's lead (lead.ts). The store module (loops/store/private-store-read.ts and private-store-write.ts) does every
// git step.
//
// digestOf (pure) builds the digest from the facts the tick already gathered:
//
//   { v: 1, project, machine, account, release, running, at, dispatcher: { paused, drain, cap },
//     usage, lanes: { running, cap }, next, rows, asks, items, charter, shared?, sharedWith?, sharing?, cut }
//
// `shared` (agent-roles-2): true while the project shares the main backlog chat (config's shared-backlog.ts), else
// absent: the one fact by which that chat knows its projects. `sharedWith`: the main project then. `sharing`: a change of it that not all who must
// know have been told, so that a machine that takes the lead goes on with it.
//
// `items` (RISA-1268): `{ prefix, max, counts, list }`, `prefix` the project's id prefix
// (`SAMPLE`, no dash; null when unknown) and `max` the highest id number among the items
// the tick gave, archived ones included (`all`, RISA-1763; null with none), which another project's unblock pass reads to tell a
// finished item from an unknown one; a blocked row keeps its `waits`. The cut keeps both.
//
// `release` is the project's pin, or for a project with no pin (Risa) only its checkout's
// version; `running` (fleet-backlog) is the release the dispatcher itself runs (the pin's
// runningRelease of its own folder; null from a checkout), which `backlog to-hub` reads.
// An older reader ignores the key: parseDigest checks `v` alone.
//
// An ask's `answer` is `{ text, at, defaulted, settled }` or null: `defaulted` when it took
// its default, `settled` when a triager settled it (RISA-3095); a user's answer has neither. `onOrder`
// beside it: a session answered on that standing order.
//
// A digest written before fleet-reconciler also carried `offer`, a start its machine couldn't run; nothing
// is offered any more, and a reader ignores the key.
//
// with the caps (an ask's text 300 characters, an item's title 100, the charter 4,000)
// and then the 64 KB cut: item titles go first (the counts stay), then ask texts by worth
// (RISA-1192): the reports' texts shorten to 80 characters, then lose their text oldest
// first; only when no report keeps any do the questions shorten, then lose theirs, oldest
// first too. An ask whose text was cut away carries `textCut: true` and an empty text,
// which the readers show as cut (askTextOf), and drops its null and empty fields; the
// file holds each ask on one line (digestText). Rows, lanes and the charter are never cut.
// `cut` names each part the cut shortened.
//
// digestStep writes it when one is due (digestDue, pure): the urgent parts (asks, each
// row's state and flags, lanes, the drain state, paused, shared) differ from the last written
// digest and a minute has passed ("urgent"); anything but `at` differs and 5 minutes have
// passed ("changed"); or 30 minutes have passed ("heartbeat"). The last write's hashes
// and time are the dispatcher's own state (its `fleet`). A dry run prints
// what it would write; a store failure is one line and a retry at the next due tick.
// Once the inbox store's marker lists `digests` (fleet-state-2-2), the write is a row on
// the hub (hub-records.ts putRecord, kind `digest`, key the project) and no store commit;
// a hub that is down or too old is that same failed-write line, the state unchanged.
// Before that cutover, a step given MIRROR (the dispatcher's) puts the row on a configured
// hub too after the store write (hub-records.ts mirrorLines, RISA-2933), so the console,
// which reads the hub only, has it; a hub that can't serve leaves the store file the only
// record, and a failed put is one more line, the write itself done.
//
// parseDigest is the readers' parser: a file that isn't JSON, or carries another `v`,
// is an error naming the file, never a guess. digestsFromRows parses the hub's rows as
// the files' texts are, each under the file name its project's digest would have.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { storeFor } from "../store/private-store-write.ts";
import { inboxStore, storeNameOf } from "../config/config.ts";
import { backendOf, listRecords, mirrorLines, putRecord } from "../store/hub-records.ts";

/** The digest's format version. */
export const DIGEST_V = 1;
/** An ask's text is cut to this many characters. */
export const ASK_TEXT_CAP = 300;
/** An item's title is cut to this many characters. */
export const ITEM_TITLE_CAP = 100;
/** The charter is cut to this many characters. */
export const CHARTER_CAP = 4000;
/** A digest is cut to fit this many bytes. */
export const DIGEST_MAX_BYTES = 64 * 1024;
/** An ask's text when the 64 KB cut shortens it further. */
const ASK_TEXT_CUT = 80;
/** An urgent change waits this long after the last write. */
export const URGENT_MS = 60_000;
/** Any other change waits this long. */
export const CHANGED_MS = 5 * 60_000;
/** With nothing changed, the digest is written again this often. */
export const HEARTBEAT_MS = 30 * 60_000;
/** The charter's file, beside the backlog file. */
export const CHARTER_FILE = "charter.md";

/** A digest that can't be read: not JSON, not an object, or another version. */
export class DigestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DigestError";
  }
}

/** A digest file's suffix in the store: `<project>.status.json`. */
export const STATUS_SUFFIX = ".status.json";

/** The store file of PROJECT's digest. */
export const statusFileFor = (project: string) => `${project}${STATUS_SUFFIX}`;

const cap = (s: unknown, n: number) => {
  const t = typeof s === "string" ? s : s == null ? "" : String(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const iso = (t: number | string | null | undefined) => {
  if (t === null || t === undefined || t === "") return null;
  const ms = typeof t === "number" ? t : Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/**
 * The highest id number among ITEMS (those with PREFIX's ids when one is given), or null.
 * Pure.
 */
export function maxIdOf(items: Record<string, any>[], prefix: string | null | undefined) {
  const re = prefix ? new RegExp(`^${prefix}-(\\d+)$`, "i") : /-(\d+)$/;
  let max: number | null = null;
  for (const i of items) {
    const m = re.exec(String(i.id ?? ""));
    if (m && (max === null || Number(m[1]) > max)) max = Number(m[1]);
  }
  return max;
}

/** Item statuses that aren't open. */
const CLOSED = new Set(["done", "live", "dropped"]);

export type Sharing = { on: boolean; main: string; at: number };

/** A project's digest, as the store file and the hub's row hold it. */
export type Digest = {
  v: 1;
  project: string;
  machine: string;
  account: string;
  release: string | null;
  running: string | null;
  at: string;
  dispatcher: { paused: boolean; drain: string | null; cap: number | null };
  usage: { fiveHour: number | null; sevenDay: number | null; resetsAt: string | null } | null;
  lanes: { running: string[]; cap: number | null };
  next: { action: string; topic: string | null; why: string | null } | null;
  rows: Record<string, any>[];
  asks: Record<string, any>[];
  items: {
    prefix: string | null;
    max: number | null;
    counts: Record<string, number>;
    list: Record<string, any>[];
  };
  charter: { text: string; cut: boolean } | null;
  /** The project shares the main backlog chat (config's shared-backlog.ts); no field when it doesn't. */
  shared?: true;
  /** The store name of the project whose chat it shares; with `shared` alone. */
  sharedWith?: string;
  /** A change of `shared` not yet told whole: which way, the main project it is told to and when it was first seen. */
  sharing?: Sharing;
  cut: string[];
};

/** An ask as a digest holds it. */
export const digestAsk = (a: any): Record<string, any> => ({
  id: a.id,
  kind: a.kind,
  // Whether it is a card, which `fleet answer` judges by in away mode.
  card: a.card === true,
  // Whether a question is the user's to answer, as handed in: fleet reads no ask.
  ...(typeof a.users === "boolean" ? { users: a.users } : {}),
  topic: a.topic ?? null,
  session: a.session ?? null,
  text: cap(a.text, ASK_TEXT_CAP),
  options: a.options ?? [],
  recommended: a.recommended ?? null,
  askedAt: a.askedAt ?? null,
  defaultAt: a.defaultAt ?? null,
  answer: a.answeredAt
    ? {
        text: a.answer ?? null,
        at: a.answeredAt,
        defaulted: a.defaulted === true,
        settled: a.settled === true,
        ...(a.onOrder ? { onOrder: a.onOrder } : {}),
      }
    : null,
});

/**
 * The digest from the tick's facts. Pure.
 *   facts: the pick's facts (rows, asks, paused, drain, caps); choice: the pick; usage: the
 *   merged reading (usage's accountReading); items: `backlog list --json`'s rows; charter:
 *   charter.md's text; prefix: the id prefix, no dash;
 *   all: every item, archived included (`list --all --json`), for `max` (else ITEMS)
 */
export function digestOf({
  project,
  machine,
  account,
  release,
  running = null,
  now,
  facts,
  choice,
  usage,
  items,
  charter,
  prefix = null,
  all = null,
  down = [],
  shared = false,
  sharedWith,
  sharing,
}: {
  project: string;
  machine: string;
  account?: string | null;
  release?: string | null;
  running?: string | null;
  now: number;
  facts: Record<string, any>;
  choice?: Record<string, any> | null;
  usage?: Record<string, any> | null;
  items?: Record<string, any>[] | null;
  charter?: string | null;
  prefix?: string | null;
  /** the topics whose session was ended idle: running rows that hold no lane */
  down?: string[];
  all?: Record<string, any>[] | null;
  /** the project shares the main backlog chat */
  shared?: boolean;
  sharedWith?: string;
  sharing?: Sharing;
}): Digest {
  const rows = (facts.rows ?? [])
    .filter((r: any) => r.state !== "done")
    .map((r: any) => ({
      topic: r.topic,
      state: r.state,
      flags: r.flags ?? [],
      after: r.after ?? [],
      waiting: r.waiting ?? 0,
      ...(r.held ? { held: { date: r.held.date ?? null, why: r.held.why ?? null } } : {}),
    }));
  const asks = (facts.asks ?? []).map(digestAsk);
  const open = (items ?? []).filter((i) => !CLOSED.has(i.status));
  const counts: Record<string, number> = {};
  for (const i of open) counts[i.status] = (counts[i.status] ?? 0) + 1;
  const prds = facts.caps?.prds ?? null;
  const why =
    choice?.why ?? choice?.reasons?.find((r: any) => r.topic && r.topic === choice.topic)?.why ?? null;
  const d: Digest = {
    v: DIGEST_V,
    project,
    machine,
    account: account || "default",
    release: release ?? null,
    running: running ?? null,
    at: iso(now) as string,
    dispatcher: { paused: Boolean(facts.paused), drain: facts.drain?.state ?? null, cap: prds },
    usage: usage?.known
      ? {
          fiveHour: usage.fiveHour?.percent ?? null,
          sevenDay: usage.sevenDay?.percent ?? null,
          resetsAt: iso(usage.resetsAt),
        }
      : null,
    lanes: {
      // A topic whose session was ended idle holds no lane (RISA-5240).
      running: (facts.rows ?? [])
        .filter((r: any) => r.state === "running")
        .map((r: any) => r.topic)
        .filter((t: string) => !down.includes(t)),
      cap: prds,
    },
    next: choice ? { action: choice.action, topic: choice.topic ?? null, why } : null,
    rows,
    asks,
    items: {
      prefix: prefix || null,
      max: maxIdOf(all ?? items ?? [], prefix),
      counts,
      list: open.map((i) => ({
        id: i.id,
        type: i.type ?? null,
        status: i.status,
        topic: i.prd || null,
        title: cap(i.title, ITEM_TITLE_CAP),
        ...(i.waits ? { waits: i.waits } : {}),
      })),
    },
    charter:
      typeof charter === "string"
        ? { text: charter.slice(0, CHARTER_CAP), cut: charter.length > CHARTER_CAP }
        : null,
    ...(shared ? { shared, ...(sharedWith ? { sharedWith } : {}) } : {}),
    ...(sharing ? { sharing } : {}),
    cut: [],
  };
  return fit(d);
}

/**
 * The digest's file text: indented JSON, each ask on one line (a fleet of reports would
 * spend most of the 64 KB on indentation otherwise). Pure.
 */
export const digestText = (d: Digest) => {
  const text = JSON.stringify({ ...d, asks: [] }, null, 2);
  if (!d.asks.length) return `${text}\n`;
  const asks = `[\n${d.asks.map((a) => `    ${JSON.stringify(a)}`).join(",\n")}\n  ]`;
  return `${text.replace('\n  "asks": []', () => `\n  "asks": ${asks}`)}\n`;
};

const size = (d: Digest) => Buffer.byteLength(digestText(d));

/** The 64 KB cut, in the PRD's order: item titles (the counts stay), then ask texts by worth. */
function fit(d: Digest) {
  if (size(d) <= DIGEST_MAX_BYTES) return d;
  d.cut.push("items");
  d.items.list = d.items.list.map(({ title: _t, ...rest }) => rest);
  if (size(d) > DIGEST_MAX_BYTES) d.items.list = [];
  if (size(d) <= DIGEST_MAX_BYTES) return d;
  d.cut.push("asks");
  const oldest = (kind: string) =>
    d.asks
      .filter((a) => (kind === "report" ? a.kind === "report" : a.kind !== "report"))
      .sort((a, b) => (Date.parse(a.askedAt ?? "") || 0) - (Date.parse(b.askedAt ?? "") || 0));
  const shorten = (a: Record<string, any>) => ({ ...a, text: cap(a.text, ASK_TEXT_CUT) });
  // A cut ask keeps what a reader needs to name and acknowledge it.
  const drop = (a: Record<string, any>) => ({
    ...Object.fromEntries(Object.entries(a).filter(([k, v]) => KEEP.has(k) || (v !== null && !isEmpty(v)))),
    text: "",
    textCut: true,
  });
  const reports = oldest("report");
  const questions = oldest("question");
  if (trim(d, reports, shorten, true)) return d;
  if (trim(d, reports, drop)) return d;
  if (trim(d, questions, shorten)) return d;
  trim(d, questions, drop);
  return d;
}

/** The fields a cut ask keeps even when empty; the rest go when null or empty. */
const KEEP = new Set(["id", "kind", "topic", "askedAt"]);
const isEmpty = (v: unknown) => Array.isArray(v) && v.length === 0;

/**
 * Applies CHANGE to the fewest of ASKS (in their order) that makes D fit, or to all of
 * them (ALL: to every one at once); true when D then fits.
 */
function trim(
  d: Digest,
  asks: Record<string, any>[],
  change: (a: Record<string, any>) => Record<string, any>,
  all = false,
) {
  const was = asks.map((a) => ({ ...a }));
  const upTo = (k: number) =>
    asks.forEach((a, i) => {
      for (const key of Object.keys(a)) delete a[key];
      Object.assign(a, i < k ? change(was[i]) : was[i]);
    });
  if (all || !asks.length) {
    upTo(asks.length);
    return size(d) <= DIGEST_MAX_BYTES;
  }
  // Each step only shrinks the digest, so the fewest that fits is a binary search.
  let lo = 0;
  let hi = asks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    upTo(mid);
    if (size(d) <= DIGEST_MAX_BYTES) hi = mid;
    else lo = mid + 1;
  }
  upTo(lo);
  return size(d) <= DIGEST_MAX_BYTES;
}

/**
 * An ask's text for a reader: the text, or a line saying it was cut away and where to read
 * it. Pure.
 */
export const askTextOf = (ask: Record<string, any>, machine: string | null | undefined) =>
  ask.textCut ? `(text cut from the digest: read it on ${machine || "its home machine"})` : ask.text;

/**
 * A digest file's object. Throws a DigestError naming FILE when it isn't JSON, isn't one
 * object, or carries a `v` this release doesn't read.
 */
export function parseDigest(text: string, file: string): Digest {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new DigestError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new DigestError(`${file}: must hold one JSON object`);
  if (raw.v !== DIGEST_V)
    throw new DigestError(`${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${DIGEST_V}`);
  return raw;
}

/**
 * The hub's digest rows by project, each parsed as its file's text is (parseDigest, under
 * the file name statusFileFor gives); a row that doesn't parse is a problem line instead.
 */
export function digestsFromRows(rows: { key: string; record: unknown }[]): {
  digests: Record<string, Digest>;
  problems: string[];
} {
  const digests: Record<string, Digest> = {};
  const problems: string[] = [];
  for (const { key, record } of rows) {
    try {
      digests[key] = parseDigest(String(JSON.stringify(record)), statusFileFor(key));
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
      problems.push(e.message);
    }
  }
  return { digests, problems };
}

const hash = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex");

/** The urgent parts' hash and the whole digest's but `at`. Pure. */
export function digestHashes(d: Digest) {
  const { at: _at, ...rest } = d;
  return {
    urgent: hash({
      asks: d.asks,
      rows: d.rows.map((r) => ({ topic: r.topic, state: r.state, flags: r.flags })),
      lanes: d.lanes,
      drain: d.dispatcher.drain,
      paused: d.dispatcher.paused,
      shared: d.shared,
    }),
    all: hash(rest),
  };
}

/** The dispatcher's state's `fleet`. */
export type DigestState = { at?: number; urgent?: string; all?: string };

/** Whether a write is due, and why. Pure. STATE: the last write's time and hashes. */
export function digestDue(
  state: DigestState | undefined,
  digest: Digest,
  now: number,
): "urgent" | "changed" | "heartbeat" | null {
  const since = typeof state?.at === "number" ? now - state.at : Infinity;
  const h = digestHashes(digest);
  if (h.urgent !== state?.urgent && since >= URGENT_MS) return "urgent";
  if (h.all !== state?.all && since >= CHANGED_MS) return "changed";
  if (since >= HEARTBEAT_MS) return "heartbeat";
  return null;
}

/**
 * Whether digestStep builds a digest at NOW: a minute has passed since STATE's write. The
 * dispatcher asks before its backlog read, so that one read has the digest's items (RISA-3734). Pure.
 */
export const digestBuilds = (state: DigestState | undefined, now: number) =>
  typeof state?.at !== "number" || now - state.at >= URGENT_MS;

/**
 * One tick's digest step: builds the digest only when a write may be due by time, and
 * writes it when one is: on the hub when the store's marker lists `digests`, else through
 * the store, then (MIRROR) on a configured hub too. Returns the lines and the next state (a
 * dry run, a failed write and no write: the state as it was). HUB, ENV and LOG go to
 * putRecord and mirrorRecord (their defaults when absent).
 */
export function digestStep({
  store,
  project,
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
  };
  project: string;
  state?: DigestState;
  build: () => Digest;
  now: number;
  dryRun?: boolean;
  hub?: (op: string, args?: any) => any;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  mirror?: boolean;
}): { lines: string[]; state: DigestState } {
  if (!digestBuilds(state, now)) return { lines: [], state };
  const digest = build();
  const why = digestDue(state, digest, now);
  if (!why) return { lines: [], state };
  const file = statusFileFor(project);
  const text = digestText(digest);
  const what = `${file} (${why}, ${Buffer.byteLength(text)} bytes${digest.cut.length ? `, cut: ${digest.cut.join(", ")}` : ""})`;
  if (dryRun) return { lines: [`fleet: would write ${what}`], state };
  let onHub: boolean;
  const row = {
    store,
    markerKind: "digests",
    kind: "digest",
    key: project,
    record: JSON.parse(text),
    at: digest.at,
    hub,
    env,
    log,
  };
  try {
    const put = putRecord(row);
    onHub = !("backend" in put);
    if (!onHub) store.write(file, () => text, `fleet: ${project}'s digest (${why})`, { log: () => {} });
  } catch (e) {
    return {
      lines: [
        `fleet: couldn't write ${file} (${e instanceof Error ? e.message : e}); tried again next due tick`,
      ],
      state,
    };
  }
  const lines = [`fleet: wrote ${what}${onHub ? " to the hub" : ""}`];
  if (!onHub && mirror) lines.push(...mirrorLines(row, file));
  return { lines, state: { at: now, ...digestHashes(digest) } };
}

/**
 * The charter's text: `charter.md` in the folder of the backlog file, in the main
 * checkout; null when there is none.
 */
export function charterOf(main: string, config: Record<string, any>) {
  const backlog = config?.paths?.backlog;
  if (typeof backlog !== "string") return null;
  try {
    return readFileSync(join(main, dirname(backlog), CHARTER_FILE), "utf8");
  } catch {
    return null;
  }
}

/**
 * The digest's store and project name for CONFIG; null for a project with no `inbox`.
 */
export function targetOf(config: Record<string, any>, env: Record<string, string | undefined> = process.env) {
  const s = inboxStore(config);
  if (!s) return null;
  return { store: storeFor(s.repo, { env }), project: storeNameOf(config) };
}

/**
 * The digests by project, as the fleet view reads them: the hub's rows when the store's
 * marker lists `digests` (a HubDown thrown, never a stand-in), else the store's last fetched
 * copy (no fetch). A digest that doesn't read is left out. HUB, ENV and LOG go to
 * listRecords (its defaults when absent).
 */
export function digestsNow({
  store,
  hub,
  env,
  log,
}: {
  store: {
    names: (opts?: { fetch?: boolean }) => string[];
    read: (file: string, opts?: { fetch?: boolean }) => string | null;
  };
  hub?: (op: string, args?: any) => any;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}): Record<string, Digest> {
  const listed = listRecords({ store, markerKind: "digests", kind: "digest", hub, env, log });
  if (!("backend" in listed)) return digestsFromRows(listed.rows).digests;
  const out: Record<string, Digest> = {};
  for (const file of store.names({ fetch: false }).filter((n) => n.endsWith(STATUS_SUFFIX))) {
    const text = store.read(file, { fetch: false });
    if (text === null) continue;
    try {
      out[file.slice(0, -STATUS_SUFFIX.length)] = parseDigest(text, file);
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
    }
  }
  return out;
}

/**
 * PROJECT's digest as it is published now, or null for none: for a machine that takes over what another published,
 * so nothing remembered or last fetched stands in, and whatever can't be read throws. HUB, ENV and LOG as digestsNow's.
 */
export function publishedDigest({
  store,
  project,
  ...opts
}: {
  store: {
    read: (file: string, opts?: { fetch?: boolean; strict?: boolean }) => string | null;
    renew: () => boolean;
  };
  project: string;
  hub?: (op: string, args?: any) => any;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}): Digest | null {
  const kinds = { markerKind: "digests", kind: "digest" };
  const file = statusFileFor(project);
  let backend = backendOf(store, kinds.markerKind);
  if (backend === "git") {
    if (!store.renew()) throw new Error(`${file} as it is now can't be read: the store can't be fetched`);
    // The marker just fetched may say they are on the hub.
    backend = backendOf(store, kinds.markerKind);
  }
  const listed = listRecords({ store, ...kinds, backend, fresh: 0, ...opts });
  if ("backend" in listed) {
    const text = store.read(file, { fetch: false, strict: true });
    return text === null ? null : parseDigest(text, file);
  }
  const row = listed.rows.find((r) => r.key === project);
  return row ? parseDigest(String(JSON.stringify(row.record)), file) : null;
}
