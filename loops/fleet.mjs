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
// shows each one not yet applied and each refused one under its project.
import { join } from "node:path";
import { StoreError, findStoreRepo, storeFor, storeProjects } from "../backlog/inbox-store.mjs";
import { span } from "./asks.mjs";
import { CONFIG_NAME, ConfigError, configIn, inboxStore, loadConfig, toolCmd } from "./config.mjs";
import {
  FleetError as AnswerError,
  addAnswer,
  answersFileFor,
  byText,
  parseAnswers,
  renderAnswers,
  resolveReply,
} from "./fleet-asks.mjs";
import { runClaude, writeBrief } from "./fleet-brief.mjs";
import { DigestError, parseDigest, statusFileFor } from "./fleet-digest.mjs";
import { machineName } from "./home.mjs";
import { isMain } from "./is-main.mjs";
import { MachineConfigError, loadMachineConfig } from "./machine.mjs";
import { storeNameOf } from "./peers.mjs";

/** A digest older than this is marked stale. */
export const STALE_MS = 45 * 60_000;
/** A status file's suffix: `<project>.status.json`. */
const STATUS_SUFFIX = ".status.json";
/** An answers file's suffix: `<project>.answers.json` (fleet-asks.mjs). */
const ANSWERS_SUFFIX = ".answers.json";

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

/**
 * @typedef {import("./fleet-digest.mjs").Digest} Digest
 * @typedef {{ store: string | null, projects: Record<string, Digest>, problems: string[],
 *   outside: string[], answers?: Record<string, import("./fleet-asks.mjs").Answers> }} Fleet
 */

/**
 * The fleet: the store's digests by project, a line per file that doesn't read, and the
 * machine config's repos with no inbox store. `store` null: there is none.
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
  for (const file of names.filter((n) => n.endsWith(ANSWERS_SUFFIX))) {
    try {
      answers[file.slice(0, -ANSWERS_SUFFIX.length)] = parseAnswers(store.read(file, { fetch: false }), file);
    } catch (e) {
      if (!(e instanceof AnswerError)) throw e;
      problems.push(e.message);
    }
  }
  for (const file of names.filter((n) => n.endsWith(STATUS_SUFFIX))) {
    const text = store.read(file, { fetch: false });
    if (text === null) continue;
    try {
      projects[file.slice(0, -STATUS_SUFFIX.length)] = parseDigest(text, file);
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
      problems.push(e.message);
    }
  }
  return { store: repo, projects, problems, outside, answers };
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
        `    ${a.id}${where ? ` (${where})` : ""}: ${a.text}${extra.length ? ` [${extra.join("; ")}]` : ""}`,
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
      for (const i of list)
        lines.push(
          `    ${[i.id, i.type, i.status, i.topic].filter(Boolean).join("  ")}${i.title ? `  ${i.title}` : ""}`,
        );
    }
    if (d.cut?.length) lines.push(`  cut to fit: ${d.cut.join(", ")}`);
  }
  return lines;
}

/**
 * The fleet's text. Pure. With PROJECT, that project's block alone, with its charter's
 * text and its item list (the caller refuses a project with no digest).
 * @param {Fleet} fleet @param {{ now?: number, project?: string | null }} [opts]
 */
export function formatFleet(fleet, { now = Date.now(), project = null } = {}) {
  if (project) {
    const d = fleet.projects[project];
    return d ? block(project, d, now, true, fleet.answers?.[project]).join("\n") : `no digest for ${project}`;
  }
  const names = Object.keys(fleet.projects).sort();
  const out = names.length
    ? names.map((n) => block(n, fleet.projects[n], now, false, fleet.answers?.[n]).join("\n"))
    : ["no project has written a digest to the inbox store yet"];
  const tail = [
    ...fleet.problems.map((p) => `unreadable: ${p}`),
    ...(fleet.outside.length ? [`not in the fleet (no inbox store): ${fleet.outside.join(", ")}`] : []),
  ];
  return [...out, ...(tail.length ? [tail.join("\n")] : [])].join("\n\n");
}

// ---- CLI ---------------------------------------------------------------------

class UsageError extends Error {}
class FleetError extends Error {}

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
  const text = store.read(statusFile);
  let digest = null;
  try {
    digest = text === null ? null : parseDigest(text, statusFile);
  } catch (e) {
    if (!(e instanceof DigestError)) throw e;
    throw new FleetError(`not filed: ${project}'s digest can't be read: ${e.message}`);
  }
  const by = {
    machine: machineName(env),
    project: config ? storeNameOf(config) : null,
    session: env.RISA_SESSION || null,
  };
  const file = answersFileFor(project);
  const kind = /** @type {"answer" | "done"} */ (done ? "done" : "answer");
  const reply = words.join(" ");
  /** @type {number | null} */
  let n = null;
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

/** The verbs after `fleet`, by name; the view takes any other first argument. */
export const VERBS =
  /** @type {Record<string, (ctx: { main: string, args: string[], env: Record<string, string | undefined> }) => void>} */ ({
    answer,
    brief,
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
    throw e;
  }
}
