// `risa report file`: one report, or a fault of the session's own in words, filed in this
// project's backlog, ending in exactly one place.
//
//   report file <message id> | "<what>" [--kind, --evidence, --workaround] [--prd <fix topic>]
//     [--on <item id> | --new] [--risa]
//
// A sure match (`backlog similar --json`'s `exact`: the same title or signal tag, never the
// score) that is open gets a note; a finished one is reopened, unless its commit isn't in the release
// the evidence names (`Risa <version>`, or the only version in it): the fix hasn't reached the reporter,
// and it gets a note. When that can't be told, a report tagged `[signal <key>]` gets a note, any other reopens. Look-alikes alone, a dropped
// match or several finished ones file nothing and are listed (exit 3): --on names the item,
// --new says there is none. No match adds a triaged bug to --prd. With --risa, outside Risa's own
// repository, the report is forwarded to Risa's backlog and nothing is filed here.
//
// The message is marked done last. Each note names the message and its sender (`Report m12 (…) from … in …`), so a rerun
// after a crash finds it and only finishes. The backlog files it (backlog/report-filing.ts), in this
// process; what it says must be told is sent through the ports.
import { BacklogError, fileReport } from "../../backlog/door.ts";
import { storeNameOf } from "../config/config.ts";
import { listMessages, markDone, ownMailbox } from "../messaging/door.ts";
import {
  FILE_USAGE,
  KINDS,
  SIGNAL_TAG,
  machineRepos,
  parseReport,
  reportPlace,
  reporter,
  runReport,
} from "./report.ts";
import { ReportError } from "./report-error.ts";
import type { ReportPorts } from "./report.ts";
import type { Match, Notice } from "../../backlog/door.ts";

type Env = Record<string, string | undefined>;
type Fault = { kind: string; what: string; evidence: string; workaround: string; session: string };
type Outcome = { lines: string[]; code: number };

const VALUED = ["kind", "evidence", "workaround", "prd", "on", "session", "main"] as const;

function parseArgs(argv: string[]) {
  const opts: Partial<Record<(typeof VALUED)[number], string>> & { new?: boolean; risa?: boolean } = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const name = a.startsWith("--") ? a.slice(2) : null;
    const valued = VALUED.find((v) => v === name);
    if (valued) {
      const v = argv[++i];
      if (v === undefined) throw new ReportError(`${a} needs a value; ${FILE_USAGE}`);
      opts[valued] = v;
    } else if (name === "new" || name === "risa") opts[name] = true;
    else if (name) throw new ReportError(`unknown flag ${a}; ${FILE_USAGE}`);
    else rest.push(a);
  }
  if (rest.length !== 1 || !rest[0]!.trim())
    throw new ReportError(`name one report's message id, or the fault, once, quoted; ${FILE_USAGE}`);
  const ref = rest[0]!.trim();
  const id = /^m\d+$/.test(ref) ? ref : null;
  if (opts.on && opts.new)
    throw new ReportError("--on names the item it is, --new says there is none: give one");
  if (opts.risa && (opts.on || opts.new || opts.prd))
    throw new ReportError("--risa files nothing here: drop --on, --new and --prd");
  if (id && (opts.kind || opts.evidence || opts.workaround))
    throw new ReportError(`${id} has its own kind, evidence and workaround: drop yours`);
  if (opts.kind && !KINDS.includes(opts.kind))
    throw new ReportError(`--kind is one of ${KINDS.join(", ")}, not ${opts.kind}`);
  return { ...opts, id, what: ref };
}

/** What filing a report needs of others, beside the report's own. */
export type FilePorts = ReportPorts & {
  /** The backlog's notices, sent. */
  notices(list: Notice[]): void;
  /** Whether COMMIT is in the release VERSION of Risa's repository REPO; null when that can't be told. */
  released(commit: string, version: string, repo: string): boolean | null;
};

/** The release EVIDENCE names: `Risa <version>`, else the only `v<version>` in it, or null. */
function versionIn(evidence: string): string | null {
  const plain = (v: string | undefined) => v?.replace(/[.-]+$/, "") ?? null;
  const named = plain(/\bRisa v?(\d+\.\d+\.\d+[\w.-]*)/.exec(evidence)?.[1]);
  if (named) return named;
  const all = new Set([...evidence.matchAll(/\bv(\d+\.\d+\.\d+[\w.-]*)/g)].map((m) => plain(m[1])));
  return all.size === 1 ? ([...all][0] ?? null) : null;
}

