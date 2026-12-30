// The fleet brief (RISA-794): a written summary of every project's digest, kept in the
// inbox store as `fleet-brief.json` ({ v: 1, at, machine, model, basis, text }, text the
// Markdown), written only when asked (`risa fleet brief`) and only when something changed.
//
// basisOf (pure): one hash over every digest's material parts (rows, lanes, the next pick,
// asks, the items' ids, statuses and waits, the charter, the release, paused and drain; never `at`
// or `usage`) and the raw text of `fleet-ranks.json` and `fleet-ledger.json` when the store
// has them. briefDue (pure): "none" (no brief yet), "changed" (its basis differs),
// "forced" (--force), or null. briefPrompt (pure): the prompt, its sections and rules
// spelled out, each project's item list cut to 40 titles and the whole to about 100 KB
// (item lists first), saying what it cut.
//
// writeBrief: reads the stored brief and the two records from the store's last fetched
// copy, decides, refuses while this account's drain state is limited (the tick's reading:
// scheduling's drainDecision on the account a new backlog session here opens on; probeAllowed),
// runs the writer once and writes the record in one store write. The dispatcher never
// calls it.
// The run itself is the one-shot writer's (fleet-writer.ts). The stored record has a folder here, not an owner.
import { createHash } from "node:crypto";
import { RANKS_FILE } from "../../backlog/door.ts";
import { toolCmd } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import { askTextOf } from "../fleet/door.ts";
import type { Digest } from "../fleet/door.ts";
import { LEDGER_FILE, RecordError, parseLedger, probeAllowed } from "../scheduling/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { span } from "../shared/span.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { REMOVE } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import type { Fleet } from "./fleet-view.ts";
import { MODEL, writerDrain } from "./fleet-writer.ts";

/** The records the brief weighs (their files arrive with the ranks and the ledger). */
export { LEDGER_FILE, RANKS_FILE };
/** The old stored brief's file: now only deleted from the store, once, on a hub write. */
export const BRIEF_FILE = "fleet-brief.json";

export const BRIEF_V = 1;

/** Each project's item list in the prompt: its first this many. */
export const PROMPT_ITEMS = 40;

/** The prompt's size cap. */
export const PROMPT_MAX_BYTES = 100 * 1024;

/** The ledger's share of it: the newest entries that fit in this many bytes. */
export const LEDGER_MAX_BYTES = 24_000;

/** A digest older than this is stale (the fleet view's line). */
const STALE_MS = 45 * 60_000;

export class BriefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BriefError";
  }
}

export type Brief = { v: 1; at: string; machine: string; model: string; basis: string; text: string };

/**
 * The stored brief from its file's text; null for an absent file. Throws a BriefError for
 * a file that isn't one JSON object, or carries another `v`.
 */
