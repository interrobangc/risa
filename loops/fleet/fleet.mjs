#!/usr/bin/env node
// risa fleet (RISA-794): every project's state from the inbox store's digests
// (`<project>.status.json`, written by each project's home dispatcher: fleet-digest.mjs),
// from any configured repo on any machine.
//
// fleetOf gathers: the store (this checkout's `inbox` repo, else findStoreRepo, as the
// message command's gather finds it), every status file read through parseDigest, a
// line per file that doesn't read, and the machine config's repos with no inbox store.
// formatFleet (pure) renders it: one block per project in name order, a digest older
// than 45 minutes marked stale, the unreadable files, and one closing line for the repos
// outside the fleet.
//
// The command line is this module's: prd.sh's `fleet)` passes --main (the main
// checkout) and the arguments. Its verbs are VERBS' entries and its usage is USAGE;
// later steps add a verb and its lines there. `brief`: the fleet brief (fleet-brief.mjs).
// `answer`: an answer to a project's ask, through the store (fleet-asks.mjs); the view
// shows each one not yet applied and each refused one under its project. `rank`,
// `ranks`, `prefer`, `prefs`: the records (fleet-records.mjs), each write one store write;
// the view shows each project's ranks beside its rows and a **Decided for you** section.
// `budget`: the account budgets (fleet-budget.mjs), each write one store write; the view
// shows each project's account budget line, and model-set budgets under Decided for you.
// `prompt-lines`: the backlog prompt's fleet block (promptLines), from the store's last
// fetched copy only; any failure prints nothing and exits 0, so a render never breaks.
// `ready`: each repo's readiness on this machine (dispatch/ready.mjs). `machines`: each machine's
// record (fleet-machine.mjs), one past its 60 minutes marked stale, and `machines drop`
// (with `digest drop`) deletes one hub row by name, refusing a kind not on the hub, a hub
// that can't serve, no such row and one written inside its stale limit; `claims`: the claims
// (fleet-claims.mjs), a stale one marked, and `claims drop` (one store write); once the
// claims live on the hub (live-backend.mjs), both go to the hub, the view falling back to
// the dispatcher's cached list (its age said) when the hub can't serve. `queue`: the
// offered starts across projects in placement's order, each with this machine's verdict
// (fleet-queue.mjs), from the store's last fetched copy. Once the marker lists `digests`
// (fleet-state-2-2), the view, the brief and `answer` read the digests from the hub
// (hub-records.mjs listRecords), a status file left in the store ignored; a hub that can't
// serve them is one line, exit 1 (FleetError), and so is any other HubDown or HubOld the
// command meets (the queue's reads). Once it lists `answers`, the view lists the answers
// from the hub (answers.list) and `answer` files one there (answers.add) after addAnswer's
// checks against the digest and the hub's list; a hub that can't serve them is one line
// saying nothing was filed, exit 1, and a hub's refusal (AnswerRefused) is the refusal.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { StoreError, findStoreRepo, storeFor, storeProjects } from "../../backlog/inbox-store.mjs";
import { span } from "../asks/asks.mjs";
import {
  CONFIG_NAME,
  ConfigError,
  configIn,
  inboxStore,
  loadConfig,
  toolCmd,
  toolCommands,
} from "../config/config.mjs";
import {
  FleetError as AnswerError,
  KEEP_MS,
  addAnswer,
  answersFileFor,
  byHere,
  byText,
  onHubAnswers,
  parseAnswers,
  renderAnswers,
  resolveReply,
} from "./fleet-asks.mjs";
import { runClaude, writeBrief } from "./fleet-brief.mjs";
import {
  BUDGET_FILE,
  accountsOf,
  budgetHead,
  dropBudget,
  modelBudgets,
  parseBudgets,
  renderBudgets,
  setBudget,
  sharesOf,
  sharesText,
} from "./fleet-budget.mjs";
import {
  CLAIMS_FILE,
  ClaimsError,
  claimName,
  dropIn,
  parseClaims,
  stale as staleClaim,
} from "./fleet-claims.mjs";
import {
  DigestError,
  STATUS_SUFFIX,
  askTextOf,
  digestsFromRows,
  parseDigest,
  statusFileFor,
} from "./fleet-digest.mjs";
import {
  LEDGER_FILE,
  RANKS_FILE,
  FleetError as RecordError,
  addPref,
  checkTarget,
  closedIn,
  decidedForYou,
  dropPref,
  dropRank,
  parseLedger,
  parseRanks,
  placeOf,
  ranksFor,
  renderLedger,
  renderRanks,
  setRank,
  settingsOf,
} from "./fleet-records.mjs";
import {
  MACHINE_SUFFIX,
  STALE_MS as MACHINE_STALE_MS,
  MachineRecordError,
  machineFileFor,
  parseMachineRecord,
} from "./fleet-machine.mjs";
import { machineName } from "./home.mjs";
import { DIGEST_STALE_MS, formatQueue, queueNow, verdictsHere } from "./fleet-queue.mjs";
import { isMain } from "../shared/is-main.mjs";
import { HubDown, HubOld } from "../store/hub-db.mjs";
import { dropRecord, listRecords } from "../store/hub-records.mjs";
import { CLAIMS_CACHE, cacheDir, defaultHub, liveBackend, saveClaims } from "../store/live-backend.mjs";
import { MachineConfigError, loadMachineConfig } from "../config/machine.mjs";
import { readyCli } from "../dispatch/ready.mjs";
import { storeNameOf } from "./peers.mjs";
import { checkFable, getRecord } from "../asks/skeptics.mjs";

/** A digest older than this is marked stale (and left out of the queue). */
export const STALE_MS = DIGEST_STALE_MS;
/** A status file's suffix: `<project>.status.json` (fleet-digest.mjs). */
export { STATUS_SUFFIX };
/** The records' files, read into the fleet when the store has them. */
const RECORD_FILES = [RANKS_FILE, LEDGER_FILE, BUDGET_FILE];
/** An answers file's suffix: `<project>.answers.json` (fleet-asks.mjs). */
export const ANSWERS_SUFFIX = ".answers.json";

/** The family's usage; a later step adds its lines. */
export const USAGE = `usage: risa fleet [--json] [--no-fetch] [<project>]
  fleet [--json] [--no-fetch]   every project's digest from the inbox store: machine, account, release,
                                the digest's age (stale past 45 minutes), lanes, usage and drain, open rows,
                                the next pick, the asks waiting on the user (each with its id), item counts
                                and whether it has a charter; the repos with no inbox store in one line
  fleet <project>               that project's block, with its charter's text and its item list
  fleet brief [--force] [--no-fetch]
                                the fleet brief (written by Opus from the digests, the ranks and the
                                ledger): written first when none is stored or something changed since
                                (--force: write one anyway), else the stored one; refused while this
                                account's usage is limited
  fleet answer <project> <ask id> <option number or text…>
  fleet answer <project> <ask id> --done
                                answer (or, --done, dismiss) a project's ask from here: one entry in the
                                store, applied by its home dispatcher within about a tick; refused when
                                the digest lists no such ask, shows it answered or defaulted, for a reply
                                to a report, or while another entry for it waits
  fleet rank <project>[/<topic>] [--order <n>] [--hold | --no-hold] [--lanes <n>] --why "<text>"
             --source user|opus|fable [--hard <id>] [--cites <pref id>]
                                set a rank (one row per project and topic; a set replaces it): order
                                and hold on a topic row, lanes (0-19) and hold on a project row; refused
                                for a project or topic the digests don't list, and for a model's write
                                over a user's row; --source fable takes --hard <id>, a Fable decision
                                filed with ask --decided, its trigger and id appended to the why
  fleet rank drop <id> --source user|opus|fable
                                drop a rank (a model can't drop a user's)
  fleet ranks [--for <project>] [--json]
                                the ranks, closed ones (topic no longer open) marked
  fleet prefer "<the user's words>" [--scope <project>]
                                record the user's words about priority in the ledger, verbatim
  fleet prefer drop <id>        drop a ledger entry (kept, marked dropped)
  fleet prefs [--json]          the ledger's live entries
  fleet budget [--json]         the account budgets, each with its projects' shares (their lanes ranks)
                                and running lanes from the digests
  fleet budget <account> <lanes> --why "<text>" --source user|opus|fable [--hard <id>]
                                set an account's budget (one per account; a set replaces it): the lanes
                                (1-19) its projects may run together, each project's lanes rank its
                                share; refused for an account no digest names, and for a model's write
                                over a user's budget; --source fable takes --hard <id>, as for a rank
  fleet budget <account> --drop --source user|opus|fable
                                drop an account's budget (a model can't drop a user's)
  fleet ready [<project>] [--json] [--no-fetch]
                                can each repo the machine config lists (or the one named) run a start
                                on this machine (ready.mjs): every reason when not; exit 1 when any can't
  fleet machines [--json] [--no-fetch]
                                each machine's record from the inbox store: load, lanes (running and
                                cap), each account's percents, tags and the projects it can't run with
                                every reason; one not written for 60 minutes marked stale
  fleet machines drop <machine>
                                delete a retired machine's record from the hub (machines on the hub only);
                                refused for one written in the last 60 minutes; its claims are left
  fleet claims [--json] [--no-fetch]
                                which machine runs each topic (running or landed, its account, when
                                claimed and renewed); a running one unrenewed for 20 minutes marked stale;
                                once the claims live on the hub, its list (the hub down: the cached one, aged)
  fleet claims drop <project>/<topic>
                                drop a topic's claim, whoever holds it (a dead machine's, say); on the hub
                                once they live there
  fleet digest drop <project>
                                delete a retired project's digest from the hub (digests on the hub only);
                                refused for one written in the last 45 minutes; its claims are left
  fleet queue [--json]          the offered starts across projects, the one least running for its share
                                first (then the oldest offer): each with its age, needs, share and running
                                lanes, and whether this machine could run it, else why not; from the store's
                                last fetched copy (\`risa fleet\` fetches); --json one object per entry
  fleet prompt-lines            the backlog prompt's fleet rule and this project's ranks, from the store's
                                last fetched copy (nothing when the store holds no digest)
  fleet help                    this text
  --json                        the digests as JSON; --no-fetch reads the store's last fetched copy`;