const lineOf = (m: Match) =>
  `  ${m.id}  ${m.status}${m.archived ? " (archived)" : ""}${m.exact ? `, the same ${m.exact}` : ""}  ${m.title}`;

/** Run `report file` with ARGV through PORTS: the lines it prints and its exit code. Throws a ReportError on a refusal. */
export async function runReportFile(
  argv: string[],
  { ports, env = process.env, cwd = process.cwd() }: { ports: FilePorts; env?: Env; cwd?: string },
): Promise<Outcome> {
  const args = parseArgs(argv);
  const place = reportPlace({ main: args.main ?? null, env, cwd });
  const { main, config, env: runEnv } = place;
  const own = storeNameOf(config);
  const inRisa = config.tool?.self === true;

  const box = ownMailbox(main, runEnv);
  let fault: Fault;
  let from = own;
  if (args.id) {
    const m = listMessages(box).find((x) => x.id === args.id);
    if (!m) throw new ReportError(`no undone message ${args.id}: it is done already, or not this project's`);
    const report = parseReport(m.text);
    if (!report) throw new ReportError(`${args.id} isn't a report: answer it or mark it done yourself`);
    fault = report;
    from = m.from?.project ?? report.project;
  } else
    fault = {
      kind: args.kind ?? KINDS[0]!,
      what: args.what,
      evidence: args.evidence ?? "",
      workaround: args.workaround ?? "",
      session: reporter(args.session ?? null, place),
    };
  /** The message marked done: always the last step. */
  const finish = (...lines: string[]): Outcome => {
    if (args.id) markDone(box, args.id);
    return { lines: args.id ? [...lines, `${args.id} done`] : lines, code: 0 };
  };

  if (args.risa && !inRisa) {
    const { kind, what, evidence, workaround, session } = fault;
    const said = ["--kind", kind, "--evidence", evidence, "--workaround", workaround, "--session", session];
    return finish(...runReport([what, ...said, "--main", main, "--risa"], { ports, env: runEnv, cwd }));
  }

  const head = `Report ${args.id ? `${args.id} ` : ""}(${fault.kind}) from ${fault.session} in ${from}`;
  const said = `${head}: ${fault.what}. Evidence: ${fault.evidence || "none given"}. Workaround: ${fault.workaround || "none"}.`;
  /** Whether the item's fix has reached this reporter: its release has it. Not known: no for a signal, which comes by itself; yes for any other. */
  const reached = (commit: string): boolean => {
    const risa = machineRepos(runEnv).find((r) => r.config?.tool?.self === true)?.path ?? null;
    const repo = inRisa ? main : risa;
    const version = versionIn(fault.evidence);
    const has = commit && version && repo ? ports.released(commit, version, repo) : null;
    return has ?? !SIGNAL_TAG.test(fault.what);
  };
  let ended: ReturnType<typeof fileReport>;
  try {
    ended = fileReport(
      place.loaded,
      cwd,
      {
        title: fault.what,
        note: said,
        marker: args.id ? head : undefined,
        item: args.new ? "new" : args.on,
        topic: args.prd,
        // Another project's report in Risa's own backlog: that project hears when the fix ships.
        notify: inRisa && from !== own ? from : undefined,
        reached,
        unreached: " Its fix isn't known to be in that release, so this is a note, not a reopen.",
      },
      { env: runEnv },
    );
  } catch (e) {
    if (!(e instanceof BacklogError)) throw e;
    throw new ReportError(`${e.message}${args.id ? `\n${args.id} is still undone: run this again` : ""}`);
  }
  ports.notices(ended.notices);
  const { filed } = ended;
  switch (filed.end) {
    case "had":
      return finish(`${filed.item} already has it`);
    case "noted":
      return finish(`noted on ${filed.item.id} (${filed.item.status}): ${filed.item.title}`);
    case "reopened":
    case "added":
      return finish(...filed.lines);
    case "no-item":
      throw new ReportError(`no item ${filed.item}; nothing filed`);
    case "no-topic":
      throw new ReportError("a new item needs its fix topic: add --prd <fix topic>; nothing filed");
    case "alike":
      return {
        lines: [
          "Nothing filed: it may be one of these.",
          ...filed.matches.map(lineOf),
          `Run it again with --on <id> when it is one of them, or --new --prd <fix topic> when it is none.`,
        ],
        code: 3,
      };
  }
}
