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
// dispatch/drain-core.mjs drainDecision on the account a new backlog session here opens on; probeAllowed),
// runs the writer once and writes the record in one store write. The dispatcher never
// calls it.
//
// runClaude: one print run of the Claude CLI (host.mjs claudeBin, so RISA_CLAUDE_BIN), on
// the account a new backlog session here would open on (claudeChoiceFor, claudeEnv), with
// the prompt on stdin and a 5-minute timeout. Its flags, as the installed CLI's --help
// names them: `-p` (--print: print the reply and exit), `--model opus` (its `model`
// option, opus by default), `--tools ""` (no
// built-in tools), `--strict-mcp-config` (no MCP servers: none are given) and
// `--no-session-persistence` (no session saved to disk), then `--settings` with what the
// tender drops (host.mjs dropsFor: claude.ai connectors, plugins, skills). It runs in the temp folder, so no
// project's CLAUDE.md is read.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { span } from "../asks/asks.mjs";
import { toolCmd } from "../config/config.mjs";
import { drainDecision, drainSettings, planOf, probeAllowed } from "../dispatch/drain-core.mjs";
import { askTextOf } from "./fleet-digest.mjs";
import { machineName } from "./home.mjs";
import { claudeAccount, claudeBin, claudeChoiceFor, claudeEnv, dropsFor } from "../config/host.mjs";
import { readUsage, staleMsOf } from "../cost/usage.mjs";

/** The stored brief's file. */
export const BRIEF_FILE = "fleet-brief.json";
/** The records the brief weighs (their files arrive with the ranks and the ledger). */
export const RANKS_FILE = "fleet-ranks.json";
export const LEDGER_FILE = "fleet-ledger.json";
export const BRIEF_V = 1;
/** The writer's model (a print run's default). */
export const MODEL = "opus";
/** The print run's flags on MODEL (the prompt goes on stdin). */
export const CLAUDE_ARGS = [
  "-p",
  "--model",
  MODEL,
  "--tools",
  "",
  "--strict-mcp-config",
  "--no-session-persistence",
];
/**
 * The print run's args for a claude with ENV on MODEL: CLAUDE_ARGS (MODEL after
 * `--model`), then the settings that drop the tender's share of Claude Code's unused
 * load (host.mjs dropsFor, RISA-1323).
 * @param {Record<string, string | undefined>} env
 */
export function writerArgs(env, model = MODEL) {
  const args = CLAUDE_ARGS.map((a, i) => (CLAUDE_ARGS[i - 1] === "--model" ? model : a));
  const drops = dropsFor("tender", { env });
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
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "BriefError";
  }
}

/**
 * @typedef {{ v: 1, at: string, machine: string, model: string, basis: string, text: string }} Brief
 * @typedef {import("./fleet-digest.mjs").Digest} Digest
 */

/**
 * The stored brief from its file's text; null for an absent file. Throws a BriefError for
 * a file that isn't one JSON object, or carries another `v`.
 * @param {string | null} text
 * @returns {Brief | null}
 */