/** The checkout's config, in either form; with neither, the tool's own (RISA_CONFIG). */
const configAt = (/** @type {string} */ main, /** @type {Record<string, string | undefined>} */ env) => {
  const path = configIn(main);
  return loadConfig(path ? { path, env } : { env }).config;
};

/** The store's repo for CONFIG: its own `inbox`, else the machine's, else null. */
function storeRepoFor(/** @type {Record<string, any> | null} */ config, /** @type {any} */ env) {
  const own = config && inboxStore(config);
  if (own) return own.repo;
  try {
    return findStoreRepo({ env });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    return storeProjects({ env })[0]?.repo ?? null;
  }
}

/** The machine config's repos with no inbox store, by their store names. */
function outsideOf(/** @type {Record<string, string | undefined>} */ env, /** @type {string[]} */ problems) {
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    problems.push(`the machine config doesn't load (${e.problems.join("; ")})`);
    return [];
  }
  /** @type {string[]} */
  const out = [];
  for (const repo of machine?.repos ?? []) {
    try {
      const config = loadConfig({ path: configIn(repo.path) ?? join(repo.path, CONFIG_NAME), env }).config;
      if (!inboxStore(config)) out.push(storeNameOf(config));
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
    }
  }
  return [...new Set(out)].sort();
}

/** Whether E says the hub can't serve: HubDown or HubOld. @param {unknown} e */
const unserved = (e) =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes(/** @type {any} */ (e)?.name);

/**
 * The hub's lines (live-backend.mjs viaHub's, on a change of its state), kept rather than
 * printed: the one line a command fails with carries the last one's why.
 * @type {string[]}
 */
const hubLines = [];
const hubLog = (/** @type {string} */ line) => void hubLines.push(line);

