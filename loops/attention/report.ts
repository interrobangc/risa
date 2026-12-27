// risa report: one route for a session to report a tooling fault or an inefficiency
// (self-healing). The report goes, in one fixed form, to a backlog session through the
// send it is handed (ReportPorts): the project's own, or with --risa Risa's own,
// named by the machine config's repo whose config sets `tool.self` (the own one when
// this project is it; refused, saying why, when no such repo is set up). --upstream
// also files an ask report (`createAsk`, kind `report`) under the topic
// `upstream`, so the user hears it through the digest; it is never pushed.
//
//   risa report "<what>" [--kind fault|inefficiency] [--evidence "<text>"]
//     [--workaround "<text>"] [--risa] [--upstream] [--session <s>] [--main <m>]
//   risa report file <message id> | "<what>" …   files one in the backlog (report-file.ts)
//
// Each send appends a `report` event to the run log (the log it is handed;
// RISA_RUN_LOG, else the main checkout's .loops/.run-log.jsonl): report (the kind),
// hash, target, session, machine. A report whose hash (of kind, what and target, never
// the evidence or workaround) matches one from the same machine in the last 24 hours
// sends nothing and prints `already reported <when>` (exit 0). A target that can't be
// reached is named and exits 1, with nothing filed or logged; the session carries on.
// A what carrying a machine signal's tag (`[signal <key>]`, signal.ts) also folds Risa's
// running version (its package.json) into the hash: once a day per release, so a signal
// firing again after a fix ships is heard at once; an untagged hash is as it was.
//
// The session is --session, else RISA_SESSION_NAME, else RISA_SESSION, else the
// worktree's name, else `main`. The main checkout is --main, else the current folder's;
// the asks folder RISA_ASKS_DIR, else the main checkout's .loops/.asks. Pure:
// reportMessage, reportTarget, isDuplicate, reportHash. The command is a front, which hands in the
// ports; this module and its folder run no process for it.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { UPSTREAM_TOPIC } from "./ask-record.ts";
import { createAsk } from "./asks.ts";
import { asksDirOf } from "./asks-store.ts";
import { age } from "../shared/age.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import {
  CONFIG_NAME,
  ConfigError,
  checkoutRoot,
  configIn,
  configPath,
  loadConfig,
  storeNameOf,
  toolCmd,
} from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { configFor, loadMachineConfig, mainOf } from "../config/machine.ts";
import { MessageError } from "../messaging/door.ts";
import { ReportError } from "./report-error.ts";
import { releaseOf } from "../shared/this-release.ts";
import { isReleaseVersion } from "../shared/versions.ts";
import { StoreError } from "../store/private-store-read.ts";

/** The report kinds; the first is the default. */
export const KINDS = ["fault", "inefficiency"];

/** How long a sent report holds back the same one, in ms. */
export const DEDUPE_MS = 86_400_000;

/** What a report needs of others, handed in by whoever runs one. */
export type ReportPorts = {
  /** A message to PROJECT's backlog as SESSION, by MAIN's checkout and ENV: the line saying where it went. Throws when it can't be reached. */
  send(message: {
    main: string;
    project: string;
    text: string;
    session: string;
    env: Record<string, string | undefined>;
  }): string;
  /** The run log FILE: its events, and one more. */
  log: {
    read(file: string): Record<string, any>[];
    append(file: string, kind: string, fields: Record<string, unknown>, opts: { now: Date }): unknown;
  };
};

const fold = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/**
 * The report's text, in the one form a backlog session reads: a head line with its
 * kind and reporter, then what, the evidence and the workaround, one line each.
 */
export function reportMessage({
  kind,
  what,
  evidence,
  workaround,
  session,
  project,
}: {
  kind: string;
  what: string;
  evidence?: string | null;
  workaround?: string | null;
  session: string;
  project: string;
}): string {
  return [
    `Report (${kind}) from ${session} in ${project}`,
    `What: ${fold(what)}`,
    `Evidence: ${fold(evidence) || "none given"}`,
    `Workaround: ${fold(workaround) || "none"}`,
  ].join("\n");
}

/**
 * Whose backlog a report goes to: the own project's, or with RISA, Risa's own, named by
 * the repo in REPOS (the machine config's, each with its loaded config) whose config sets
 * `tool.self`; the own one when CONFIG sets it. Refused, with the reason, when RISA finds
 * no such repo.
 */
export function reportTarget({
  config,
  risa = false,
  repos = [],
}: {
  config: Record<string, any>;
  risa?: boolean;
  repos?: { path: string; config: Record<string, any> }[];
}): { project: string; risa: boolean } | { refused: string } {
  const own = storeNameOf(config);
  if (!risa || config.tool?.self === true) return { project: own, risa: false };
  const tool = repos.find((r) => r.config?.tool?.self === true);
  if (!tool)
    return {
      refused:
        "--risa: no repo in the machine config sets `tool.self`, so Risa's own backlog isn't set up on this machine; report it to this project's backlog without --risa",
    };
  return { project: storeNameOf(tool.config), risa: true };
}