export function parseBrief(text) {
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

/** The stored brief's file text. Pure. @param {Brief} brief */
export const renderBrief = (brief) => `${JSON.stringify(brief, null, 2)}\n`;

/** A digest's material parts: everything the brief weighs but `at`, `usage` and who wrote it. */
const material = (/** @type {Digest} */ d) => ({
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
 * two records' raw text. Pure.
 * @param {Record<string, Digest>} digests by project
 * @param {{ ranksText?: string | null, ledgerText?: string | null }} [records]
 */
export function basisOf(digests, { ranksText = null, ledgerText = null } = {}) {
  const projects = Object.keys(digests)
    .sort()
    .map((name) => [name, material(digests[name])]);
  return createHash("sha256")
    .update(JSON.stringify({ projects, ranks: ranksText ?? null, ledger: ledgerText ?? null }))
    .digest("hex");
}

/**
 * Whether a brief is due, and why. Pure.
 * @param {Brief | null} stored @param {string} basis @param {{ force?: boolean }} [opts]
 * @returns {"none" | "changed" | "forced" | null}
 */
export function briefDue(stored, basis, { force = false } = {}) {
  if (!stored) return "none";
  if (force) return "forced";
  if (stored.basis !== basis) return "changed";
  return null;
}

const bytes = (/** @type {string} */ s) => Buffer.byteLength(s);

/** What the writer is asked for, in order: the sections and the rules. */
const instructions = (
  /** @type {string} */ cmd,
) => `You write the fleet brief: one Markdown summary of every project in the fleet, for the user, who
runs Claude sessions across these projects and machines. The data below is each project's digest
(what its dispatcher last wrote to the inbox store), the ranks and the ledger when there are any,
and the previous brief. Write the brief and nothing else: no preamble, no closing remarks.

Write it in these five sections, in this order, under these headings, in under about 80 lines:

## Needs you
Every ask waiting on the user across the fleet (an ask with no answer), the blocking ones first
(a question before a report). For each: the project and its id, what is asked, its
options (numbered), the recommendation, the facts from the digests that bear on it, and its
answer line: \`${cmd} fleet answer <project> <ask id> <option number>\` (a report:
\`${cmd} fleet answer <project> <ask id> --done\`).

## Decided for you
Asks that took their default or a triager settled (an answer marked defaulted or settled), and the model ranks (a rank whose
source is opus or fable), each with its why.

## Changed
What shipped, started, stopped or got stuck since the previous brief, read against its text.
With no previous brief, say this is the first one and summarise where each project stands.

## Next and why
What each project would run next (its next pick) and why, and what you would change across
projects, weighing the charters, the usage and the ledger, naming the ledger entries you lean on.

## Not reporting
Stale digests (marked stale below: no digest for over 45 minutes; their dispatcher may be down),
projects outside the fleet, and digests that couldn't be read.

Rules:
- Write for a reader who has seen none of the data: name each project and topic, and say what a
  state or flag means when it isn't plain.
- When a section has nothing in it, say so in one line; never leave one out.
- Propose in prose only. You set no rank and answer no ask; the user decides.
- Use only the facts below. When a digest is stale, say so wherever you lean on it.`;

/** Each digest for the prompt, its item list cut to LIMIT (null: none) and its charter to CHARTER. */
const digestFor = (
  /** @type {Digest} */ d,
  /** @type {number} */ now,
  /** @type {{ items: number | null, charter: number | null }} */ lim,
) => {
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
    age: age === null ? "unknown" : span(age),
    stale: age === null || age > STALE_MS,
    asks: (d.asks ?? []).map((a) => (a.textCut ? { ...a, text: askTextOf(a, d.machine) } : a)),
    items: {
      counts: d.items?.counts ?? {},
      list: shown,
      ...(shown.length < list.length ? { shown: `the first ${shown.length} of ${list.length}` } : {}),
    },
    charter,
  };
};

const cutText = (/** @type {string | null} */ t, /** @type {number | null} */ n) =>
  t === null || n === null || t.length <= n ? t : `${t.slice(0, n)}… (cut)`;

/**
 * The writer's prompt. Pure. Each project's item list is cut to its first 40 titles; past
 * the size cap the item lists go first, then the charters, the previous brief and the
 * records are shortened, and last the whole is cut; a closing note names what was cut.
 * @param {{ digests: Record<string, Digest>, ranksText?: string | null, ledgerText?: string | null,
 *   previous?: string | null, now: number, outside?: string[], problems?: string[] }} input
 */
export function briefPrompt({
  digests,
  ranksText = null,
  ledgerText = null,
  previous = null,
  now,
  outside = [],
  problems = [],
}) {
  const names = Object.keys(digests).sort();
  const cmd = toolCmd.prd;
  /** The levels, mildest first: each one a cut and its note. */
  const levels = [
    { items: PROMPT_ITEMS, charter: null, text: null, note: null },
    { items: null, charter: null, text: null, note: "every project's item list (the counts stay)" },
    { items: null, charter: 1000, text: null, note: "the charters, to 1,000 characters each" },
    {
      items: null,
      charter: 1000,
      text: 8000,
      note: "the previous brief and the ranks and ledger texts, to 8,000 characters each",
    },
  ];
  const build = (/** @type {typeof levels[number]} */ lim, /** @type {string[]} */ cut) => {
    const parts = [instructions(cmd), "", `# The data (now: ${new Date(now).toISOString()})`, ""];
    for (const n of names) {
      const d = digestFor(digests[n], now, lim);
      parts.push(`## Project ${n}${d.stale ? ` (stale: no digest for ${d.age})` : ""}`, "");
      parts.push("```json", JSON.stringify(d, null, 2), "```", "");
    }
    if (!names.length) parts.push("No project has written a digest.", "");
    parts.push(
      "## Outside the fleet",
      "",
      outside.length ? `Repos with no inbox store: ${outside.join(", ")}.` : "None.",
      ...(problems.length ? ["", "Digests that couldn't be read:", ...problems.map((p) => `- ${p}`)] : []),
      "",
    );
    const ranks = cutText(ranksText, lim.text);
    const ledger = cutText(ledgerText, lim.text);
    parts.push(
      "## The ranks",
      "",
      ranks === null ? "None." : ["```json", ranks.trimEnd(), "```"].join("\n"),
      "",
    );
    parts.push(
      "## The ledger (the user's stated preferences)",
      "",
      ledger === null ? "None." : ["```json", ledger.trimEnd(), "```"].join("\n"),
      "",
    );
    const prev = cutText(previous, lim.text);
    parts.push(
      "## The previous brief",
      "",
      prev === null ? "None: this is the first brief." : prev.trimEnd(),
      "",
    );
    const listCut = names.filter((n) => (digests[n].items?.list?.length ?? 0) > PROMPT_ITEMS);
    const notes = [
      ...(lim.items !== null && listCut.length
        ? [`the item lists of ${listCut.join(", ")}, to their first ${PROMPT_ITEMS} titles`]
        : []),
      ...cut,
    ];
    if (notes.length) parts.push("## Cut to fit", "", ...notes.map((c) => `- ${c}`), "");
    return parts.join("\n");
  };
  /** @type {string[]} */
  const cut = [];
  let text = "";
  for (const lim of levels) {
    if (lim.note) cut.push(lim.note);
    text = build(lim, cut);
    if (bytes(text) <= PROMPT_MAX_BYTES) return text;
  }
  const tail = `\n\n## Cut to fit\n\n- the data past ${PROMPT_MAX_BYTES} bytes: the prompt ends here\n`;
  let end = PROMPT_MAX_BYTES - bytes(tail);
  while (bytes(text.slice(0, end)) > PROMPT_MAX_BYTES - bytes(tail)) end -= 1024;
  return `${text.slice(0, end)}${tail}`;
}

/** The usage readings folder, as the tick reads it (dispatch.mjs pathsOf). */
const usageDirFor = (/** @type {string} */ main, /** @type {Record<string, string | undefined>} */ env) =>
  env.RISA_USAGE_DIR || join(dirname(env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions")), ".usage");

/** The env a claude started for a new backlog session in MAIN gets. */
const writerEnv = (/** @type {string} */ main, /** @type {Record<string, string | undefined>} */ env) =>
  claudeEnv(env, claudeChoiceFor({ main, role: "backlog", env }));

/**
 * The drain state of the account a new backlog session in MAIN opens on, as the tick reads it.
 * @param {string} main @param {Record<string, string | undefined>} env @param {number} now
 */
export function writerDrain(main, env, now) {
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
 * @param {string} prompt
 * @param {{ env?: Record<string, string | undefined>, main: string, model?: string }} opts
 */
export function runClaude(prompt, { env = process.env, main, model = MODEL }) {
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
    const code = /** @type {NodeJS.ErrnoException} */ (r.error).code;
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
 * @param {{ fleet: import("./fleet.mjs").Fleet, main: string, env?: Record<string, string | undefined>,
 *   now?: number, force?: boolean, run: (prompt: string) => string,
 *   drain?: { state: string, why: string } }} opts drain: the account's drain state (by
 *   default writerDrain's)
 * @returns {{ text: string | null, wrote: boolean, ok: boolean, line: string }}
 */
export function writeBrief({ fleet, main, env = process.env, now = Date.now(), force = false, run, drain }) {
  if (!fleet.store) throw new BriefError("no inbox store");
  const store = storeFor(fleet.store, { env });
  /** @type {string[]} */
  const notes = [];
  /** @type {Brief | null} */
  let stored = null;
  try {
    stored = parseBrief(store.read(BRIEF_FILE, { fetch: false }));
  } catch (e) {
    if (!(e instanceof BriefError)) throw e;
    notes.push(`the stored brief doesn't read (${e.message})`);
  }
  const ranksText = store.read(RANKS_FILE, { fetch: false });
  const ledgerText = store.read(LEDGER_FILE, { fetch: false });
  const basis = basisOf(fleet.projects, { ranksText, ledgerText });
  const due = briefDue(stored, basis, { force });
  const when = (/** @type {Brief} */ b) => {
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
  const fail = (/** @type {string} */ why) => ({
    text: stored?.text ?? null,
    wrote: false,
    ok: false,
    line: `brief not written: ${why}; ${stored ? `the brief below is out of date (written ${when(stored)})` : "no brief is stored yet"}`,
  });
  const d = drain ?? writerDrain(main, env, now);
  if (!probeAllowed(/** @type {any} */ (d)))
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
  try {
    store.write(
      BRIEF_FILE,
      () => renderBrief({ v: BRIEF_V, at, machine, model: MODEL, basis, text }),
      `fleet: the brief (${due})`,
      {
        log: () => {},
      },
    );
  } catch (e) {
    return {
      text,
      wrote: false,
      ok: false,
      line: `brief written now but not stored (${e instanceof Error ? e.message : e}); the next run writes it again`,
    };
  }
  const why = { none: "no brief yet", changed: "the fleet changed since the last", forced: "--force" }[due];
  return {
    text,
    wrote: true,
    ok: true,
    line: `brief written now on ${machine} (${why}${notes.length ? `; ${notes.join("; ")}` : ""})`,
  };
}