/** Why the hub can't serve: its last line's text, else E's message. @param {unknown} e */
const hubWhy = (e) => {
  const last = hubLines.at(-1);
  const why = last?.match(/^fleet: the hub can't serve the \w+ \((.*)\): [^()]*$/)?.[1];
  return why ?? (e instanceof Error ? e.message : String(e));
};

/** The one line for a hub that can't serve the digests. @param {unknown} e */
const digestsDown = (e) => new FleetError(`the hub is down, and the digests are read from it (${hubWhy(e)})`);

/** The one line for a hub that can't serve the answers. @param {unknown} e */
const answersDown = (e) => new FleetError(`the hub is down, and the answers are read from it (${hubWhy(e)})`);

/**
 * Every project's answers from the hub when the store's marker lists `answers`, else null
 * (the store's files are read). A hub that can't serve them: the FleetError answersDown gives.
 * @param {ReturnType<typeof storeFor>} store @param {Record<string, string | undefined>} env
 * @returns {Record<string, import("./fleet-asks.mjs").Answers> | null}
 */
function hubAnswers(store, env) {
  if (liveBackend(store, "answers") !== "hub") return null;
  try {
    return onHubAnswers("answers.list", {}, { env: /** @type {NodeJS.ProcessEnv} */ (env), log: hubLog });
  } catch (e) {
    if (unserved(e)) throw answersDown(e);
    throw e;
  }
}

/**
 * The digests' hub rows when the store's marker lists `digests`, else null (the store's
 * files are read). A hub that can't serve them: the FleetError digestsDown gives.
 * @param {ReturnType<typeof storeFor>} store @param {Record<string, string | undefined>} env
 */
function hubDigests(store, env) {
  try {
    const listed = listRecords({
      store,
      markerKind: "digests",
      kind: "digest",
      env: /** @type {NodeJS.ProcessEnv} */ (env),
      log: hubLog,
    });
    return "backend" in listed ? null : digestsFromRows(listed.rows);
  } catch (e) {
    if (unserved(e)) throw digestsDown(e);
    throw e;
  }
}

/**
 * @typedef {import("./fleet-digest.mjs").Digest} Digest
 * @typedef {{ store: string | null, projects: Record<string, Digest>, problems: string[],
 *   outside: string[], answers?: Record<string, import("./fleet-asks.mjs").Answers>,
 *   ranks?: import("./fleet-records.mjs").Ranks, ledger?: import("./fleet-records.mjs").Ledger,
 *   budgets?: import("./fleet-budget.mjs").Budgets }} Fleet
 */

/**
 * The fleet: the store's digests by project, a line per file that doesn't read, and the
 * machine config's repos with no inbox store. `store` null: there is none. With `digests`
 * on the hub, the digests are its rows (a bad one a line under its file's name), and a hub
 * that can't serve them throws a FleetError of one line.
 * @param {{ main: string, env?: Record<string, string | undefined>, fetch?: boolean }} opts
 * @returns {Fleet}
 */
export function fleetOf({ main, env = process.env, fetch = true }) {
  /** @type {Record<string, any> | null} */
  let config = null;
  try {
    config = configAt(main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  /** @type {string[]} */
  const problems = [];
  const outside = outsideOf(env, problems);
  const repo = storeRepoFor(config, env);
  /** @type {Record<string, Digest>} */
  const projects = {};
  /** @type {Record<string, import("./fleet-asks.mjs").Answers>} */
  const answers = {};
  if (!repo) return { store: null, projects, problems, outside, answers };
  const store = storeFor(repo, { env });
  const names = store.names({ fetch });
  const answersOnHub = hubAnswers(store, env);
  if (answersOnHub) Object.assign(answers, answersOnHub);
  for (const file of answersOnHub ? [] : names.filter((n) => n.endsWith(ANSWERS_SUFFIX))) {
    try {
      answers[file.slice(0, -ANSWERS_SUFFIX.length)] = parseAnswers(store.read(file, { fetch: false }), file);
    } catch (e) {
      if (!(e instanceof AnswerError)) throw e;
      problems.push(e.message);
    }
  }
  const onHub = hubDigests(store, env);
  if (onHub) {
    Object.assign(projects, onHub.digests);
    problems.push(...onHub.problems);
  }
  for (const file of onHub ? [] : names.filter((n) => n.endsWith(STATUS_SUFFIX))) {
    const text = store.read(file, { fetch: false });
    if (text === null) continue;
    try {
      projects[file.slice(0, -STATUS_SUFFIX.length)] = parseDigest(text, file);
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
      problems.push(e.message);
    }
  }
  /** @type {Pick<Fleet, "ranks" | "ledger" | "budgets">} */
  const records = {};
  for (const file of RECORD_FILES.filter((n) => names.includes(n))) {
    try {
      const text = store.read(file, { fetch: false });
      if (file === RANKS_FILE) records.ranks = parseRanks(text, file);
      else if (file === BUDGET_FILE) records.budgets = parseBudgets(text, file);
      else records.ledger = parseLedger(text, file);
    } catch (e) {
      if (!(e instanceof RecordError)) throw e;
      problems.push(e.message);
    }
  }
  return { store: repo, projects, problems, outside, answers, ...records };
}

const ago = (/** @type {string | null | undefined} */ iso, /** @type {number} */ now) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? now - t : null;
};

/** A time ahead, as "in 20m", or "due" once passed. */
const ahead = (/** @type {string | null | undefined} */ iso, /** @type {number} */ now) => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  return t > now ? `in ${span(t - now)}` : "due";
};

const pct = (/** @type {number | null | undefined} */ n) => (typeof n === "number" ? `${n}%` : "?");

/** One project's block. Pure. */
function block(
  /** @type {string} */ name,
  /** @type {Digest} */ d,
  /** @type {number} */ now,
  full = false,
  /** @type {import("./fleet-asks.mjs").Answers | undefined} */ answers = undefined,
  /** @type {import("./fleet-records.mjs").Marked[]} */ ranks = [],
  /** @type {string | null} */ budget = null,
) {
  const age = ago(d.at, now);
  const head = [
    d.machine || "?",
    `account ${d.account || "default"}`,
    `release ${d.release ?? "unknown"}`,
    age === null ? "digest of unknown age" : `digest ${span(age)} old`,
  ];
  const lines = [`${name}  (${head.join(", ")})`];
  if (age === null || age > STALE_MS)
    lines.push(
      `  stale: no digest for ${age === null ? "an unknown time" : span(age)} (its dispatcher may be down)`,
    );
  const running = d.lanes?.running ?? [];
  const cap = d.lanes?.cap;
  lines.push(
    `  lanes: ${running.length}${typeof cap === "number" ? ` of ${cap}` : ""}${running.length ? ` (${running.join(", ")})` : ""}`,
  );
  if (budget) lines.push(`  budget: ${budget}`);
  const u = d.usage;
  const reset = u ? ahead(u.resetsAt, now) : null;
  const state = [
    `drain ${d.dispatcher?.drain ?? "unknown"}`,
    ...(d.dispatcher?.paused ? ["dispatcher paused"] : []),
  ];
  lines.push(
    `  usage: ${u ? `five-hour ${pct(u.fiveHour)}, seven-day ${pct(u.sevenDay)}${reset ? `, resets ${reset}` : ""}` : "unknown"}; ${state.join(", ")}`,
  );
  const rows = d.rows ?? [];
  if (rows.length) {
    lines.push("  rows:");
    for (const r of rows) {
      const parts = [r.topic, r.state];
      if (r.flags?.length) parts.push(`[${r.flags.join(", ")}]`);
      if (r.after?.length) parts.push(`after ${r.after.join(", ")}`);
      if (r.waiting) parts.push(`waiting ${r.waiting}`);
      if (r.held) parts.push(`(held ${r.held.date ?? "?"}${r.held.why ? `: ${r.held.why}` : ""})`);
      lines.push(`    ${parts.join("  ")}`);
    }
  } else lines.push("  rows: none open");
  if (ranks.length) {
    lines.push("  ranks:");
    for (const r of ranks) lines.push(`    ${rankLine(r, false)}`);
  }
  const n = d.next;
  lines.push(
    `  next: ${n ? `${n.action}${n.topic ? ` ${n.topic}` : ""}${n.why ? ` (${n.why})` : ""}` : "none"}`,
  );
  const waiting = (d.asks ?? []).filter((a) => !a.answer);
  if (waiting.length) {
    lines.push("  asks waiting on you:");
    for (const a of waiting) {
      const extra = [];
      if (a.options?.length)
        extra.push(
          `options: ${a.options.map((/** @type {string} */ o, /** @type {number} */ i) => `${i + 1} ${o}`).join(", ")}`,
        );
      if (a.recommended) extra.push(`recommended: ${a.recommended}`);
      const def = ahead(a.defaultAt, now);
      if (def) extra.push(`default ${def}`);
      const where = [a.kind, a.topic].filter(Boolean).join(", ");
      lines.push(
        `    ${a.id}${where ? ` (${where})` : ""}: ${askTextOf(a, d.machine)}${extra.length ? ` [${extra.join("; ")}]` : ""}`,
      );
    }
  } else lines.push("  asks waiting on you: none");
  for (const e of answers?.answers ?? []) {
    if (e.applied?.ok) continue;
    const what = e.kind === "done" ? `dismiss of ${e.id}` : `answer to ${e.id} ("${e.reply}")`;
    const when = ago(e.at, now);
    const who = `${byText(e.by)}${when === null ? "" : ` ${span(when)} ago`}`;
    lines.push(
      e.applied
        ? `  refused: ${what} from ${who}: ${e.applied.line}`
        : `  not yet applied: ${what} from ${who}`,
    );
  }
  const counts = Object.entries(d.items?.counts ?? {});
  lines.push(`  items: ${counts.length ? counts.map(([s, c]) => `${c} ${s}`).join(", ") : "none open"}`);
  lines.push(`  charter: ${d.charter ? `yes${d.charter.cut ? " (cut)" : ""}` : "none"}`);
  if (full) {
    if (d.charter) {
      lines.push("  charter text:");
      for (const l of d.charter.text.replace(/\n+$/, "").split("\n")) lines.push(`    ${l}`);
    }
    const list = d.items?.list ?? [];
    if (list.length) {
      lines.push("  item list:");
      for (const i of list) {
        // A blocked item names what it waits on (RISA-1268).
        const head =
          i.status === "blocked" && i.waits
            ? [`${i.id} blocked, waits on ${i.waits}`, i.type]
            : [i.id, i.type, i.status];
        lines.push(`    ${[...head, i.topic].filter(Boolean).join("  ")}${i.title ? `  ${i.title}` : ""}`);
      }
    }
    if (d.cut?.length) lines.push(`  cut to fit: ${d.cut.join(", ")}`);
  }
  return lines;
}

/** A rank's line: "r2 bakery-2: order 1 (opus): why [cites p1] (closed)". */
function rankLine(/** @type {import("./fleet-records.mjs").Marked} */ r, withProject = true) {
  const place = withProject ? placeOf(r) : (r.topic ?? "(project)");
  const cites = r.cites?.length ? ` [cites ${r.cites.join(", ")}]` : "";
  return `${r.id} ${place}: ${settingsOf(r)} (${r.source}): ${r.why}${cites}${r.closed ? " (closed)" : ""}`;
}

/** Each project's ranks, marked closed, in ranksFor's order. */
function ranksByProject(/** @type {Fleet} */ fleet) {
  if (!fleet.ranks) return {};
  const marked = new Map(closedIn(fleet.ranks, fleet.projects).map((r) => [r.id, r]));
  /** @type {Record<string, import("./fleet-records.mjs").Marked[]>} */
  const out = {};
  for (const name of new Set(fleet.ranks.ranks.map((r) => r.project)))
    out[name] = ranksFor(fleet.ranks, name).map((r) => /** @type {any} */ (marked.get(r.id)));
  return out;
}

/** Each project's budget line, by project: its account's budget and the shares. Pure. */
function budgetByProject(/** @type {Fleet} */ fleet) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const b of fleet.budgets?.budgets ?? []) {
    const shares = sharesOf(b.account, fleet.projects, fleet.ranks);
    for (const s of shares) out[s.project] = `${budgetHead(b)}: ${b.why}; ${sharesText(shares)}`;
  }
  return out;
}

/** The **Decided for you** section's lines (no ranks or budgets file: none). Pure. */
function decidedLines(/** @type {Fleet} */ fleet, /** @type {number} */ now) {
  if (!fleet.ranks && !fleet.budgets) return [];
  const ledger = fleet.ledger ?? parseLedger(null);
  const rows = fleet.ranks ? decidedForYou(fleet.ranks, ledger, fleet.projects) : [];
  const budgets = fleet.budgets ? modelBudgets(fleet.budgets) : [];
  if (!rows.length && !budgets.length) return ["Decided for you: none"];
  const veto = `${toolCmd.prd} fleet rank drop <id> --source user`;
  const lines = [
    budgets.length
      ? `Decided for you (ranks and budgets a model set; veto one with ${veto}, or ${toolCmd.prd} fleet budget <account> --drop --source user):`
      : `Decided for you (ranks a model set; veto one with ${veto}):`,
  ];
  /** @type {{ at: string, lines: string[] }[]} */
  const entries = [];
  for (const { rank, cites } of rows) {
    const when = ago(rank.at, now);
    entries.push({
      at: rank.at,
      lines: [
        `  ${rank.id} ${placeOf(rank)}: ${settingsOf(rank)} (${rank.source}, ${byText(rank.by)}${when === null ? "" : `, ${span(when)} ago`}): ${rank.why}`,
        ...cites.map((p) => `    cites ${p.id}: "${p.text}"`),
      ],
    });
  }
  for (const b of budgets) {
    const when = ago(b.at, now);
    entries.push({
      at: b.at,
      lines: [
        `  ${b.id} budget ${b.account}: ${b.lanes} lane${b.lanes === 1 ? "" : "s"} (${b.source}, ${byText(b.by)}${when === null ? "" : `, ${span(when)} ago`}): ${b.why}`,
      ],
    });
  }
  // Newest first; a sort is stable, so the ranks keep decidedForYou's order among equals.
  entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return [...lines, ...entries.flatMap((e) => e.lines)];
}

/**
 * The fleet's text. Pure. With PROJECT, that project's block alone, with its charter's
 * text and its item list (the caller refuses a project with no digest).
 * @param {Fleet} fleet @param {{ now?: number, project?: string | null }} [opts]
 */
export function formatFleet(fleet, { now = Date.now(), project = null } = {}) {
  if (project) {
    const d = fleet.projects[project];
    return d
      ? block(
          project,
          d,
          now,
          true,
          fleet.answers?.[project],
          ranksByProject(fleet)[project],
          budgetByProject(fleet)[project],
        ).join("\n")
      : `no digest for ${project}`;
  }
  const names = Object.keys(fleet.projects).sort();
  const ranks = ranksByProject(fleet);
  const budgets = budgetByProject(fleet);
  const out = names.length
    ? names.map((n) =>
        block(n, fleet.projects[n], now, false, fleet.answers?.[n], ranks[n], budgets[n]).join("\n"),
      )
    : ["no project has written a digest to the inbox store yet"];
  const decided = decidedLines(fleet, now);
  if (decided.length) out.push(decided.join("\n"));
  const tail = [
    ...fleet.problems.map((p) => `unreadable: ${p}`),
    ...(fleet.outside.length ? [`not in the fleet (no inbox store): ${fleet.outside.join(", ")}`] : []),
  ];
  return [...out, ...(tail.length ? [tail.join("\n")] : [])].join("\n\n");
}