/** A machine signal's tag in a text, `[signal <key>]`, the key free of whitespace and `]` (signal.ts). */
export const SIGNAL_TAG = /\[signal ([^\]\s]+)\]/;

/**
 * The dedupe hash: kind, what (whitespace folded) and target; a what with a signal tag
 * adds VERSION (else Risa's running one), so a new release reports it again.
 */
export function reportHash({
  kind,
  what,
  target,
  version,
}: {
  kind: string;
  what: string;
  target: string;
  version?: string | null;
}): string {
  const base = `${kind}\n${fold(what)}\n${target}`;
  const text = SIGNAL_TAG.test(what) ? `${base}\nRisa ${version ?? releaseOf() ?? "unknown"}` : base;
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * The run log's `report` entry from MACHINE with HASH in the 24 hours before NOW, the
 * latest one, or null. ENTRIES: the run log's events.
 */
export function isDuplicate(
  entries: Record<string, any>[],
  { hash, machine, now }: { hash: string; machine: string; now: number },
): Record<string, any> | null {
  let hit: Record<string, any> | null = null;
  for (const e of entries) {
    if (e?.kind !== "report" || e.hash !== hash || e.machine !== machine) continue;
    const at = Date.parse(e.time);
    if (!Number.isFinite(at) || now - at >= DEDUPE_MS || at > now) continue;
    if (!hit || at > Date.parse(hit.time)) hit = e;
  }
  return hit;
}

// ---- the command ---------------------------------------------------------------

const USAGE = `usage: ${toolCmd.prd} report "<what>" [--kind ${KINDS.join("|")}] [--evidence "<text>"] [--workaround "<text>"] [--risa] [--upstream]`;

export const FILE_USAGE = `usage: ${toolCmd.prd} report file <message id> | "<what>" [--kind …] [--evidence …] [--workaround …] [--prd <fix topic>] [--on <item id> | --new] [--risa]`;

/** Both commands' usage. */
export const reportUsage = (): string => `${USAGE}\n${FILE_USAGE}`;

/** The release versions in TEXT that follow PREFIX, each word read whole but for a sentence's full stop. */
const versionsAfter = (prefix: string, text: string): string[] =>
  [...text.matchAll(new RegExp(String.raw`\b${prefix}(\d[\w.+-]*)`, "g"))]
    .map((m) => (m[1] ?? "").replace(/\.+$/, ""))
    .filter(isReleaseVersion);

/** The release EVIDENCE says Risa ran as, `Risa <version>`, or null. */
const risaIn = (evidence: string): string | null => versionsAfter("Risa v?", evidence)[0] ?? null;

/** The release EVIDENCE names as its reporter's: `Risa <version>`, else the only `v<version>` in it, or null. */
export function versionIn(evidence: string): string | null {
  const all = new Set(versionsAfter("v", evidence));
  return risaIn(evidence) ?? (all.size === 1 ? ([...all][0] ?? null) : null);
}

/** The fields of a report's text as reportMessage writes it, or null when it isn't one. */
export function parseReport(text: string) {
  const m = /^Report \(([^)\n]+)\) from (\S+) in (.+)\nWhat: (.+)\nEvidence: (.*)\nWorkaround: (.*)/.exec(
    text,
  );
  if (!m) return null;
  const [, kind = "", session = "", project = "", what = "", evidence = "", workaround = ""] = m;
  return { kind, session, project, what, evidence, workaround };
}

/** The arguments: what, and the flags. */
export function parseArgs(argv: string[]) {
  const opts: {
    kind: string;
    evidence: string | null;
    workaround: string | null;
    risa: boolean;
    upstream: boolean;
  } = { kind: KINDS[0], evidence: null, workaround: null, risa: false, upstream: false };
  let session: string | null = null;
  let main: string | null = null;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new ReportError(`${a} needs a value; ${USAGE}`);
      return v;
    };
    if (a === "--kind") opts.kind = value();
    else if (a === "--evidence") opts.evidence = value();
    else if (a === "--workaround") opts.workaround = value();
    else if (a === "--session") session = value();
    else if (a === "--main") main = value();
    else if (a === "--risa") opts.risa = true;
    else if (a === "--upstream") opts.upstream = true;
    else if (a.startsWith("--")) throw new ReportError(`unknown flag ${a}; ${USAGE}`);
    else rest.push(a);
  }
  if (!KINDS.includes(opts.kind))
    throw new ReportError(`--kind is one of ${KINDS.join(", ")}, not ${opts.kind}`);
  if (rest.length !== 1 || !rest[0].trim()) throw new ReportError(`name what broke, once, quoted; ${USAGE}`);
  return { ...opts, what: rest[0], session, main };
}

