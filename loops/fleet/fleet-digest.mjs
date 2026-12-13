// The digest (RISA-794): what a project's home dispatcher writes to the inbox store so
// any machine can see the project's state. One file a project, `<project>.status.json`
// (`<project>` the peers module's storeNameOf), written only by the machine that holds
// the project's home (home.mjs). The store module (backlog/inbox-store.mjs) does every
// git step.
//
// digestOf (pure) builds the digest from the facts the tick already gathered:
//
//   { v: 1, project, machine, account, release, running, at, dispatcher: { paused, drain, cap },
//     usage, lanes: { running, cap }, next, offer, rows, asks, items, charter, cut }
//
// `items` (RISA-1268): `{ prefix, max, counts, list }`, `prefix` the project's id prefix
// (`SAMPLE`, no dash; null when unknown) and `max` the highest id number among the items
// the tick gave, archived ones included (`all`, RISA-1763; null with none), which another project's unblock pass reads to tell a
// finished item from an unknown one; a blocked row keeps its `waits`. The cut keeps both.
//
// `release` is the project's pin, or for a project with no pin (Risa) only its checkout's
// version; `running` (fleet-backlog) is the release the dispatcher itself runs (landing/pin.mjs
// runningRelease of its own folder; null from a checkout), which `backlog to-hub` reads.
// An older reader ignores the key: parseDigest checks `v` alone.
//
// An ask's `answer` is `{ text, at, defaulted, settled }` or null: `defaulted` when it took
// its default, `settled` when a triager settled it (RISA-3095); a user's answer has neither.
//
// `offer` (RISA-1194): the start the home's pick chose but couldn't run (the load gate
// busy, or the machine's lane cap full), `{ topic, at, needs }`, or null; an urgent part.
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
// row's state and flags, lanes, the drain state, paused, the offer) differ from the last written
// digest and a minute has passed ("urgent"); anything but `at` differs and 5 minutes have
// passed ("changed"); or 30 minutes have passed ("heartbeat"). The last write's hashes
// and time are the dispatcher's own state (`fleet` in .dispatch.json). A dry run prints
// what it would write; a store failure is one line and a retry at the next due tick.
// Once the inbox store's marker lists `digests` (fleet-state-2-2), the write is a row on
// the hub (hub-records.mjs putRecord, kind `digest`, key the project) and no store commit;
// a hub that is down or too old is that same failed-write line, the state unchanged.
// Before that cutover, a step given MIRROR (the dispatcher's) puts the row on a configured
// hub too after the store write (hub-records.mjs mirrorLines, RISA-2933), so the console,
// which reads the hub only, has it; a hub that can't serve leaves the store file the only
// record, and a failed put is one more line, the write itself done.
//
// parseDigest is the readers' parser: a file that isn't JSON, or carries another `v`,
// is an error naming the file, never a guess. digestsFromRows parses the hub's rows as
// the files' texts are, each under the file name its project's digest would have.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { inboxStore } from "../config/config.mjs";
import { mirrorLines, putRecord } from "../store/hub-records.mjs";
import { storeNameOf } from "./peers.mjs";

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
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "DigestError";
  }
}

/** A digest file's suffix in the store: `<project>.status.json`. */
export const STATUS_SUFFIX = ".status.json";

/** The store file of PROJECT's digest. @param {string} project */
export const statusFileFor = (project) => `${project}${STATUS_SUFFIX}`;

