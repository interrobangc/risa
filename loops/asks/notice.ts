#!/usr/bin/env node
// notice | notices: the notice board's command line (the store is notices.ts).
//
//   notice "<text>" [--for <minutes>] [--topic <t>]   post one; prints its id (60 minutes, 24 hours at most)
//   notices [--json]                                 the live ones, oldest first
//   notices --done <id>                              withdraw one
//   gate [--self <session>]   (prd.sh, before check, sync, slice, browser, pr, ready and land)
//                             other sessions' live notices, newest first, five lines at most;
//                             each shown to a session once (none: every call lists them all);
//                             from a slice branch nothing: notices are for top-level
//                             sessions, never a slice, whose seen-set it leaves alone (RISA-1479)
//   status                    the live notices' count (statusText, which commands/status-extra.ts calls)
//
// The hub outage line (loops/store/hub-outage.ts, never a stored notice) comes first in each:
// `status` above the count (alone with no notices, or with no RISA_NOTICES_DIR), `notices`
// first in the list, `gate` once per --self session per outage.
//
// The directory is RISA_NOTICES_DIR (prd.sh sets the main checkout's
// .loops/.notices). `notice` takes --session <name> (default RISA_SESSION,
// else what prd.sh passes as --here-session) and the topic defaults to
// --here-topic. `gate` and `status` never fail: whatever goes wrong (an
// unreadable directory, a broken file), they print nothing and exit 0, so they
// can't change the exit code of the command they decorate.
import { execFileSync } from "node:child_process";
import { branchKinds, toolCmd } from "../config/config.ts";
import { gateLine, line as outageLine } from "../store/hub-outage.ts";
import { isMain } from "../shared/is-main.mjs";
import {
  NoticeError,
  createNotice,
  formatNotices,
  listNotices,
  sessionGateLines,
  statusPart,
  withdrawNotice,
} from "./notices.ts";

const fail = (msg: string, code = 1) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(code);
};

const dirOf = () =>
  process.env.RISA_NOTICES_DIR || fail(`RISA_NOTICES_DIR isn't set (run this through ${toolCmd.prd})`);

type Valued = "for" | "topic" | "session" | "here-topic" | "here-session" | "done";
type Opts = Partial<Record<Valued, string>> & { json?: boolean };

function parse(argv: string[], valued: string[], flags: string[] = []) {
  const opts: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      opts[name] = v;
    } else if (name && flags.includes(name)) opts[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts: opts as Opts, rest };
}

function notice(argv: string[]) {
  const { opts, rest } = parse(argv, ["for", "topic", "session", "here-topic", "here-session"]);
  if (rest.length !== 1)
    fail(`usage: ${toolCmd.prd} notice "<text>" [--for <minutes>] [--topic <t>] (quote the text)`);
  if (opts.for != null && !/^\d+(\.\d+)?$/.test(opts.for)) fail("--for takes a number of minutes");
  const n = createNotice(dirOf(), {
    text: rest[0],
    session: opts.session || process.env.RISA_SESSION || opts["here-session"] || null,
    topic: opts.topic || opts["here-topic"] || null,
    ...(opts.for != null ? { minutes: Number(opts.for) } : {}),
  });
  console.log(n.id);
}

function notices(argv: string[]) {
  const { opts, rest } = parse(argv, ["done"], ["json"]);
  if (rest.length) fail(`notices: unexpected ${rest.join(" ")}`);
  const dir = dirOf();
  if (opts.done != null) {
    const n = withdrawNotice(dir, opts.done);
    console.log(`${n.id} withdrawn`);
    return;
  }
  const live = listNotices(dir);
  if (opts.json) return void console.log(JSON.stringify(live, null, 2));
  const outage = advisory(() => outageLine());
  console.log(outage ? `${outage}\n${formatNotices(live)}` : formatNotices(live));
}

// Whether the checkout in the current directory is on a slice branch (the
// config's slice prefix, `slice/` when it can't be read): a slice's own commands
// print no notices, which only its orchestrator can act on (RISA-1479).
function onSliceBranch() {
  let branch;
  try {
    branch = execFileSync("git", ["branch", "--show-current"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return false;
  }
  let prefix = "slice/";
  try {
    prefix = branchKinds().prefixes.slice || prefix;
  } catch {
    /* the default */
  }
  return branch !== "" && branch.startsWith(prefix);
}

// FN's value, or null when it throws: advisory only.
function advisory<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** `status`'s text: the hub outage line and the live notices' count. Never fails: what it can read, else "". */
export function statusText(env: NodeJS.ProcessEnv = process.env): string {
  const outage = advisory(() => outageLine({ env }));
  const dir = env.RISA_NOTICES_DIR;
  const count = dir ? advisory(() => statusPart(listNotices(dir))) : null;
  return `${outage ? `${outage}\n` : ""}${count ?? ""}`;
}

const main = (cmd: string | undefined, argv: string[]) => {
  if (cmd === "notice") return notice(argv);
  if (cmd === "notices") return notices(argv);
  if (cmd === "gate") {
    const i = argv.indexOf("--self");
    const self = i >= 0 ? argv[i + 1] || null : null;
    try {
      if (onSliceBranch()) return;
      const outage = advisory(() => gateLine({ session: self }));
      if (outage) process.stdout.write(`${outage}\n`);
      const dir = process.env.RISA_NOTICES_DIR;
      const lines = dir ? sessionGateLines(dir, self) : [];
      if (lines.length) process.stdout.write(lines.map((l) => l + "\n").join(""));
    } catch {
      /* advisory only */
    }
    return;
  }
  if (cmd === "status") return void process.stdout.write(statusText());
  fail(`notice.mjs: unknown command ${cmd ?? ""} (notice, notices)`);
};

if (isMain(import.meta.url)) {
  const [cmd, ...argv] = process.argv.slice(2);
  try {
    main(cmd, argv);
  } catch (e) {
    if (cmd === "gate" || cmd === "status") process.exit(0);
    if (e instanceof NoticeError) fail(e.message);
    throw e;
  }
}
