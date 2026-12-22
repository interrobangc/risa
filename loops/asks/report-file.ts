// `risa report file`: one report, or a fault of the session's own in words, filed in this
// project's backlog, ending in exactly one place.
//
//   report file <message id> | "<what>" [--kind, --evidence, --workaround] [--prd <fix topic>]
//     [--on <item id> | --new] [--risa]
//
// A sure match (`backlog similar --json`'s `exact`: the same title or signal tag, never the
// score) that is open gets a note; a finished one is reopened, though on a report tagged
// `[signal <key>]` only when its commit is in the release the evidence names (`Risa <version>`),
// else the fix hasn't reached that machine and it gets a note. Look-alikes alone, a dropped
// match or several finished ones file nothing and are listed (exit 3): --on names the item,
// --new says there is none. No match adds a triaged bug to --prd. With --risa, outside Risa's own
// repository, the report is forwarded to Risa's backlog and nothing is filed here.
//
// The message is marked done last. Each note names the message and its sender (`Report m12 (…) from … in …`), so a rerun
// after a crash finds it and only finishes. Every write is a backlog command of its own, which
// holds the locks and commits.
import { execFile, spawnSync } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import "../config/config-or-exit.ts";
import { isFinished } from "../../backlog/door.ts";
import { backlogIds, storeNameOf, toolCmd } from "../config/config.ts";
import { listMessages, markDone, ownMailbox } from "./messages.ts";
import {
  FILE_USAGE,
  KINDS,
  ReportError,
  SIGNAL_TAG,
  machineRepos,
  parseReport,
  reportPlace,
  reporter,
  runReport,
} from "./report.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const BACKLOG = join(import.meta.dirname, "../commands/backlog-front.ts");

type Env = Record<string, string | undefined>;
type Found = {
  id: string;
  status: string;
  title: string;
  commit: string;
  archived?: boolean;
  exact?: "title" | "signal" | null;
};
type Row = Found & { notes: string; notify?: string };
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

/** The one match the report surely is, or null. An open one wins; two finished ones are nobody's to pick
 * here, and a `dropped` one was somebody's decision, so only --on reopens it. */
export function sureMatch(matches: Found[]): Found | null {
  const sure = matches.filter((m) => m.exact);
  const open = sure.find((m) => !isFinished(m));
  if (open) return open;
  const done = sure.filter((m) => isFinished(m) && m.status !== "dropped");
  return done.length === 1 ? done[0]! : null;
}

/** Whether COMMIT is in the release EVIDENCE names, by git in Risa's repository (REPO); false when that can't be told. */
function released(commit: string, evidence: string, repo: string | null): boolean {
  const version = /\bRisa (\d+\.\d+\.\d+[\w.-]*)/.exec(evidence)?.[1]?.replace(/[.-]+$/, "");
  if (!commit || !version || !repo) return false;
  const r = spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", commit, `v${version}`]);
  return r.status === 0;
}

const lineOf = (m: Found) =>
  `  ${m.id}  ${m.status}${m.archived ? " (archived)" : ""}${m.exact ? `, the same ${m.exact}` : ""}  ${m.title}`;

/** Run `report file` with ARGV: the lines it prints and its exit code. Throws a ReportError on a refusal. */
export async function runReportFile(
  argv: string[],
  { env = process.env, cwd = process.cwd() }: { env?: Env; cwd?: string } = {},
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
    return finish(...runReport([what, ...said, "--main", main, "--risa"], { env: runEnv, cwd }));
  }

  const opts = {
    cwd,
    env: runEnv as NodeJS.ProcessEnv,
    encoding: "utf8" as const,
    maxBuffer: 256 * 1024 * 1024,
  };
  /** The backlog command's stdout; a failure is a ReportError with what it said. */
  const backlog = async (...a: string[]): Promise<string> => {
    try {
      return (
        await promisify(execFile)(process.execPath, [...TS_HOOK_ARGS, BACKLOG, ...a], opts)
      ).stdout.trim();
    } catch (e) {
      const { stderr, stdout, message } = e as { stderr?: string; stdout?: string; message: string };
      const said = (stderr || stdout || message).trim();
      throw new ReportError(
        `${toolCmd.backlog} ${a[0]}: ${said}${args.id ? `\n${args.id} is still undone: run this again` : ""}`,
      );
    }
  };
  const needRows = args.id != null || args.on != null;
  const [rows, matches]: [Row[], Found[]] = await Promise.all([
    needRows ? backlog("list", "--all", "--json", "--notes").then((s) => JSON.parse(s)) : [],
    args.on || args.new ? [] : backlog("similar", fault.what, "--json").then((s) => JSON.parse(s)),
  ]);

  const head = `Report ${args.id ? `${args.id} ` : ""}(${fault.kind}) from ${fault.session} in ${from}`;
  const said = `${head}: ${fault.what}. Evidence: ${fault.evidence || "none given"}. Workaround: ${fault.workaround || "none"}.`;
  /** Another project's report in Risa's own backlog: that project hears when the fix ships. */
  const tell = inRisa && from !== own ? from : null;
  const notify = tell ? [`notify+=${tell}`] : [];
  const archived = (m: Found) => (m.archived ? ["--archived"] : []);

  const before = args.id ? rows.find((r) => r.notes.includes(head)) : undefined;
  if (before) {
    // The run that filed it died before its last steps.
    if (tell && !(before.notify ?? "").split(",").includes(tell))
      await backlog("set", before.id, ...notify, ...archived(before));
    return finish(`${before.id} already has it`);
  }

  let on: Found | null = args.new ? null : sureMatch(matches);
  if (args.on) {
    const id = backlogIds(config as Parameters<typeof backlogIds>[0]).normalize(args.on);
    on = rows.find((r) => r.id === id) ?? null;
    if (!on) throw new ReportError(`no item ${id}; nothing filed`);
  } else if (!on && matches.length)
    return {
      lines: [
        "Nothing filed: it may be one of these.",
        ...matches.map(lineOf),
        `Run it again with --on <id> when it is one of them, or --new --prd <fix topic> when it is none.`,
      ],
      code: 3,
    };

  if (!on) {
    if (!args.prd)
      throw new ReportError("a new item needs its fix topic: add --prd <fix topic>; nothing filed");
    const told = tell ? ["--notify", tell] : [];
    // One write, the project to tell in it: the backlog may queue it, to be filed later.
    const added = await backlog(
      ...["add", "bug", fault.what, "--prd", args.prd, "--status", "triaged", "--note", said, "--anyway"],
      ...told,
    );
    return finish(added);
  }

  const tagged = SIGNAL_TAG.test(fault.what);
  const risaRepo = inRisa
    ? main
    : (machineRepos(runEnv).find((r) => r.config?.tool?.self === true)?.path ?? null);
  if (isFinished(on) && (!tagged || released(on.commit, fault.evidence, risaRepo))) {
    if (tell) await backlog("set", on.id, ...notify, ...archived(on));
    return finish(await backlog("reopen", on.id, "--why", said));
  }
  const late = isFinished(on)
    ? " Its fix isn't known to be in that release, so this is a note, not a reopen."
    : "";
  // One write for the note and the project to tell, so a crash leaves both or neither.
  await (tell
    ? backlog("set", on.id, ...notify, "--note", `${said}${late}`, ...archived(on))
    : backlog("note", on.id, `${said}${late}`, ...archived(on)));
  return finish(`noted on ${on.id} (${on.status}): ${on.title}`);
}