// ---- CLI ---------------------------------------------------------------------

class UsageError extends Error {}
/** A refusal the command prints as one line, exit 1. */
export class FleetError extends Error {}

/**
 * The view: `[--json] [--no-fetch] [<project>]`.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function view({ main, args, env }) {
  let json = false;
  let fetch = true;
  /** @type {string[]} */
  const rest = [];
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--no-fetch") fetch = false;
    else if (a.startsWith("--")) throw new UsageError(`unknown option ${a}`);
    else rest.push(a);
  }
  if (rest.length > 1) throw new UsageError(`unexpected ${rest.slice(1).join(" ")}`);
  const project = rest[0] ?? null;
  const fleet = fleetOf({ main, env, fetch });
  if (!fleet.store)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  if (project && !fleet.projects[project]) {
    const bad = fleet.problems.find((p) => p.startsWith(`${project}${STATUS_SUFFIX}:`));
    const known = Object.keys(fleet.projects).sort();
    throw new FleetError(
      bad
        ? `${project}'s digest can't be read: ${bad}`
        : `no digest for ${project} in the inbox store${known.length ? ` (known: ${known.join(", ")})` : ""}`,
    );
  }
  if (json) {
    for (const p of fleet.problems) process.stderr.write(`unreadable: ${p}\n`);
    console.log(JSON.stringify(project ? fleet.projects[project] : fleet.projects, null, 2));
    return;
  }
  console.log(formatFleet(fleet, { now: Date.now(), project }));
}

/**
 * The brief: `[--force] [--no-fetch]`. Its text, led by one line; exit 1 when it couldn't
 * be written (the stored text, if any, still printed under the line saying so).
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function brief({ main, args, env }) {
  let force = false;
  let fetch = true;
  for (const a of args) {
    if (a === "--force") force = true;
    else if (a === "--no-fetch") fetch = false;
    else throw new UsageError(`fleet brief: unexpected ${a}`);
  }
  const fleet = fleetOf({ main, env, fetch });
  if (!fleet.store)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  const r = writeBrief({ fleet, main, env, force, run: (prompt) => runClaude(prompt, { env, main }) });
  console.log(r.line);
  if (r.text !== null) console.log(`\n${r.text.replace(/\n+$/, "")}`);
  if (!r.ok) process.exitCode = 1;
}

/**
 * The answer: `<project> <ask id> <option number or text…> | --done`. One store write
 * whose edit runs addAnswer on the tip's copy, with the project's digest read first.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function answer({ main, args, env }) {
  const done = args.includes("--done");
  const bad = args.find((a) => a.startsWith("--") && a !== "--done");
  if (bad) throw new UsageError(`fleet answer: unknown option ${bad}`);
  const [project, id, ...words] = args.filter((a) => a !== "--done");
  if (!project || !id) throw new UsageError("fleet answer needs a project and an ask id");
  if (done && words.length) throw new UsageError("fleet answer takes a reply or --done, not both");
  if (!done && !words.length) throw new UsageError("fleet answer needs an option number or text, or --done");
  /** @type {Record<string, any> | null} */
  let config = null;
  try {
    config = configAt(main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  const repo = storeRepoFor(config, env);
  if (!repo)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  const store = storeFor(repo, { env });
  const statusFile = statusFileFor(project);
  /** @type {Record<string, any> | null} */
  let digest = null;
  // Fetched first, as the store read below does, so the marker is the tip's.
  const text = store.read(statusFile);
  const onHub = hubDigests(store, env);
  if (onHub) {
    const bad = onHub.problems.find((p) => p.startsWith(`${statusFile}:`));
    if (bad) throw new FleetError(`not filed: ${project}'s digest can't be read: ${bad}`);
    digest = onHub.digests[project] ?? null;
  } else {
    try {
      digest = text === null ? null : parseDigest(text, statusFile);
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
      throw new FleetError(`not filed: ${project}'s digest can't be read: ${e.message}`);
    }
  }
  const by = byHere(env, config ? storeNameOf(config) : null);
  const file = answersFileFor(project);
  const kind = /** @type {"answer" | "done"} */ (done ? "done" : "answer");
  const reply = words.join(" ");
  /** @type {number | null} */
  let n = null;
  if (liveBackend(store, "answers") === "hub")
    n = answerOnHub({ store, env, project, digest, id, kind, reply, by });
  else
    try {
      store.write(
        file,
        (t) => {
          const next = addAnswer(parseAnswers(t, file), digest, {
            id,
            kind,
            reply,
            by,
            project,
            now: Date.now(),
          });
          n = next.seq;
          return renderAnswers(next);
        },
        `fleet: ${done ? "dismiss" : "answer"} ${project} ${id} from ${by.machine}`,
        { log: () => {} },
      );
    } catch (e) {
      if (e instanceof AnswerError) throw new FleetError(`not filed: ${e.message}`);
      throw e;
    }
  const ask = digest?.asks?.find((/** @type {any} */ a) => a.id === id);
  const what = done ? "a dismiss" : `the answer "${resolveReply(ask?.options, reply.trim())}"`;
  console.log(
    `filed ${what} for ${project} ${id} (entry ${n}): its home dispatcher (${digest?.machine ?? "?"}) applies it within about a tick; ${toolCmd.prd} fleet ${project} shows it until then`,
  );
}

/**
 * An answer filed on the hub: addAnswer's checks against DIGEST and the hub's list of
 * PROJECT's answers, then answers.add with the new entry. Returns its n. A refusal, the
 * hub's too, is a FleetError "not filed: …"; a hub that can't serve, one saying it is down
 * and nothing was filed.
 * @param {{ store: ReturnType<typeof storeFor>, env: Record<string, string | undefined>,
 *   project: string, digest: Record<string, any> | null, id: string, kind: "answer" | "done",
 *   reply: string, by: import("./fleet-asks.mjs").By }} a
 */
function answerOnHub({ env, project, digest, id, kind, reply, by }) {
  const opts = { env: /** @type {NodeJS.ProcessEnv} */ (env), log: hubLog };
  try {
    const listed = onHubAnswers("answers.list", { project }, opts)[project] ?? parseAnswers(null);
    let next;
    try {
      next = addAnswer(listed, digest, { id, kind, reply, by, project, now: Date.now() });
    } catch (e) {
      if (e instanceof AnswerError) throw new FleetError(`not filed: ${e.message}`);
      throw e;
    }
    const entry = /** @type {import("./fleet-asks.mjs").Entry} */ (next.answers.at(-1));
    return onHubAnswers("answers.add", { project, entry, keepMs: KEEP_MS }, opts).n;
  } catch (e) {
    if (unserved(e))
      throw new FleetError(`the hub is down, and nothing was filed: answers are filed on it (${hubWhy(e)})`);
    if (/** @type {any} */ (e)?.name === "AnswerRefused")
      throw new FleetError(`not filed: ${/** @type {Error} */ (e).message}`);
    throw e;
  }
}

// ---- the records ---------------------------------------------------------------

/**
 * ARGS read against SPEC (option name: "flag" | "value" | "list"); the rest are the
 * positional words. A usage error names VERB.
 * @param {string} verb @param {string[]} args @param {Record<string, "flag" | "value" | "list">} spec
 */
function options(verb, args, spec) {
  /** @type {Record<string, any>} */
  const opts = {};
  /** @type {string[]} */
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const kind = Object.hasOwn(spec, a) ? spec[a] : null;
    if (!kind) throw new UsageError(`${verb}: unknown option ${a}`);
    if (kind === "flag") {
      opts[a] = true;
      continue;
    }
    const v = args[++i];
    if (v === undefined) throw new UsageError(`${verb}: ${a} needs a value`);
    if (kind === "list") opts[a] = [...(opts[a] ?? []), ...v.split(",").filter(Boolean)];
    else if (a in opts) throw new UsageError(`${verb}: ${a} given twice`);
    else opts[a] = v;
  }
  return { opts, rest };
}

/** A whole number option, or null when not given. */
function count(/** @type {string} */ verb, /** @type {string} */ name, /** @type {string | undefined} */ v) {
  if (v === undefined) return null;
  if (!/^[0-9]+$/.test(v)) throw new UsageError(`${verb}: ${name} takes a whole number, not ${v}`);
  return Number(v);
}