const cap = (/** @type {unknown} */ s, /** @type {number} */ n) => {
  const t = typeof s === "string" ? s : s == null ? "" : String(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const iso = (/** @type {number | string | null | undefined} */ t) => {
  if (t === null || t === undefined || t === "") return null;
  const ms = typeof t === "number" ? t : Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/**
 * The highest id number among ITEMS (those with PREFIX's ids when one is given), or null.
 * Pure. @param {Record<string, any>[]} items @param {string | null | undefined} prefix
 */
export function maxIdOf(items, prefix) {
  const re = prefix ? new RegExp(`^${prefix}-(\\d+)$`, "i") : /-(\d+)$/;
  /** @type {number | null} */
  let max = null;
  for (const i of items) {
    const m = re.exec(String(i.id ?? ""));
    if (m && (max === null || Number(m[1]) > max)) max = Number(m[1]);
  }
  return max;
}

/** Item statuses that aren't open. */
const CLOSED = new Set(["done", "live", "dropped"]);

/**
 * @typedef {{ v: 1, project: string, machine: string, account: string, release: string | null,
 *   running: string | null, at: string, dispatcher: { paused: boolean, drain: string | null, cap: number | null },
 *   usage: { fiveHour: number | null, sevenDay: number | null, resetsAt: string | null } | null,
 *   lanes: { running: string[], cap: number | null },
 *   next: { action: string, topic: string | null, why: string | null } | null,
 *   offer: { topic: string, at: string, needs: string[] } | null,
 *   rows: Record<string, any>[], asks: Record<string, any>[],
 *   items: { prefix: string | null, max: number | null, counts: Record<string, number>,
 *     list: Record<string, any>[] },
 *   charter: { text: string, cut: boolean } | null, cut: string[] }} Digest
 */

/**
 * The digest from the tick's facts. Pure.
 * @param {{ project: string, machine: string, account?: string | null, release?: string | null,
 *   running?: string | null, now: number, facts: Record<string, any>, choice?: Record<string, any> | null,
 *   usage?: Record<string, any> | null, items?: Record<string, any>[] | null,
 *   charter?: string | null, offer?: { topic: string, at: string, needs?: string[] } | null,
 *   prefix?: string | null, all?: Record<string, any>[] | null }} input
 *   facts: the pick's facts (rows, asks, paused, drain, caps); choice: the pick; usage: the
 *   merged reading (usage.mjs mergeReadings); items: `backlog list --json`'s rows; charter:
 *   charter.md's text; offer: the home's offer (homeStep); prefix: the id prefix, no dash;
 *   all: every item, archived included (`list --all --json`), for `max` (else ITEMS)
 * @returns {Digest}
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
  offer,
  prefix = null,
  all = null,
}) {
  const rows = (facts.rows ?? [])
    .filter((/** @type {any} */ r) => r.state !== "done")
    .map((/** @type {any} */ r) => ({
      topic: r.topic,
      state: r.state,
      flags: r.flags ?? [],
      after: r.after ?? [],
      waiting: r.waiting ?? 0,
      ...(r.held ? { held: { date: r.held.date ?? null, why: r.held.why ?? null } } : {}),
    }));
  const asks = (facts.asks ?? []).map((/** @type {any} */ a) => ({
    id: a.id,
    kind: a.kind,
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
        }
      : null,
  }));
  const open = (items ?? []).filter((i) => !CLOSED.has(i.status));
  /** @type {Record<string, number>} */
  const counts = {};
  for (const i of open) counts[i.status] = (counts[i.status] ?? 0) + 1;
  const prds = facts.caps?.prds ?? null;
  const why =
    choice?.why ??
    choice?.reasons?.find((/** @type {any} */ r) => r.topic && r.topic === choice.topic)?.why ??
    null;
  /** @type {Digest} */
  const d = {
    v: DIGEST_V,
    project,
    machine,
    account: account || "default",
    release: release ?? null,
    running: running ?? null,
    at: /** @type {string} */ (iso(now)),
    dispatcher: { paused: Boolean(facts.paused), drain: facts.drain?.state ?? null, cap: prds },
    usage: usage?.known
      ? {
          fiveHour: usage.fiveHour?.percent ?? null,
          sevenDay: usage.sevenDay?.percent ?? null,
          resetsAt: iso(usage.resetsAt),
        }
      : null,
    lanes: {
      running: (facts.rows ?? [])
        .filter((/** @type {any} */ r) => r.state === "running")
        .map((/** @type {any} */ r) => r.topic),
      cap: prds,
    },
    next: choice ? { action: choice.action, topic: choice.topic ?? null, why } : null,
    offer: offer ? { topic: offer.topic, at: offer.at, needs: offer.needs ?? [] } : null,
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
    cut: [],
  };
  return fit(d);
}

/**
 * The digest's file text: indented JSON, each ask on one line (a fleet of reports would
 * spend most of the 64 KB on indentation otherwise). Pure. @param {Digest} d
 */
export const digestText = (d) => {
  const text = JSON.stringify({ ...d, asks: [] }, null, 2);
  if (!d.asks.length) return `${text}\n`;
  const asks = `[\n${d.asks.map((a) => `    ${JSON.stringify(a)}`).join(",\n")}\n  ]`;
  return `${text.replace('\n  "asks": []', () => `\n  "asks": ${asks}`)}\n`;
};

const size = (/** @type {Digest} */ d) => Buffer.byteLength(digestText(d));

