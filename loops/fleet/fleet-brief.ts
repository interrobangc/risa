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
// dispatch/drain-core.ts drainDecision on the account a new backlog session here opens on; probeAllowed),
// runs the writer once and writes the record in one store write. The dispatcher never
// calls it.
//
// runClaude: one print run of the Claude CLI (claudeBin, so RISA_CLAUDE_BIN), on
// the account a new backlog session here would open on (claudeChoiceFor, claudeEnv), with
// the prompt on stdin and a 5-minute timeout. Its flags, as the installed CLI's --help
// names them: `-p` (--print: print the reply and exit), `--model sonnet` (its `model`
// option, sonnet by default), `--tools ""` (no
// built-in tools), `--strict-mcp-config` (no MCP servers: none are given) and
// `--no-session-persistence` (no session saved to disk), then `--settings` with what the
// tender drops (host.ts dropsFor: claude.ai connectors, plugins, skills). It runs in the temp folder, so no
// project's CLAUDE.md is read.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { REMOVE } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { span } from "../asks/asks.ts";
import { toolCmd } from "../config/config.ts";
import { drainDecision, drainSettings, planOf, probeAllowed } from "../dispatch/drain-core.ts";
import { describe } from "../roles/door.ts";
import { projectRoles } from "../sessions/session-settings.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { askTextOf } from "./fleet-digest.ts";
import type { Digest } from "./fleet-digest.ts";
import type { Fleet } from "./peers.ts";
import { RANKS_FILE } from "../../backlog/door.ts";
import { machineName } from "../config/machine-name.ts";
import { dropsFor } from "../config/host.ts";
import { claudeAccount, claudeBin, claudeChoiceFor, claudeEnv, claudeHome } from "../providers/door.ts";
import { hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { readUsage, staleMsOf } from "../cost/usage.mjs";

/** The old stored brief's file: now only deleted from the store, once, on a hub write. */
export const BRIEF_FILE = "fleet-brief.json";
/** The records the brief weighs (their files arrive with the ranks and the ledger). */
export { RANKS_FILE };
export const LEDGER_FILE = "fleet-ledger.json";
export const BRIEF_V = 1;
const GETS = describe("fleet-brief", { when: "job" });
/** The writer's model (a print run's default). */
export const MODEL = GETS.model.claude ?? "";
/** The print run's flags on MODEL (the prompt goes on stdin). */
export const CLAUDE_ARGS = [
  "-p",
  "--model",
  MODEL,
  "--tools",
  (GETS.tools.claude?.only ?? []).join(","),
  "--strict-mcp-config",
  "--no-session-persistence",
];
/**
 * The print run's args for a claude with ENV on MODEL: CLAUDE_ARGS (MODEL after
 * `--model`), then the settings that drop the tender's share of Claude Code's unused
 * load (host.ts dropsFor, RISA-1323).
 */
export function writerArgs(env: Record<string, string | undefined>, model = MODEL) {
  const args = CLAUDE_ARGS.map((a, i) => (CLAUDE_ARGS[i - 1] === "--model" ? model : a));
  const { drops: names } = describe("fleet-brief", { when: "job", roles: projectRoles(env) });
  const drops = dropsFor(names, claudeHome(env as NodeJS.ProcessEnv));
  return drops ? [...args, "--settings", JSON.stringify(drops)] : args;
}
/** The print run's timeout. */
export const RUN_TIMEOUT_MS = 5 * 60_000;
/** Each project's item list in the prompt: its first this many. */
export const PROMPT_ITEMS = 40;
/** The prompt's size cap. */
export const PROMPT_MAX_BYTES = 100 * 1024;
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
 * A part of the fleet brief's prompt (loops/fleet/words.md), read when called: VALUES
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
 * The writer's prompt. Pure. Each project's item list is cut to its first 40 titles; past
 * the size cap the item lists go first, then the charters, the previous brief and the
 * records are shortened, and last the whole is cut; a closing note names what was cut.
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
  const build = (lim: (typeof levels)[number], cut: string[]) => {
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
    parts.push(record("ledger", cutText(ledgerText, lim.text)), "");
    const prev = cutText(previous, lim.text);
    parts.push(part("previous", { previous: prev?.trimEnd() ?? "" }, prev === null ? [] : ["given"]), "");
    const listCut = names.filter((n) => (digests[n].items?.list?.length ?? 0) > PROMPT_ITEMS);
    const notes = [
      ...(lim.items !== null && listCut.length
        ? [part("cut-items", { projects: listCut.join(", "), max: PROMPT_ITEMS })]
        : []),
      ...cut,
    ];
    if (notes.length) parts.push(part("cut", { rows: rowsOf(notes) }), "");
    return parts.join("\n");
  };
  const cut: string[] = [];
  let text = "";
  for (const lim of levels) {
    const note = noteOf(lim);
    if (note) cut.push(note);
    text = build(lim, cut);
    if (bytes(text) <= PROMPT_MAX_BYTES) return text;
  }
  const tail = `\n\n${part("cut-tail", { max: PROMPT_MAX_BYTES })}\n`;
  let end = PROMPT_MAX_BYTES - bytes(tail);
  while (bytes(text.slice(0, end)) > PROMPT_MAX_BYTES - bytes(tail)) end -= 1024;
  return `${text.slice(0, end)}${tail}`;
}

/** The usage readings folder, as the tick reads it (dispatch.mjs pathsOf). */
const usageDirFor = (main: string, env: Record<string, string | undefined>) =>
  env.RISA_USAGE_DIR || join(dirname(env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions")), ".usage");

/** The env a claude started for a new backlog session in MAIN gets. */
const writerEnv = (main: string, env: Record<string, string | undefined>) =>
  claudeEnv(env, claudeChoiceFor({ main, role: GETS.as.login, env }));

/** The drain state of the account a new backlog session in MAIN opens on, as the tick reads it. */
export function writerDrain(main: string, env: Record<string, string | undefined>, now: number) {
  const account = claudeAccount(writerEnv(main, env));
  return drainDecision(readUsage(usageDirFor(main, env), { now, env, account }), {
    ...drainSettings(env, planOf(account, env)),
    now,
    staleMs: staleMsOf(env),
  });
}

/**
 * One print run of the Claude CLI on PROMPT, on MODEL (the brief's by default); its reply.
 * Throws an Error naming the failure.
 */
export function runClaude(
  prompt: string,
  {
    env = process.env,
    main,
    model = MODEL,
  }: { env?: Record<string, string | undefined>; main: string; model?: string },
) {
  const run = writerEnv(main, env);
  const r = spawnSync(claudeBin(env), writerArgs(run, model), {
    input: prompt,
    encoding: "utf8",
    env: run,
    cwd: tmpdir(),
    timeout: RUN_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    throw new Error(code === "ETIMEDOUT" ? `timed out after ${span(RUN_TIMEOUT_MS)}` : r.error.message);
  }
  if (r.signal) throw new Error(`${claudeBin(env)} was killed (${r.signal})`);
  if (r.status !== 0) {
    const why = (r.stderr || r.stdout || "").trim().split("\n")[0];
    throw new Error(`${claudeBin(env)} exited ${r.status}${why ? `: ${why}` : ""}`);
  }
  return r.stdout;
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