/** This checkout's config (or null), the store, and who writes from here. */
function recordsStore(/** @type {string} */ main, /** @type {Record<string, string | undefined>} */ env) {
  /** @type {Record<string, any> | null} */
  let config = null;
  try {
    config = configAt(main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  const repo = storeRepoFor(config, env);
  if (!repo)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  const by = byHere(env, config ? storeNameOf(config) : null);
  return { store: storeFor(repo, { env }), by };
}

/** One store write of FILE whose edit runs EDIT on the tip's copy; a refusal is one line. */
function recordWrite(
  /** @type {ReturnType<typeof storeFor>} */ store,
  /** @type {string} */ file,
  /** @type {(text: string | null) => string} */ edit,
  /** @type {string} */ message,
) {
  try {
    store.write(file, edit, message, { log: () => {} });
  } catch (e) {
    if (e instanceof RecordError) throw new FleetError(`not recorded: ${e.message}`);
    throw e;
  }
}

/** The digests by project, fetched first; a project whose digest doesn't read is refused. */
function digestsFor(
  /** @type {string} */ main,
  /** @type {Record<string, string | undefined>} */ env,
  /** @type {string | null} */ project,
) {
  const fleet = fleetOf({ main, env, fetch: true });
  const bad = project && fleet.problems.find((p) => p.startsWith(`${project}${STATUS_SUFFIX}:`));
  if (bad) throw new FleetError(`not recorded: ${project}'s digest can't be read: ${bad}`);
  return fleet.projects;
}

/**
 * The why a set writes: refused for `--source fable` without `--hard <id>` naming a
 * filed Fable decision (checkFable), and for `--hard` with another source; a Fable
 * write's why gains " (HARD <trigger>, <id>)".
 * @param {Record<string, string | undefined>} env @param {string} source
 * @param {string | undefined} hard @param {string} why
 */
export function fableWhy(env, source, hard, why) {
  if (hard !== undefined && source !== "fable")
    throw new FleetError(`not recorded: --hard ${hard} goes with --source fable, not --source ${source}`);
  if (source !== "fable") return why;
  if (hard === undefined)
    throw new FleetError(
      "not recorded: --source fable needs --hard <id>, a Fable decision filed with ask --decided",
    );
  const dir = env.RISA_SKEPTIC_DIR;
  if (!dir)
    throw new FleetError(`not recorded: RISA_SKEPTIC_DIR isn't set (run this through ${toolCmd.prd})`);
  const record = getRecord(dir, hard);
  const got = checkFable(record);
  if (!got.ok) throw new FleetError(`not recorded: ${got.reason}`);
  return why.trim() ? `${why} (HARD ${record.trigger}, ${record.id})` : why;
}

/**
 * `rank <project>[/<topic>] [--order <n>] [--hold | --no-hold] [--lanes <n>] --why <text>
 * --source <s> [--hard <id>] [--cites <id>]`, and `rank drop <id> --source <s>`. One store write each,
 * the edit running setRank (dropRank) on the tip's copy; a set reads the ledger and the
 * digests first, for the cite, the project and the topic.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function rank({ main, args, env }) {
  if (args[0] === "drop") {
    const { opts, rest } = options("fleet rank drop", args.slice(1), { "--source": "value" });
    if (rest.length !== 1) throw new UsageError("fleet rank drop needs one rank id");
    if (!opts["--source"]) throw new UsageError("fleet rank drop needs --source user|opus|fable");
    const { store, by } = recordsStore(main, env);
    /** @type {any} */
    let dropped = null;
    recordWrite(
      store,
      RANKS_FILE,
      (t) => {
        const r = dropRank(parseRanks(t, RANKS_FILE), rest[0], opts["--source"]);
        dropped = r.dropped;
        return renderRanks(r.ranks);
      },
      `fleet: drop rank ${rest[0]} from ${by.machine}`,
    );
    console.log(
      `dropped ${dropped.id} (${placeOf(dropped)}: ${settingsOf(dropped)}, set by ${dropped.source})`,
    );
    return;
  }
  const { opts, rest } = options("fleet rank", args, {
    "--order": "value",
    "--hold": "flag",
    "--no-hold": "flag",
    "--lanes": "value",
    "--why": "value",
    "--source": "value",
    "--hard": "value",
    "--cites": "list",
  });
  if (rest.length !== 1) throw new UsageError("fleet rank needs one <project>[/<topic>]");
  if (opts["--hold"] && opts["--no-hold"])
    throw new UsageError("fleet rank takes --hold or --no-hold, not both");
  if (!opts["--source"]) throw new UsageError("fleet rank needs --source user|opus|fable");
  const [project, ...topicParts] = rest[0].split("/");
  const topic = topicParts.length ? topicParts.join("/") : null;
  if (!project || topic === "") throw new UsageError(`fleet rank: ${rest[0]} isn't <project>[/<topic>]`);
  const why = fableWhy(env, opts["--source"], opts["--hard"], opts["--why"] ?? "");
  const row = {
    project,
    topic,
    order: count("fleet rank", "--order", opts["--order"]),
    hold: opts["--hold"] ? true : opts["--no-hold"] ? false : null,
    lanes: count("fleet rank", "--lanes", opts["--lanes"]),
    why,
    cites: opts["--cites"] ?? [],
    source: opts["--source"],
  };
  const { store, by } = recordsStore(main, env);
  const digests = digestsFor(main, env, project);
  /** @type {import("./fleet-records.mjs").Ledger} */
  let ledger;
  try {
    checkTarget(digests, project, topic);
    ledger = parseLedger(store.read(LEDGER_FILE, { fetch: false }), LEDGER_FILE);
  } catch (e) {
    if (e instanceof RecordError) throw new FleetError(`not recorded: ${e.message}`);
    throw e;
  }
  /** @type {any} */
  let got = null;
  recordWrite(
    store,
    RANKS_FILE,
    (t) => {
      got = setRank(parseRanks(t, RANKS_FILE), ledger, { ...row, by, now: Date.now() });
      return renderRanks(got.ranks);
    },
    `fleet: rank ${placeOf(row)} (${row.source}) from ${by.machine}`,
  );
  const r = got.rank;
  console.log(
    `${got.replaced ? "replaced" : "set"} ${r.id} ${placeOf(r)}: ${settingsOf(r)} (${r.source}, ${byText(by)}): ${r.why}`,
  );
}

/**
 * `ranks [--for <project>] [--json]`: the ranks, closed ones marked.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function ranks({ main, args, env }) {
  const { opts, rest } = options("fleet ranks", args, { "--for": "value", "--json": "flag" });
  if (rest.length) throw new UsageError(`fleet ranks: unexpected ${rest.join(" ")}`);
  const fleet = fleetOf({ main, env, fetch: true });
  if (!fleet.store) recordsStore(main, env);
  const bad = fleet.problems.find((p) => p.startsWith(`${RANKS_FILE}:`));
  if (bad) throw new FleetError(bad);
  const all = fleet.ranks ?? parseRanks(null);
  const marked = new Map(closedIn(all, fleet.projects).map((r) => [r.id, r]));
  const projects = opts["--for"] ? [opts["--for"]] : [...new Set(all.ranks.map((r) => r.project))].sort();
  const list = projects.flatMap((p) => ranksFor(all, p).map((r) => /** @type {any} */ (marked.get(r.id))));
  if (opts["--json"]) {
    console.log(JSON.stringify(list, null, 2));
    return;
  }
  if (!list.length) {
    console.log(opts["--for"] ? `no ranks for ${opts["--for"]}` : "no ranks");
    return;
  }
  for (const r of list) console.log(`${rankLine(r)}  (${byText(r.by)}, ${r.at})`);
}

/**
 * `prefer "<the user's words>" [--scope <project>]` and `prefer drop <id>`: one store
 * write each, the edit running addPref (dropPref) on the tip's copy. A scope other than
 * `all` must be a project the digests know.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function prefer({ main, args, env }) {
  if (args[0] === "drop") {
    const { rest } = options("fleet prefer drop", args.slice(1), {});
    if (rest.length !== 1) throw new UsageError("fleet prefer drop needs one entry id");
    const { store, by } = recordsStore(main, env);
    /** @type {any} */
    let got = null;
    recordWrite(
      store,
      LEDGER_FILE,
      (t) => {
        got = dropPref(parseLedger(t, LEDGER_FILE), rest[0], Date.now());
        return renderLedger(got.ledger);
      },
      `fleet: drop preference ${rest[0]} from ${by.machine}`,
    );
    console.log(`dropped ${got.pref.id}: "${got.pref.text}"`);
    return;
  }
  const { opts, rest } = options("fleet prefer", args, { "--scope": "value" });
  if (rest.length !== 1)
    throw new UsageError('fleet prefer needs the user\'s words in one argument: "<words>"');
  const scope = opts["--scope"] && opts["--scope"] !== "all" ? opts["--scope"] : "all";
  const { store, by } = recordsStore(main, env);
  if (scope !== "all") {
    try {
      checkTarget(digestsFor(main, env, scope), scope, null);
    } catch (e) {
      if (e instanceof RecordError) throw new FleetError(`not recorded: ${e.message}`);
      throw e;
    }
  }
  /** @type {any} */
  let got = null;
  recordWrite(
    store,
    LEDGER_FILE,
    (t) => {
      got = addPref(parseLedger(t, LEDGER_FILE), { text: rest[0], scope, by, now: Date.now() });
      return renderLedger(got.ledger);
    },
    `fleet: preference (${scope}) from ${by.machine}`,
  );
  console.log(`recorded ${got.pref.id} (${scope}): "${got.pref.text}"`);
}