/** The machine config's repos with their configs (a repo whose config won't load is left out). */
export function machineRepos(
  env: Record<string, string | undefined>,
): { path: string; config: Record<string, any> }[] {
  const machine = loadMachineConfig({ env });
  if (!machine) return [];
  return machine.repos.flatMap((r: { path: string }) => {
    try {
      const path = configIn(r.path) ?? join(r.path, CONFIG_NAME);
      return [{ path: r.path, config: loadConfig({ path, env }).config }];
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      return [];
    }
  });
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The checkout `report` runs in: its top (null outside one), its main checkout, its config, and ENV naming that. */
export function reportPlace({
  main: named,
  env,
  cwd,
}: {
  main: string | null;
  env: Record<string, string | undefined>;
  cwd: string;
}) {
  const top = checkoutRoot(cwd);
  const main = named ?? (top ? (mainOf(top) ?? top) : null);
  if (!main) throw new ReportError("not in a project's checkout: run it from one (or pass --main)");
  // The project's config, as the send's facts read it (RISA_CONFIG, set here when unset).
  // A found RISA_CONFIG naming another or a removed checkout gives way to the current
  // directory's checkout's (configPath); a pin stays, and fails loudly if missing (RISA-1917).
  const configFile = env.RISA_CONFIG ? configPath(env, cwd) : configFor({ top: top ?? main, main });
  const runEnv: Record<string, string | undefined> = { ...env, RISA_CONFIG: configFile };
  const loaded = loadConfig({ path: configFile, env: runEnv });
  return { top, main, loaded, config: loaded.config as Record<string, any>, env: runEnv };
}

/** Who reports: the session named in ARGS or ENV, else the worktree's name, else `main`. */
export const reporter = (
  session: string | null,
  { top, main, env }: { top: string | null; main: string; env: Record<string, string | undefined> },
): string =>
  session ||
  env.RISA_SESSION_NAME?.trim() ||
  env.RISA_SESSION?.trim() ||
  (top && real(top) !== real(main) ? basename(top) : "main");

/**
 * Run `report` with ARGV through PORTS; returns the lines it prints. Throws a ReportError on a refusal.
 * VERSION stands in for Risa's running one in a signal's hash (tests). Not OWN: another's report passed on,
 * whose release isn't this one's to name.
 */
export function runReport(
  argv: string[],
  {
    ports,
    env = process.env,
    cwd = process.cwd(),
    now = Date.now(),
    version = null,
    own = true,
  }: {
    ports: ReportPorts;
    env?: Record<string, string | undefined>;
    cwd?: string;
    now?: number;
    version?: string | null;
    own?: boolean;
  },
): string[] {
  const args = parseArgs(argv);
  const { top, main, config, env: runEnv } = reportPlace({ main: args.main, env, cwd });
  const target = reportTarget({ config, risa: args.risa, repos: args.risa ? machineRepos(runEnv) : [] });
  if ("refused" in target) throw new ReportError(target.refused);
  const session = reporter(args.session, { top, main, env: runEnv });
  const machine = machineName(runEnv);
  const hash = reportHash({ kind: args.kind, what: args.what, target: target.project, version });
  const log = runLogIn(env, join(main, ".loops"));
  const dup = isDuplicate(ports.log.read(log), { hash, machine, now });
  if (dup)
    return [
      `already reported ${age(dup.time, now)} ago (to ${dup.target}, by ${dup.session}): nothing sent; it holds 24 hours`,
    ];
  // `--risa` says the fault is in the Risa that runs here: its backlog tells by the release whether a fix had
  // reached it (report-file.ts; RISA-5462).
  const running = own && args.risa && !risaIn(args.evidence ?? "") ? releaseOf() : null;
  const evidence = [args.evidence, running && `Risa ${running}`].filter(Boolean).join("; ");
  const text = reportMessage({ ...args, evidence, session, project: storeNameOf(config) });
  const out: string[] = [];
  try {
    out.push(ports.send({ main, project: target.project, text, session, env: runEnv }));
  } catch (e) {
    if (e instanceof MessageError || e instanceof StoreError)
      throw new ReportError(
        `${target.project} can't be reached: ${e.message.replace(/\n/g, "; ")}; nothing filed, carry on`,
      );
    throw e;
  }
  if (args.upstream) {
    const dir = asksDirOf(main, env);
    const ask = createAsk(dir, { kind: "report", topic: UPSTREAM_TOPIC, text, session, now });
    out.push(`filed ask report ${ask.id} under ${UPSTREAM_TOPIC}`);
  }
  ports.log.append(
    log,
    "report",
    { report: args.kind, hash, target: target.project, session, machine },
    { now: new Date(now) },
  );
  return out;
}