/** The 64 KB cut, in the PRD's order: item titles (the counts stay), then ask texts by worth. */
function fit(/** @type {Digest} */ d) {
  if (size(d) <= DIGEST_MAX_BYTES) return d;
  d.cut.push("items");
  d.items.list = d.items.list.map(({ title: _t, ...rest }) => rest);
  if (size(d) > DIGEST_MAX_BYTES) d.items.list = [];
  if (size(d) <= DIGEST_MAX_BYTES) return d;
  d.cut.push("asks");
  const oldest = (/** @type {string} */ kind) =>
    d.asks
      .filter((a) => (kind === "report" ? a.kind === "report" : a.kind !== "report"))
      .sort((a, b) => (Date.parse(a.askedAt ?? "") || 0) - (Date.parse(b.askedAt ?? "") || 0));
  const shorten = (/** @type {Record<string, any>} */ a) => ({ ...a, text: cap(a.text, ASK_TEXT_CUT) });
  // A cut ask keeps what a reader needs to name and acknowledge it.
  const drop = (/** @type {Record<string, any>} */ a) => ({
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
const isEmpty = (/** @type {unknown} */ v) => Array.isArray(v) && v.length === 0;

/**
 * Applies CHANGE to the fewest of ASKS (in their order) that makes D fit, or to all of
 * them (ALL: to every one at once); true when D then fits.
 * @param {Digest} d @param {Record<string, any>[]} asks
 * @param {(a: Record<string, any>) => Record<string, any>} change @param {boolean} [all]
 */
function trim(d, asks, change, all = false) {
  const was = asks.map((a) => ({ ...a }));
  const upTo = (/** @type {number} */ k) =>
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
 * it. Pure. @param {Record<string, any>} ask @param {string | null | undefined} machine
 */
export const askTextOf = (ask, machine) =>
  ask.textCut ? `(text cut from the digest: read it on ${machine || "its home machine"})` : ask.text;

/**
 * A digest file's object. Throws a DigestError naming FILE when it isn't JSON, isn't one
 * object, or carries a `v` this release doesn't read.
 * @param {string} text @param {string} file
 * @returns {Digest}
 */
export function parseDigest(text, file) {
  let raw;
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
 * @param {{ key: string, record: unknown }[]} rows
 * @returns {{ digests: Record<string, Digest>, problems: string[] }}
 */
export function digestsFromRows(rows) {
  /** @type {Record<string, Digest>} */
  const digests = {};
  /** @type {string[]} */
  const problems = [];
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

const hash = (/** @type {unknown} */ x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");

/** The urgent parts' hash and the whole digest's but `at`. Pure. @param {Digest} d */
export function digestHashes(d) {
  const { at: _at, ...rest } = d;
  return {
    urgent: hash({
      asks: d.asks,
      rows: d.rows.map((r) => ({ topic: r.topic, state: r.state, flags: r.flags })),
      lanes: d.lanes,
      drain: d.dispatcher.drain,
      paused: d.dispatcher.paused,
      // Only when there is one: a digest with none hashes as before the offer.
      ...(d.offer ? { offer: d.offer } : {}),
    }),
    all: hash(rest),
  };
}

/** @typedef {{ at?: number, urgent?: string, all?: string }} DigestState the dispatcher's state's `fleet` */

/**
 * Whether a write is due, and why. Pure.
 * @param {DigestState | undefined} state the last write's time and hashes
 * @param {Digest} digest @param {number} now
 * @returns {"urgent" | "changed" | "heartbeat" | null}
 */
export function digestDue(state, digest, now) {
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
 * @param {DigestState | undefined} state @param {number} now
 */
export const digestBuilds = (state, now) => typeof state?.at !== "number" || now - state.at >= URGENT_MS;

/**
 * One tick's digest step: builds the digest only when a write may be due by time, and
 * writes it when one is: on the hub when the store's marker lists `digests`, else through
 * the store, then (MIRROR) on a configured hub too. Returns the lines and the next state (a
 * dry run, a failed write and no write: the state as it was). HUB, ENV and LOG go to
 * putRecord and mirrorRecord (their defaults when absent).
 * @param {{ store: { write: (file: string, edit: (t: string | null) => string | null, message: string,
 *   opts?: { log?: (l: string) => void }) => string | null,
 *   read?: (file: string, opts?: { fetch?: boolean }) => string | null }, project: string,
 *   state?: DigestState, build: () => Digest, now: number, dryRun?: boolean,
 *   hub?: (op: string, args?: any) => any, env?: NodeJS.ProcessEnv, log?: (line: string) => void,
 *   mirror?: boolean }} opts
 * @returns {{ lines: string[], state: DigestState }}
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
}) {
  if (!digestBuilds(state, now)) return { lines: [], state };
  const digest = build();
  const why = digestDue(state, digest, now);
  if (!why) return { lines: [], state };
  const file = statusFileFor(project);
  const text = digestText(digest);
  const what = `${file} (${why}, ${Buffer.byteLength(text)} bytes${digest.cut.length ? `, cut: ${digest.cut.join(", ")}` : ""})`;
  if (dryRun) return { lines: [`fleet: would write ${what}`], state };
  /** @type {boolean} */
  let onHub;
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
 * @param {string} main @param {Record<string, any>} config
 */
export function charterOf(main, config) {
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
 * @param {Record<string, any>} config @param {Record<string, string | undefined>} [env]
 */
export function targetOf(config, env = process.env) {
  const s = inboxStore(config);
  if (!s) return null;
  return { store: storeFor(s.repo, { env }), project: storeNameOf(config) };
}