/**
 * `prefs [--json]`: the ledger's live entries (--json: every entry, dropped ones too).
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function prefs({ main, args, env }) {
  const { opts, rest } = options("fleet prefs", args, { "--json": "flag" });
  if (rest.length) throw new UsageError(`fleet prefs: unexpected ${rest.join(" ")}`);
  const fleet = fleetOf({ main, env, fetch: true });
  if (!fleet.store) recordsStore(main, env);
  const bad = fleet.problems.find((p) => p.startsWith(`${LEDGER_FILE}:`));
  if (bad) throw new FleetError(bad);
  const all = (fleet.ledger ?? parseLedger(null)).prefs;
  if (opts["--json"]) {
    console.log(JSON.stringify(all, null, 2));
    return;
  }
  const live = all.filter((p) => !p.droppedAt);
  if (!live.length) {
    console.log("no preferences in the ledger");
    return;
  }
  for (const p of live) console.log(`${p.id} (${p.scope}, ${byText(p.by)}, ${p.at}): "${p.text}"`);
}

/**
 * The backlog prompt's fleet block. Pure. Empty when FLEET holds no digest; else the
 * fleet rule, then one line of PROJECT's live ranks (closed ones left out) when it has any.
 * CMD is the tool's command (`tool.prd`).
 * @param {Fleet} fleet @param {string} project @param {string} cmd
 * @returns {string}
 */
export function promptLines(fleet, project, cmd) {
  if (!Object.keys(fleet.projects).length) return "";
  const f = `\`${cmd} fleet`;
  const lines = [
    `- **The fleet** (every project's digest in the inbox store): for a question about another project or about priorities across projects, read ${f} brief\` first (it writes a new one only when something changed), then ${f}\` for the live state. Never rank on a stale digest without saying so.`,
    `  - **Another project's ask:** relay the user's answer with ${f} answer <project> <ask id> <option>\` (\`--done\` dismisses). The answer is the user's, never yours.`,
    `  - **The user's words about priority** go into the ledger verbatim, ${f} prefer "<their words>" [--scope <project>]\`, before anything acts on them.`,
    `  - **Yours to decide:** order within a project, an account's lanes across its projects (its budget, ${f} budget <account> <lanes> --why "<why>" --source opus\`, and each project's share of it, ${f} rank <project> --lanes <n>\`; never a hand-set cap per project), holds, and what a ledger entry covers. Record each with ${f} rank <project>[/<topic>] … --why "<why>" --source opus\` (\`--cites <entry id>\` when one applies) and tell the user. \`--source user\` only for a decision the user stated.`,
    `  - **The user's:** charters (propose an edit, never write one) and the never list, each a question for the user.`,
    `  - **HARD calls go to Fable:** two charters conflict and the ledger doesn't settle it; a call would stop a running lane; a skeptic sent a call back twice. Write the question, its options and the evidence (the charters, ledger entries and digests you read) to a file, give \`${cmd} prompt skeptic hard --evidence <file>\` to one fresh agent (\`subagent_type: "risa-skeptic"\`, \`model: "fable"\`), and record its answer with \`${cmd} skeptic record --kind hard --verdict decide|user --why "<why>" --trigger charters|running|sent-back --question "<text>" --offer <a>… --defaults|--waits [--option <a>]\`. On \`decide\`, file it with \`${cmd} ask --decided --skeptic <id>\`, then act, with \`--source fable --hard <id>\` on a rank or budget; on \`user\`, \`${cmd} ask … --skeptic <id>\` as any question. The never list and a charter edit take \`--waits\` and are always the user's.`,
    `  - **Work on another machine** (opening an agent, reading a file, running a command) still goes to that project's backlog session by \`${cmd} message <project> --to backlog\`, as the peers line says (each project keeps its own standing on its home machine; a message waits while one reopens): the records carry facts and decisions, never a request to act.`,
  ];
  if (fleet.ranks) {
    const live = closedIn(fleet.ranks, fleet.projects).filter((r) => r.project === project && !r.closed);
    const ids = new Set(live.map((r) => r.id));
    const mine = ranksFor(fleet.ranks, project).filter((r) => ids.has(r.id));
    if (mine.length)
      lines.push(
        `- **Ranks set for ${project}:** ${mine.map((r) => `${r.id} ${r.topic ?? "(project)"}: ${settingsOf(r)}, why: ${r.why} (${r.source}, by ${byText(r.by)})`).join("; ")}.`,
      );
  }
  return lines.join("\n");
}

/**
 * `prompt-lines`: promptLines from the store's last fetched copy (no network). Any
 * failure, a bad argument too, prints nothing: the prompt renders as without a store.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function promptLinesVerb({ main, args, env }) {
  try {
    if (args.length) return;
    const config = configAt(main, env);
    const text = promptLines(
      fleetOf({ main, env, fetch: false }),
      storeNameOf(config),
      toolCommands(config).prd,
    );
    if (text) console.log(text);
  } catch {
    // nothing: a render never fails on the fleet
  }
}

/**
 * `budget [--json]`, `budget <account> <lanes> --why <text> --source <s> [--hard <id>]` and `budget
 * <account> --drop --source <s>`. A write is one store write, its edit running setBudget
 * (dropBudget) on the tip's copy; a set reads the digests first, for the account.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function budget({ main, args, env }) {
  const { opts, rest } = options("fleet budget", args, {
    "--why": "value",
    "--source": "value",
    "--hard": "value",
    "--drop": "flag",
    "--json": "flag",
  });
  if (!rest.length) {
    if (opts["--why"] || opts["--source"] || opts["--hard"] || opts["--drop"])
      throw new UsageError("fleet budget: a set or a drop needs an <account>");
    const fleet = fleetOf({ main, env, fetch: true });
    if (!fleet.store) recordsStore(main, env);
    const bad = fleet.problems.find((p) => p.startsWith(`${BUDGET_FILE}:`));
    if (bad) throw new FleetError(bad);
    const all = (fleet.budgets ?? parseBudgets(null)).budgets;
    if (opts["--json"]) {
      console.log(JSON.stringify(all, null, 2));
      return;
    }
    if (!all.length) {
      console.log("no budgets");
      return;
    }
    for (const b of [...all].sort((x, y) => x.account.localeCompare(y.account))) {
      console.log(`${budgetHead(b)}: ${b.why}  (${byText(b.by)}, ${b.at})`);
      const shares = sharesOf(b.account, fleet.projects, fleet.ranks);
      if (!shares.length) console.log("  no project's digest names it");
      for (const s of shares)
        console.log(
          `  ${s.project}: ${s.share === null ? "no share" : `share ${s.share}`}, running ${s.running}${s.machine ? ` (${s.machine})` : ""}`,
        );
    }
    return;
  }
  if (opts["--json"]) throw new UsageError("fleet budget: --json goes with the list alone");
  const account = rest[0];
  if (!opts["--source"]) throw new UsageError("fleet budget needs --source user|opus|fable");
  if (opts["--drop"]) {
    if (rest.length !== 1) throw new UsageError("fleet budget --drop needs one <account>, no lanes");
    if (opts["--why"]) throw new UsageError("fleet budget --drop takes no --why");
    if (opts["--hard"]) throw new UsageError("fleet budget --drop takes no --hard");
    const { store, by } = recordsStore(main, env);
    /** @type {any} */
    let dropped = null;
    recordWrite(
      store,
      BUDGET_FILE,
      (t) => {
        const r = dropBudget(parseBudgets(t, BUDGET_FILE), account, opts["--source"]);
        dropped = r.dropped;
        return renderBudgets(r.budgets);
      },
      `fleet: drop budget ${account} from ${by.machine}`,
    );
    console.log(
      `dropped ${dropped.id} (${dropped.account}: ${dropped.lanes} lanes, set by ${dropped.source})`,
    );
    return;
  }
  if (rest.length !== 2) throw new UsageError("fleet budget needs <account> <lanes>");
  const lanes = /** @type {number} */ (count("fleet budget", "<lanes>", rest[1]));
  const why = fableWhy(env, opts["--source"], opts["--hard"], opts["--why"] ?? "");
  const { store, by } = recordsStore(main, env);
  const accounts = accountsOf(digestsFor(main, env, null));
  /** @type {any} */
  let got = null;
  recordWrite(
    store,
    BUDGET_FILE,
    (t) => {
      got = setBudget(
        parseBudgets(t, BUDGET_FILE),
        {
          account,
          lanes,
          why,
          source: opts["--source"],
          by,
          at: new Date().toISOString(),
        },
        { accounts },
      );
      return renderBudgets(got.budgets);
    },
    `fleet: budget ${account} ${lanes} (${opts["--source"]}) from ${by.machine}`,
  );
  const b = got.budget;
  console.log(
    `${got.replaced ? "replaced" : "set"} ${b.id} ${b.account}: ${b.lanes} lane${b.lanes === 1 ? "" : "s"} (${b.source}, ${byText(by)}): ${b.why}`,
  );
}