export function parseBrief(text: string | null): Brief | null {
  if (text === null || text === undefined) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new BriefError(`${BRIEF_FILE}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new BriefError(`${BRIEF_FILE}: must hold one JSON object`);
  if (raw.v !== BRIEF_V)
    throw new BriefError(
      `${BRIEF_FILE}: version ${JSON.stringify(raw.v)}, and this release reads v: ${BRIEF_V}`,
    );
  if (typeof raw.text !== "string" || typeof raw.basis !== "string")
    throw new BriefError(`${BRIEF_FILE}: has no text or basis`);
  return raw;
}

/** The hub record's kind and key for the brief (a hub-configured machine). */
export const BRIEF_KIND = "fleet-brief";

export const BRIEF_KEY = "fleet";

/** Whether a hub is configured here (machine.ts hubUrlOf: RISA_HUB_URL, else `hub.url`). */
function hubConfigured(env: Record<string, string | undefined>) {
  const e = env as NodeJS.ProcessEnv;
  return Boolean(hubUrlOf(loadMachineConfig({ env: e }), e));
}

/** The stored brief's file text. Pure. */
export const renderBrief = (brief: Brief) => `${JSON.stringify(brief, null, 2)}\n`;

/** A digest's material parts: everything the brief weighs but `at`, `usage` and who wrote it. */
const material = (d: Digest) => ({
  project: d.project,
  release: d.release ?? null,
  paused: d.dispatcher?.paused ?? null,
  drain: d.dispatcher?.drain ?? null,
  rows: d.rows ?? [],
  lanes: d.lanes ?? null,
  next: d.next ?? null,
  asks: d.asks ?? [],
  items: {
    counts: d.items?.counts ?? {},
    // A blocked row keeps its wait (RISA-1268); a row with none hashes as before.
    list: (d.items?.list ?? []).map((i) => ({
      id: i.id,
      status: i.status,
      ...(i.waits ? { waits: i.waits } : {}),
    })),
  },
  charter: d.charter ?? null,
});

/**
 * The brief's basis: one hash over the digests' material parts (in project order) and the
 * two records' raw text. Pure. DIGESTS: by project.
 */
export function basisOf(
  digests: Record<string, Digest>,
  { ranksText = null, ledgerText = null }: { ranksText?: string | null; ledgerText?: string | null } = {},
) {
  const projects = Object.keys(digests)
    .sort()
    .map((name) => [name, material(digests[name])]);
  return createHash("sha256")
    .update(JSON.stringify({ projects, ranks: ranksText ?? null, ledger: ledgerText ?? null }))
    .digest("hex");
}

/** Whether a brief is due, and why. Pure. */
export function briefDue(
  stored: Brief | null,
  basis: string,
  { force = false }: { force?: boolean } = {},
): "none" | "changed" | "forced" | null {
  if (!stored) return "none";
  if (force) return "forced";
  if (stored.basis !== basis) return "changed";
  return null;
}

const bytes = (s: string) => Buffer.byteLength(s);

/**
 * A part of the fleet brief's prompt (loops/commands/words.md), read when called: VALUES
 * filled in, the sections named in ON printed.
 */
const part = (name: string, values: Record<string, string | number> = {}, on: string[] = []) =>
  fragmentText(name, wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map(Object.entries(values).map(([k, v]) => [k, String(v)])),
    on: new Set(on),
  });

/** Rows of a list, one `row` part each. */
const rowsOf = (rows: string[]) => rows.map((row) => part("row", { row })).join("\n");

/** What the writer is asked for, in order: the sections and the rules. */
const instructions = (cmd: string) => part("instructions", { cmd });

/** Each digest for the prompt, its item list cut to LIMIT (null: none) and its charter to CHARTER. */
const digestFor = (d: Digest, now: number, lim: { items: number | null; charter: number | null }) => {
  const at = Date.parse(d.at ?? "");
  const age = Number.isFinite(at) ? now - at : null;
  const list = d.items?.list ?? [];
  const shown = lim.items === null ? [] : list.slice(0, lim.items);
  const charter =
    d.charter && lim.charter !== null && d.charter.text.length > lim.charter
      ? { text: `${d.charter.text.slice(0, lim.charter)}…`, cut: true }
      : d.charter;
  return {
    ...d,
    age: age === null ? part("age-unknown") : span(age),
    stale: age === null || age > STALE_MS,
    asks: (d.asks ?? []).map((a) => (a.textCut ? { ...a, text: askTextOf(a, d.machine) } : a)),
    items: {
      counts: d.items?.counts ?? {},
      list: shown,
      ...(shown.length < list.length
        ? { shown: part("shown", { shown: shown.length, all: list.length }) }
        : {}),
    },
    charter,
  };
};

const cutText = (t: string | null, n: number | null) =>
  t === null || n === null || t.length <= n ? t : part("cut-text", { text: t.slice(0, n) });

/**
 * The ledger for the prompt: the entries still in force, newest first, whole ones, its JSON up to MAX bytes in all, and
 * how many older ones were left out. The file lists the oldest first, so cutting its text kept only those (RISA-5884).
 * A newest entry too long for MAX by itself has its words cut, marked `cut`. A text that is no ledger is given as it
 * is, cut.
 */
function ledgerFor(text: string | null, max: number): { json: string | null; left: number } {
  if (text === null) return { json: null, left: 0 };
  let live;
  try {
    live = parseLedger(text)
      .prefs.filter((p) => !p.droppedAt)
      .reverse();
  } catch (e) {
    if (!(e instanceof RecordError)) throw e;
    return { json: cutText(text, max), left: 0 };
  }
  const [open, between, close] = ['{"prefs":[', ",\n", "]}"];
  const rows: string[] = [];
  let room = max - bytes(open + close);
  for (const { id, scope, at, text: words } of live) {
    let row = JSON.stringify({ id, scope, at, text: words });
    for (let keep = words.length; !rows.length && keep && bytes(row) > room;) {
      keep = Math.floor(keep * 0.9);
      row = JSON.stringify({ id, scope, at, text: `${words.slice(0, keep)}…`, cut: true });
    }
    const size = bytes(row) + (rows.length ? bytes(between) : 0);
    if (size > room) break;
    room -= size;
    rows.push(row);
  }
  return { json: `${open}${rows.join(between)}${close}`, left: live.length - rows.length };
}

/**
 * The writer's prompt. Pure. Each project's item list is cut to its first 40 titles; past
 * the size cap the item lists go first, then the charters, the previous brief and the
 * records are shortened, and last what comes before the ledger is cut; a closing note names what was cut.
 */
export function briefPrompt({
  digests,
  ranksText = null,
  ledgerText = null,
  previous = null,
  now,
  outside = [],
  problems = [],
}: {
  digests: Record<string, Digest>;
  ranksText?: string | null;
  ledgerText?: string | null;
  previous?: string | null;
  now: number;
  outside?: string[];
  problems?: string[];
}) {
  const names = Object.keys(digests).sort();
  const cmd = toolCmd.prd;
  /** The levels, mildest first: each one a cut and its note's part. */
  const levels = [
    { items: PROMPT_ITEMS, charter: null, text: null, note: null },
    { items: null, charter: null, text: null, note: "cut-lists" },
    { items: null, charter: 1000, text: null, note: "cut-charters" },
    { items: null, charter: 1000, text: 8000, note: "cut-texts" },
  ];
  /** A level's note: its part, with the characters it keeps. */
  const noteOf = (lim: (typeof levels)[number]) =>
    lim.note &&
    part(lim.note, {
      chars: (lim.note === "cut-texts" ? lim.text : lim.charter)?.toLocaleString("en-US") ?? "",
    });
  /** The prompt at LIM as what comes before the ledger, and the ledger with what follows it. */
  const build = (lim: (typeof levels)[number], cut: string[]): [string, string] => {
    const parts = [instructions(cmd), "", part("data", { now: new Date(now).toISOString() }), ""];
    for (const n of names) {
      const d = digestFor(digests[n], now, lim);
      parts.push(part("project", { name: n, age: d.age }, d.stale ? ["stale"] : []), "");
      parts.push(part("json", { json: JSON.stringify(d, null, 2) }), "");
    }
    if (!names.length) parts.push(part("no-digests"), "");
    parts.push(
      part("outside", { repos: outside.join(", "), rows: rowsOf(problems) }, [
        ...(outside.length ? ["outside"] : []),
        ...(problems.length ? ["problems"] : []),
      ]),
      "",
    );
    /** A record's part: given when TEXT is, its JSON trimmed. */
    const record = (name: string, text: string | null) =>
      part(name, { json: text?.trimEnd() ?? "" }, text === null ? [] : ["given"]);
    parts.push(record("ranks", cutText(ranksText, lim.text)), "");
    const ledger = ledgerFor(ledgerText, Math.min(lim.text ?? LEDGER_MAX_BYTES, LEDGER_MAX_BYTES));
    const before = parts.splice(0);
    parts.push(record("ledger", ledger.json), "");
    const prev = cutText(previous, lim.text);
    parts.push(part("previous", { previous: prev?.trimEnd() ?? "" }, prev === null ? [] : ["given"]), "");
    const listCut = names.filter((n) => (digests[n].items?.list?.length ?? 0) > PROMPT_ITEMS);
    const notes = [
      ...(lim.items !== null && listCut.length
        ? [part("cut-items", { projects: listCut.join(", "), max: PROMPT_ITEMS })]
        : []),
      ...(ledger.left ? [part("cut-ledger", { left: ledger.left })] : []),
      ...cut,
    ];
    if (notes.length) parts.push(part("cut", { rows: rowsOf(notes) }), "");
    return [before.join("\n"), parts.join("\n")];
  };
  const cut: string[] = [];
  let [head, rest] = ["", ""];
  for (const lim of levels) {
    const note = noteOf(lim);
    if (note) cut.push(note);
    [head, rest] = build(lim, cut);
    if (bytes(`${head}\n${rest}`) <= PROMPT_MAX_BYTES) return `${head}\n${rest}`;
  }
  // The projects' part ends early: the ledger and what follows are short by now, and stay whole.
  const tail = `\n\n${part("cut-tail")}\n\n`;
  const room = PROMPT_MAX_BYTES - bytes(tail + rest);
  let end = Math.min(head.length, room);
  while (end > 0 && bytes(head.slice(0, end)) > room) end -= 1024;
  return `${head.slice(0, Math.max(end, 0))}${tail}${rest}`;
}

/**
 * The brief: written now when one is due, else the stored one. Returns its text (null: none),
 * whether it wrote, the leading line, and ok (false: a failure; the text is the stored one).
 * drain: the account's drain state (by default writerDrain's).
 */
export function writeBrief({
  fleet,
  main,
  env = process.env,
  now = Date.now(),
  force = false,
  run,
  drain,
}: {
  fleet: Fleet;
  main: string;
  env?: Record<string, string | undefined>;
  now?: number;
  force?: boolean;
  run: (prompt: string) => string;
  drain?: { state: string; why: string };
}): { text: string | null; wrote: boolean; ok: boolean; line: string } {
  if (!fleet.store) throw new BriefError("no inbox store");
  const store = storeFor(fleet.store, { env });
  const notes: string[] = [];
  let stored: Brief | null = null;
  const onHub = hubConfigured(env);
  try {
    // On the hub the brief is a record (a down hub throws); parseBrief's checks apply to it.
    stored = onHub
      ? parseBrief(
          ((r) => (r ? JSON.stringify(r.record) : null))(
            listHubRecords({ kind: BRIEF_KIND, env: env as NodeJS.ProcessEnv }).find(
              (r) => r.key === BRIEF_KEY,
            ),
          ),
        )
      : parseBrief(store.read(BRIEF_FILE, { fetch: false }));
  } catch (e) {
    if (!(e instanceof BriefError)) throw e;
    notes.push(`the stored brief doesn't read (${e.message})`);
  }
  const ranksText = store.read(RANKS_FILE, { fetch: false });
  const ledgerText = store.read(LEDGER_FILE, { fetch: false });
  const basis = basisOf(fleet.projects, { ranksText, ledgerText });
  const due = briefDue(stored, basis, { force });
  const when = (b: Brief) => {
    const t = Date.parse(b.at);
    return `${Number.isFinite(t) ? `${span(Math.max(0, now - t))} ago` : "at an unknown time"} on ${b.machine || "an unknown machine"}`;
  };
  if (!due && stored)
    return {
      text: stored.text,
      wrote: false,
      ok: true,
      line: `brief written ${when(stored)} (${stored.at}); nothing has changed since`,
    };
  const fail = (why: string) => ({
    text: stored?.text ?? null,
    wrote: false,
    ok: false,
    line: `brief not written: ${why}; ${stored ? `the brief below is out of date (written ${when(stored)})` : "no brief is stored yet"}`,
  });
  const d = drain ?? writerDrain(main, env, now);
  if (!probeAllowed(d as any))
    return fail(`usage is limited (${d.why}), and nothing runs a claude while it is`);
  const prompt = briefPrompt({
    digests: fleet.projects,
    ranksText,
    ledgerText,
    previous: stored?.text ?? null,
    now,
    outside: fleet.outside,
    problems: fleet.problems,
  });
  let text;
  try {
    text = run(prompt);
  } catch (e) {
    return fail(`the writer failed (${e instanceof Error ? e.message : e})`);
  }
  if (typeof text !== "string" || !text.trim()) return fail("the writer returned nothing");
  text = `${text.trim()}\n`;
  const machine = machineName(env);
  const at = new Date(now).toISOString();
  const record: Brief = { v: BRIEF_V, at, machine, model: MODEL, basis, text };
  // On the hub a down hub throws (putHubRecord's HubDown), never a file fallback.
  if (onHub) putHubRecord({ kind: BRIEF_KIND, key: BRIEF_KEY, record, at, env: env as NodeJS.ProcessEnv });
  try {
    if (onHub) {
      // The store's old brief file goes once, with the first hub write; a failure waits for the next.
      try {
        if (store.read(BRIEF_FILE, { fetch: false }) !== null)
          store.writeFiles(
            [BRIEF_FILE],
            () => ({ [BRIEF_FILE]: REMOVE }),
            "fleet: the brief moved to the hub",
            { log: () => {} },
          );
      } catch (e) {
        notes.push(`the old brief file stays in the store (${e instanceof Error ? e.message : e})`);
      }
    } else
      store.write(BRIEF_FILE, () => renderBrief(record), `fleet: the brief (${due})`, {
        log: () => {},
      });
  } catch (e) {
    return {
      text,
      wrote: false,
      ok: false,
      line: `brief written now but not stored (${e instanceof Error ? e.message : e}); the next run writes it again`,
    };
  }
  const why = { none: "no brief yet", changed: "the fleet changed since the last", forced: "--force" }[due!];
  return {
    text,
    wrote: true,
    ok: true,
    line: `brief written now on ${machine} (${why}${notes.length ? `; ${notes.join("; ")}` : ""})`,
  };
}