/** The store for the views and `claims drop`: refused with none. */
function viewStore(/** @type {string} */ main, /** @type {Record<string, string | undefined>} */ env) {
  return recordsStore(main, env).store;
}

/** A view's `[--json] [--no-fetch]`, nothing else but what REST allows. */
function viewOptions(/** @type {string} */ verb, /** @type {string[]} */ args) {
  const { opts, rest } = options(verb, args, { "--json": "flag", "--no-fetch": "flag" });
  return { json: Boolean(opts["--json"]), fetch: !opts["--no-fetch"], rest };
}

/**
 * @typedef {{ file: string, record: import("./fleet-machine.mjs").MachineRecord | null,
 *   problem: string | null }} MachineFile
 */

/**
 * Every machine record, read or with its problem, by file name: before the cutover the
 * store's files (FETCH: fetch first); with `machines` in the marker the hub's rows, each
 * under the file name it would have. A hub that can't serve is a FleetError naming it.
 * OPTS inject the hub call, its env and log (hub-records.mjs).
 * @param {{ names: (o?: { fetch?: boolean }) => string[], read: (f: string, o?: { fetch?: boolean }) => string | null }} store
 * @param {boolean} fetch
 * @param {{ hub?: (op: string, args?: any) => any, env?: NodeJS.ProcessEnv,
 *   log?: (line: string) => void, fresh?: number }} [opts]
 * @returns {MachineFile[]}
 */
export function machineFiles(store, fetch, opts = {}) {
  const names = store.names({ fetch });
  /** @type {ReturnType<typeof listRecords>} */
  let listed;
  try {
    listed = listRecords({
      store,
      markerKind: "machines",
      kind: "machine",
      ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)),
    });
  } catch (e) {
    if (
      e instanceof HubDown ||
      e instanceof HubOld ||
      ["HubDown", "HubOld"].includes(/** @type {any} */ (e)?.name)
    )
      throw new FleetError(
        `the hub is down, and the machine records are read from it (${e instanceof Error ? e.message : e})`,
      );
    throw e;
  }
  /** @type {{ file: string, text: string | null }[]} */
  const texts =
    "rows" in listed
      ? listed.rows.map((r) => ({ file: machineFileFor(r.key), text: JSON.stringify(r.record) }))
      : names
          .filter((n) => n.endsWith(MACHINE_SUFFIX))
          .map((file) => ({ file, text: store.read(file, { fetch: false }) }));
  /** @type {MachineFile[]} */
  const out = [];
  for (const { file, text } of texts) {
    if (text === null) continue;
    try {
      out.push({ file, record: parseMachineRecord(text, file), problem: null });
    } catch (e) {
      if (!(e instanceof MachineRecordError)) throw e;
      out.push({ file, record: null, problem: e.message });
    }
  }
  return out;
}

/**
 * The machines view: one block per record in name order, one written over 60 minutes ago
 * (machinesNow leaves it out) marked stale, then a line per file that doesn't read. Pure.
 * @param {MachineFile[]} files @param {{ now: number }} opts
 */
export function formatMachines(files, { now }) {
  const good = files.filter((f) => f.record).map((f) => /** @type {any} */ (f.record));
  if (!files.length) return "no machine records in the inbox store";
  /** @type {string[]} */
  const blocks = [];
  for (const r of [...good].sort((a, b) => String(a.machine).localeCompare(String(b.machine)))) {
    const age = ago(r.at, now);
    const when = age === null ? "no time" : `${span(age)} ago`;
    const old = age === null || age > MACHINE_STALE_MS;
    const lines = [`${r.machine}  (${old ? `stale: written ${when}` : when})`];
    const load = r.load ?? {};
    lines.push(
      `  load: ${load.five ?? "?"} on ${load.cores ?? "?"} core${load.cores === 1 ? "" : "s"}${load.busy ? " (busy)" : ""}`,
    );
    const lanes = r.lanes ?? {};
    lines.push(
      `  lanes: ${lanes.running ?? 0} running, ${lanes.cap === null || lanes.cap === undefined ? "no cap" : `cap ${lanes.cap}`}`,
    );
    const accounts = r.accounts ?? [];
    lines.push(
      `  accounts: ${
        accounts.length
          ? accounts
              .map(
                (/** @type {any} */ a) =>
                  `${a.name} 5h ${pct(a.fiveHour)}, 7d ${pct(a.sevenDay)}${a.stalled ? ` (stalled${a.resetsAt ? `, resets ${ahead(a.resetsAt, now)}` : ""})` : ""}`,
              )
              .join("; ")
          : "none"
      }`,
    );
    lines.push(`  tags: ${(r.tags ?? []).length ? r.tags.join(", ") : "none"}`);
    const unready = (r.projects ?? []).filter((/** @type {any} */ p) => !p.ready);
    if (!unready.length) lines.push(`  unready: none`);
    else {
      lines.push(`  unready:`);
      for (const p of unready)
        lines.push(`    ${p.project}: ${(p.why ?? []).join("; ") || "no reason given"}`);
    }
    blocks.push(lines.join("\n"));
  }
  const bad = files.filter((f) => f.problem).map((f) => `can't read ${f.problem}`);
  return [...blocks, ...(bad.length ? [bad.join("\n")] : [])].join("\n\n");
}

/**
 * `machines drop <machine>` and `digest drop <project>`: one hub row of KIND deleted by
 * NAME, after the refusals in order: MARKERKIND not on the hub (the record is a store
 * file), the hub can't serve it, no such row, a row written inside STALE (a live writer's),
 * and a row rewritten between that check and the delete (the delete takes the time checked).
 * Each refusal is one FleetError line; the success line says what is left.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 * @param {{ verb: string, word: string, markerKind: string, kind: string, stale: number,
 *   noun: string, what: (name: string) => string }} spec
 */
function dropRow({ main, args, env }, { verb, word, markerKind, kind, stale, noun, what }) {
  const { rest } = options(verb, args, {});
  if (rest.length !== 1) throw new UsageError(`${verb} needs one <${word}>`);
  const name = rest[0];
  const again = `\`${toolCmd.prd} ${verb} ${name}\``;
  const store = viewStore(main, env);
  store.names({ fetch: true });
  if (liveBackend(store, markerKind) !== "hub")
    throw new FleetError(
      `nothing dropped: ${markerKind} are not on the hub, so ${what(name)} is a store file, which this command doesn't delete`,
    );
  const opts = { store, markerKind, kind, env: /** @type {NodeJS.ProcessEnv} */ (env), log: hubLog };
  const down = (/** @type {unknown} */ e) =>
    new FleetError(
      `the hub can't serve the ${markerKind} (${hubWhy(e)}): nothing dropped; see \`${toolCmd.prd} db status\`, then run ${again} again`,
    );
  let row;
  try {
    const listed = listRecords({ ...opts, fresh: 0 });
    row = "rows" in listed ? listed.rows.find((r) => r.key === name) : undefined;
  } catch (e) {
    if (unserved(e)) throw down(e);
    throw e;
  }
  if (!row) throw new FleetError(`nothing dropped: the hub holds no ${noun} for ${name}`);
  const age = ago(row.record?.at, Date.now());
  if (age !== null && age <= stale)
    throw new FleetError(
      `nothing dropped: ${what(name)} was written ${span(Math.max(age, 0))} ago, inside its ${stale / 60_000}-minute stale limit, so something still writes it; stop that dispatcher, then run ${again} after ${stale / 60_000} minutes`,
    );
  let r;
  try {
    r = dropRecord({ ...opts, key: name, ...(age === null ? {} : { notAfter: row.record.at }) });
  } catch (e) {
    if (unserved(e)) throw down(e);
    throw e;
  }
  if ("newer" in r)
    throw new FleetError(
      `nothing dropped: ${what(name)} was rewritten since; not dropped, so something still writes it; stop that dispatcher, then run ${again} after ${stale / 60_000} minutes`,
    );
  if (!("deleted" in r) || r.deleted === null)
    throw new FleetError(`nothing dropped: the hub holds no ${noun} for ${name}`);
  console.log(`dropped ${what(name)}; its claims and other rows are left (${toolCmd.prd} fleet claims)`);
}

/** `digest drop <project>`. @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx */
function digest(ctx) {
  if (ctx.args[0] !== "drop") throw new UsageError("fleet digest takes only drop <project>");
  dropRow(
    { ...ctx, args: ctx.args.slice(1) },
    {
      verb: "fleet digest drop",
      word: "project",
      markerKind: "digests",
      kind: "digest",
      stale: STALE_MS,
      noun: "digest",
      what: (name) => `${name}'s digest`,
    },
  );
}

/** `machines [--json] [--no-fetch]` and `machines drop <machine>`. @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx */
function machines({ main, args, env }) {
  if (args[0] === "drop")
    return dropRow(
      { main, args: args.slice(1), env },
      {
        verb: "fleet machines drop",
        word: "machine",
        markerKind: "machines",
        kind: "machine",
        stale: MACHINE_STALE_MS,
        noun: "machine record",
        what: (name) => `${name}'s machine record`,
      },
    );
  const { json, fetch, rest } = viewOptions("fleet machines", args);
  if (rest.length) throw new UsageError(`fleet machines: unexpected ${rest.join(" ")}`);
  const files = machineFiles(viewStore(main, env), fetch, { env });
  if (json)
    console.log(
      JSON.stringify(
        files.flatMap((f) => (f.record ? [f.record] : [])),
        null,
        2,
      ),
    );
  else console.log(formatMachines(files, { now: Date.now() }));
}

/**
 * The claims view: one line per claim by project and topic, a stale one marked. Pure.
 * @param {import("./fleet-claims.mjs").Claims} claims @param {{ now: number }} opts
 */
export function formatClaims(claims, { now }) {
  if (!claims.claims.length) return "no claims";
  const since = (/** @type {string} */ iso) => {
    const a = ago(iso, now);
    return a === null ? "at no time" : `${span(a)} ago`;
  };
  return [...claims.claims]
    .sort((a, b) => claimName(a).localeCompare(claimName(b)))
    .map(
      (c) =>
        `${claimName(c)}: ${c.state} on ${c.machine}${c.account ? ` (${c.account})` : ""}, claimed ${since(c.at)}, ${c.state === "landed" ? "landed" : "renewed"} ${since(c.renewedAt)}${staleClaim(c, now) ? " (stale)" : ""}`,
    )
    .join("\n");
}

/**
 * The claims the view lists: before the cutover the store's file (FETCH: fetch first); on
 * the hub its list (saved to the dispatcher's cache), or with the hub unable to serve the
 * cache's last list, `cachedAt` its write time (null with none saved) and `why` the hub's
 * error. OPTS inject the hub call, the cache folder and the env.
 * @param {{ names: (opts?: { fetch?: boolean }) => string[], read: (file: string, opts?: { fetch?: boolean }) => string | null }} store
 * @param {{ fetch?: boolean, hub?: (op: string, args?: any) => any, dir?: string,
 *   env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ from: "git" | "hub" | "cache", claims: import("./fleet-claims.mjs").Claims,
 *   cachedAt?: number | null, why?: string }}
 */
export function claimsListed(store, { fetch = true, hub, dir, env = process.env } = {}) {
  const names = store.names({ fetch });
  if (liveBackend(store, "claims") !== "hub") {
    try {
      return {
        from: "git",
        claims: parseClaims(names.includes(CLAIMS_FILE) ? store.read(CLAIMS_FILE, { fetch: false }) : null),
      };
    } catch (e) {
      if (e instanceof ClaimsError) throw new FleetError(e.message);
      throw e;
    }
  }
  const folder = dir ?? cacheDir(env);
  try {
    const got = (hub ?? defaultHub(env))("claims.list", null);
    saveClaims(got, { dir: folder });
    return { from: "hub", claims: got };
  } catch (e) {
    if (!(
      e instanceof HubDown ||
      e instanceof HubOld ||
      ["HubDown", "HubOld"].includes(/** @type {any} */ (e)?.name)
    ))
      throw e;
    const file = join(folder, CLAIMS_CACHE);
    let raw = null;
    let cachedAt = null;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
      cachedAt = statSync(file).mtimeMs;
    } catch {
      // No cache saved (or none that reads): an empty list, said so.
    }
    const list = Array.isArray(raw?.claims) ? raw.claims : [];
    return {
      from: "cache",
      claims: { v: 1, claims: list },
      cachedAt,
      why: e instanceof Error ? e.message : String(e),
    };
  }
}

/** The cache line of a LISTED from the cache, else null. Pure. @param {ReturnType<typeof claimsListed>} listed @param {{ now: number }} opts */
export function cacheNote(listed, { now }) {
  if (listed.from !== "cache") return null;
  const age =
    listed.cachedAt === null || listed.cachedAt === undefined
      ? "none saved on this machine"
      : `saved ${span(Math.max(0, now - listed.cachedAt))} ago`;
  return `the hub can't serve the claims (${listed.why}): the dispatcher's last list, ${age}`;
}

/**
 * `claims [--json] [--no-fetch]` and `claims drop <project>/<topic>`, one store write (or
 * one hub edit after the cutover).
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function claims({ main, args, env }) {
  if (args[0] === "drop") {
    const { rest } = options("fleet claims drop", args.slice(1), {});
    const m = rest.length === 1 ? /^([^/\s]+)\/([^/\s]+)$/.exec(rest[0]) : null;
    if (!m) throw new UsageError("fleet claims drop needs one <project>/<topic>");
    const { store, by } = recordsStore(main, env);
    store.names({ fetch: true });
    let r;
    try {
      r = dropIn(store, { project: m[1], topic: m[2], by: by.machine }, { env, log: () => {} });
    } catch (e) {
      if (e instanceof ClaimsError) throw new FleetError(e.message);
      throw e;
    }
    if (r.written === false)
      throw new FleetError(
        `the claims live on the hub and it can't serve them: nothing dropped; see \`${toolCmd.prd} db status\`, then run \`${toolCmd.prd} fleet claims drop ${rest[0]}\` again`,
      );
    if (!r.holder) throw new FleetError(`no claim on ${rest[0]}`);
    console.log(`dropped the claim on ${rest[0]} (${r.holder.state} on ${r.holder.machine})`);
    return;
  }
  const { json, fetch, rest } = viewOptions("fleet claims", args);
  if (rest.length) throw new UsageError(`fleet claims: unexpected ${rest.join(" ")}`);
  const listed = claimsListed(viewStore(main, env), { fetch, env });
  const now = Date.now();
  const note = cacheNote(listed, { now });
  if (json) {
    if (note) console.error(note);
    console.log(JSON.stringify(listed.claims.claims, null, 2));
  } else
    console.log(
      note ? `${note}\n${formatClaims(listed.claims, { now })}` : formatClaims(listed.claims, { now }),
    );
}

/**
 * `queue [--json]`: the queue with this machine's verdict on each entry, from the store's
 * last fetched copy.
 * @param {{ main: string, args: string[], env: Record<string, string | undefined> }} ctx
 */
function queue({ main, args, env }) {
  const { opts, rest } = options("fleet queue", args, { "--json": "flag" });
  if (rest.length) throw new UsageError(`fleet queue: unexpected ${rest.join(" ")}`);
  const store = viewStore(main, env);
  const now = Date.now();
  let got;
  try {
    got = queueNow({ store, env, now, log: hubLog });
  } catch (e) {
    if (e instanceof ClaimsError || e instanceof RecordError) throw new FleetError(e.message);
    throw e;
  }
  const rows = verdictsHere(got.queue, {
    store,
    records: got.records,
    machine: machineName(env),
    config: loadMachineConfig({ env }),
    env,
    now,
  });
  if (opts["--json"])
    console.log(
      JSON.stringify(
        rows.map(({ entry, verdict }) => ({ ...entry, here: verdict })),
        null,
        2,
      ),
    );
  else console.log(formatQueue(rows, { now }));
}

/** The verbs after `fleet`, by name; the view takes any other first argument. */
export const VERBS =
  /** @type {Record<string, (ctx: { main: string, args: string[], env: Record<string, string | undefined> }) => void>} */ ({
    answer,
    brief,
    budget,
    claims,
    digest,
    machines,
    prefer,
    prefs,
    "prompt-lines": promptLinesVerb,
    queue,
    rank,
    ranks,
    ready: ({ args, env }) => {
      const r = readyCli(args, { env });
      for (const line of r.out) console.log(line);
      for (const line of r.err) console.error(line);
      process.exitCode = r.code;
    },
    help: ({ args }) => {
      if (args.length) throw new UsageError(`fleet help takes no arguments`);
      console.log(USAGE);
    },
  });

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : undefined;
  const args = i >= 0 ? [...argv.slice(0, i), ...argv.slice(i + 2)] : argv;
  const fail = (/** @type {string} */ msg, code = 1) => {
    console.error(`${toolCmd.prd}: fleet: ${msg.replace(/\n/g, "; ")}`);
    process.exit(code);
  };
  try {
    if (!main) throw new UsageError(`--main <main checkout> is required (run this through ${toolCmd.prd})`);
    const verb = args[0] !== undefined && Object.hasOwn(VERBS, args[0]) ? VERBS[args[0]] : null;
    if (verb) verb({ main, args: args.slice(1), env: process.env });
    else view({ main, args, env: process.env });
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`${toolCmd.prd}: fleet: ${e.message}\n${USAGE}`);
      process.exit(2);
    }
    if (
      e instanceof FleetError ||
      e instanceof StoreError ||
      e instanceof MachineConfigError ||
      e instanceof ConfigError
    )
      fail(/** @type {Error} */ (e).message);
    if (unserved(e)) fail(`the hub is down or too old (${hubWhy(e)})`);
    throw e;
  }
}
