// hotfix-arm.ts: the glue of hotfix, the session start that was prd.sh's last arm
// (ddd-command-router-1-3-3), a function of the command map's shape (commands.ts). Its own steps
// are TypeScript, the arm's local functions among them: the item's reservation (a link under
// .loops/.hotfix-items naming this start's pid and hotfix, made in one step), its release on every
// return and refusal (a signal's death leaves a dead pid's link, which a takeover clears), and the claim. The takeover
// lock's functions (_mkdir_excl, _lock_older) run through the library runner
// (commands/arms-checkout.ts), never copied; commands/new.sh, prompt.sh, session.sh and the backlog
// command run as children. The session record (sessions.ts) and the machine config are read and
// written in this process (RISA-4668).
//
// loops/commands/arms-hotfix.test.mjs holds what it starts and writes (the sessions, the worktree, the
// backlog, the reservations and the sessions records) to what the bash arm did.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Command, Start } from "../commands/commands.ts";
import { LOOPS_DIR } from "../commands/here.ts";
import type { Env, Here } from "../commands/here.ts";
import { configText, folder, handedOn, put, refuse } from "../commands/arms-base.ts";
import { codeOf, libChild } from "../commands/arms-checkout.ts";
import { describe } from "../roles/door.ts";
import { backlogConfig } from "../commands/backlog-config.ts";
import { backlogIds } from "../config/config.ts";
import { MachineConfigError, loadMachineConfig, permissionModeOf } from "../config/machine.ts";
import type { SessionRecord } from "./door.ts";
import { shellWord } from "./start-arms.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/** A bash exit (`die`, errexit): the code the command ends with. */
class Exit {
  code: number;
  constructor(code: number) {
    this.code = code;
  }
}

const RESERVED = ["list", "help", "rm", "show", "status"];

/**
 * COMMAND's refusal of NAME (hotfix, prototype), or "": one of the command's own words, or a
 * name commands/new.sh's worktree rule refuses.
 */
export const nameRefusal = (command: string, name: string): string =>
  RESERVED.includes(name) || !/^[a-z0-9][a-z0-9-]*$/.test(name)
    ? `${command}: refused "${name}": a ${command} name is lowercase letters, digits and dashes, starting with a letter or digit, and none of ${RESERVED.join(", ")}`
    : "";

/** `die`: TEXT on stderr, and the command ends with 1. */
function die(text: string): never {
  throw new Exit(refuse(text));
}

/** FILE ARGS run in DIR with ENV, every stream passed on; its exit code. */
function shown(file: string, args: string[], dir: string, env: Env): number {
  return codeOf(spawnSync(file, args, { cwd: dir, env, stdio: "inherit" }));
}

/** `out=$(FILE ARGS 2>&1)` in DIR with ENV: its code and its stdout and stderr read as one, in their order. */
function merged(file: string, args: string[], dir: string, env: Env): { status: number; out: string } {
  const tmp = mkdtempSync(`${env.TMPDIR || "/tmp"}/risa-hotfix.`);
  try {
    const path = join(tmp, "out");
    const fd = openSync(path, "w");
    let status: number;
    try {
      status = codeOf(spawnSync(file, args, { cwd: dir, env, stdio: ["inherit", fd, fd] }));
    } finally {
      closeSync(fd);
    }
    return { status, out: readFileSync(path, "utf8").replace(/\n+$/, "") };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Whether PATH is a folder (`[[ -d PATH ]]`). */
function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // fallback: a path that can't be read is no folder, as `[[ -d ]]` reads it
    return false;
  }
}

/** A link's target (`readlink`), "" when it isn't one. */
function readLink(path: string): string {
  try {
    return readlinkSync(path);
  } catch {
    // fallback: not a link (or gone) reads as no target, as `readlink` prints none
    return "";
  }
}

/** `ln -s TARGET PATH`: false when PATH is there already (or can't be made). */
function link(target: string, path: string): boolean {
  try {
    symlinkSync(target, path);
    return true;
  } catch {
    // fallback: a failed link is the answer (the reservation is taken), as `ln -s` exits non-zero
    return false;
  }
}

/** `rmdir PATH 2>/dev/null`: whether it went. */
function rmdirQuiet(path: string): boolean {
  try {
    rmdirSync(path);
    return true;
  } catch {
    // fallback: `rmdir 2>/dev/null`: a folder that won't go is reported by the return value
    return false;
  }
}

/** `kill -0 PID`: whether a process PID names lives (and may be signalled). */
function alive(pid: string): boolean {
  if (!/^-?[0-9]+$/.test(pid)) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    // fallback: `kill -0` failing means the process is gone (or not ours): not alive
    return false;
  }
}

/** TEXT's last line (`${text##*$'\n'}`). */
const lastLine = (text: string): string => text.slice(text.lastIndexOf("\n") + 1);

/** The last group RE matches on a line of TEXT (`sed -n 's/RE/\1/p' | tail -n 1`), "" for none. */
function lastMatch(text: string, re: RegExp): string {
  let found = "";
  for (const l of text.split("\n")) {
    const m = re.exec(l);
    if (m) found = m[1] ?? "";
  }
  return found;
}

/**
 * An item's reservation: the link once taken. A signal ends the start by Node's default death,
 * the link left naming a dead pid, which the next start's takeover clears.
 */
interface Reservation {
  path: string;
}

/** release_item: the reservation's link removed. */
function release(res: Reservation): void {
  if (res.path) rmSync(res.path, { force: true });
  res.path = "";
}

/**
 * hotfix: the arm's steps in its order. The name and options; with an item (--item, or the one
 * a rerun's record names) its reservation, its read and its checks; the worktree; who started it
 * and, for an agent with no item, the urgent item filed; the permission mode; then the session
 * start in the background (--open) or the printed start line. The item is
 * claimed once its session opens; the reservation goes on every return and refusal but the session's start,
 * which claims first.
 */
/**
 * Who started a hotfix given no --by: the user only from a terminal (stdin and stdout both TTYs)
 * outside a Claude session (CLAUDECODE unset, workspace.ts's and service-cli.ts's test), else an
 * agent, whose start runs through (RISA-2446).
 */
export function defaultStarter(stdinTTY: boolean, stdoutTTY: boolean, env: Env): "user" | "agent" {
  return stdinTTY && stdoutTTY && !env.CLAUDECODE ? "user" : "agent";
}

const hotfix: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  const res: Reservation = { path: "" };
  try {
    return hotfixIn(args, h, env, start, res);
  } catch (e) {
    if (e instanceof Exit) return e.code;
    throw e;
  } finally {
    release(res);
  }
};

function hotfixIn(args: string[], h: Here, env: Env, start: Start, res: Reservation): number {
  const usage = `${configText(h, "tool.prd")} hotfix <name> [--open] [--model <m>] [--by <who>] [--item <id>] ["<the fix>"]`;
  const name = args[0] ?? "";
  // `${1:?…}`: bash's own line, naming the script and the line it sat on.
  if (name === "") die(`${join(LOOPS_DIR, "prd.sh")}: line 62: 1: usage: ${usage}`);
  let open = false;
  let fix = "";
  let model = describe("hotfix", { when: "open" }).model.claude ?? "";
  let by = "";
  let item = "";
  const rest = args.slice(1);
  const modelNeeds = "hotfix: --model needs a model name (e.g. opus)";
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    const next = rest[i + 1] ?? "";
    if (a === "--open") open = true;
    else if (a === "--by") {
      // The arm's two shifts: a last --by leaves none for the second, and errexit ends it.
      if (i + 1 >= rest.length) throw new Exit(1);
      by = next;
      i++;
    } else if (a.startsWith("--by=")) by = a.slice("--by=".length);
    else if (a === "--item") {
      if (next === "" || next.startsWith("-")) die("hotfix: --item needs an item id");
      item = next;
      i++;
    } else if (a.startsWith("--item=")) item = a.slice("--item=".length);
    else if (a === "--model") {
      if (next === "" || next.startsWith("-")) die(modelNeeds);
      model = next;
      i++;
    } else if (a.startsWith("--model=")) {
      model = a.slice("--model=".length);
      if (model === "") die(modelNeeds);
    } else if (a.startsWith("-"))
      die(`hotfix: unknown option ${a} (--open, --model <m>, --by <who>, --item <id>)`);
    else {
      if (fix !== "") die("hotfix: give the fix as one quoted argument");
      fix = a;
    }
  }
  // The name, before any worktree, branch or install (RISA-1654): one of the command's own
  // words (`hotfix list` once made .loops/hotfix-list) or a name commands/new.sh's worktree rule refuses.
  const badName = nameRefusal("hotfix", name);
  if (badName) die(badName);
  if (!["user", "coordinator", "tender", "orchestrator", "agent", ""].includes(by))
    die(`hotfix: --by user, coordinator, tender, orchestrator or agent, not '${by}'`);
  const session = `hotfix-${name}`;
  const dir = `${h.loops}/${session}`;
  const backlogCmd = configText(h, "tool.backlog");
  const sessions = sessionsModule();
  const sessionsDir = folder(env, "RISA_SESSIONS_DIR", ".sessions", h);
  const readRecord = (): SessionRecord | null => {
    try {
      return sessions.readRecordStrict(sessionsDir, session);
    } catch {
      // fallback: a record that can't be read is none, as `sessions.ts get`'s failure read
      return null;
    }
  };
  // Read once, here; a write of this start's own gives it anew, and the filing reads it afresh.
  let rec = readRecord();
  /** The record's KEY, "" when unset. */
  const field = (key: string): string => String(rec?.[key] ?? "");
  const record = (words: string[]): boolean => {
    try {
      rec = sessions.writeRecord(sessionsDir, session, sessions.parseFields(words));
      return true;
    } catch (e) {
      put(2, `${e instanceof Error ? e.message : String(e)}\n`);
      return false;
    }
  };
  const backlog = backlogRunner(h, env);
  /** The item a filing the hub queued has since become (RISA-3712), or "". */
  const filedSince = (): string => {
    const filing = field("filing");
    return filing && !stillQueued(filing, h.main) ? filedItem(filing, session, backlog) : "";
  };
  // A backlog session's open is the live coordinator's: asked for, and nothing made here (RISA-4701).
  if (open) {
    const known = item || field("item") || filedSince();
    const line = [
      ...[configText(h, "tool.prd"), "hotfix", name, "--open", "--by coordinator"],
      ...(known ? [`--item ${shellWord(known)}`] : []),
      `--model ${shellWord(model)}`,
      // In plain quotes, for the coordinator to read: shellWord escapes every space.
      ...(fix ? [`'${fix.replaceAll("'", `'\\''`)}'`] : []),
    ].join(" ");
    const text = `Open a hotfix, ${name}${known ? `, for ${known}` : ""}, on ${model}, unless one is open on the same fault. Run: ${line}`;
    const handed = sessions.handOver({
      main: h.main,
      env: { ...env, RISA_SESSIONS_DIR: sessionsDir },
      request: {
        what: `the hotfix ${name}`,
        text,
        refusal:
          fix === "" && !known
            ? `hotfix: ${session} has no fix text and no item: give the fix as the last argument, or --item <id>`
            : null,
      },
      send: (message) => sendModule().send(message),
    });
    if (handed !== null) return handed;
  }
  // One session per hotfix (RISA-4135): an open while the hotfix's session is live or still
  // starting refuses before anything is made, filed, reserved or claimed (the dispatcher's open and
  // the coordinator's met on one urgent item). The start itself passes `--alone start`, so two
  // opens racing past this read still start one session (session.sh's claim).
  if (open) {
    const live = livePid(sessions, rec, env);
    const pid = live ?? sessions.pendingPid(sessionsDir, session);
    if (pid !== null)
      die(
        `hotfix: ${session} already has a ${live !== null ? "live" : "starting"} session (pid ${pid}): nothing started (one session per hotfix)`,
      );
  }

  // --item (RISA-1683): the item read before the worktree; a done one, or one a hotfix with a
  // live worktree claimed, refuses. Its title and notes are the brief when none is given, and a
  // given brief starts with its id (RISA-1736); the claim waits for the session (claim, below).
  // The reservation (RISA-1735): from before the check to the claim, the item is this start's;
  // any exit lets it go, so a failed open claims nothing and leaves the item free.
  let claimed = false;
  let itemId = "";
  // With no --item, a rerun restores the item its record names, and that runs the same
  // reservation and checks as --item (RISA-2187).
  const restored = item ? "" : field("item");
  // A filing the hub queued and has since filed (RISA-3712): its item, found by its claim note,
  // is taken as --item would take it. One still queued refuses below, as it did.
  if (!item && !restored) {
    item = filedSince();
  }
  if (item || restored) {
    item ||= restored;
    // An id in any other form (12, b-12, a former prefix's) is the backlog's to make whole.
    if (new RegExp(`^${backlogIds(h.config).pattern}$`).test(item)) itemId = item;
    else {
      const first = backlog(["show", item]);
      if (first.status !== 0) die(`hotfix: couldn't read ${item} (${backlogCmd} show ${item})`);
      const head = first.out.split("\n")[0] ?? "";
      itemId = head.includes(" · ") ? head.slice(0, head.indexOf(" · ")) : "";
    }
    reserve(itemId, name, h, env, res);
    // Read under the reservation: a start that claimed it before this one held it shows.
    const again = backlog(["show", itemId]);
    if (again.status !== 0) die(`hotfix: couldn't read ${itemId} (${backlogCmd} show ${itemId})`);
    const lines = again.out.split("\n");
    const title = (lines[0] ?? "").replace(/^[^·]* · [^·]* · /, "").replace(/ \(archived in [^)]*\)$/, "");
    const status = lines
      .flatMap((l: string) => {
        const m = /^ {2}status: ([a-z-]*)/.exec(l);
        return m ? [m[1] ?? ""] : [];
      })
      .join("\n");
    const blank = lines.indexOf("");
    const notes =
      blank < 0
        ? ""
        : lines
            .slice(blank + 1)
            .join("\n")
            .replace(/\n+$/, "");
    if (["ready", "landed", "staging", "live", "dropped"].includes(status))
      die(`hotfix: ${itemId} is done (${status}): nothing to fix`);
    if (status === "in-progress")
      for (const l of notes.split("\n")) {
        const other = /.*Hotfix hotfix-([a-z0-9-]*) opened by .*/.exec(l)?.[1] ?? "";
        if (other === "") continue;
        if (other === name) {
          claimed = true;
          continue;
        }
        if (isDir(`${h.loops}/hotfix-${other}`))
          die(
            `hotfix: ${itemId} is claimed by hotfix-${other}, whose worktree (${h.loops}/hotfix-${other}) still lives`,
          );
      }
    if (restored) {
      if (fix !== "" && !fix.startsWith(`${itemId}: `)) fix = `${itemId}: ${fix}`;
    } else if (fix !== "") fix = `${itemId}: ${fix}`;
    else fix = `${itemId}: ${title}${notes ? `\n\nIts notes:\n${notes}` : ""}`;
  }
  // An open by anyone but the user with no fix text and no item (RISA-2195): its session would
  // start not knowing the fault, so nothing is made, filed or claimed (the reservation goes on exit).
  if (open && fix === "" && !item) {
    const who = by || field("by");
    if (who && who !== "user")
      die(
        `hotfix: ${session} started by ${who} has no fix text and no item: give the fix as the last argument, or --item <id>`,
      );
  }
  if (isDir(dir)) {
    put(1, `Worktree ${session} already exists at ${dir}.\n`);
    // A rerun with no fix text starts a fresh session that has no fix in its prompt (RISA-1633).
    if (fix === "" && open)
      put(
        2,
        `hotfix: no fix given, so ${session}'s new session starts with none in its prompt: give the fix as the last argument to brief it.\n`,
      );
  } else {
    const made = shown(join(LOOPS_DIR, "commands/new.sh"), ["hotfix", name], h.dir, env);
    if (made !== 0) throw new Exit(made);
  }
  // Who started it (RISA-1562), in its session record, which its prompt and landing/land.sh read: a
  // user-started hotfix asks "PR or local?", any other runs through. --by sets it; else a first
  // start records defaultStarter's pick (an agent's Bash shell is no terminal of the user's,
  // RISA-2446), and a rerun keeps it.
  if (!by && field("by") === "")
    by = defaultStarter(Boolean(process.stdin.isTTY), Boolean(process.stdout.isTTY), env);
  if (by && !record(["kind=hotfix", `topic=${name}`, `by=${by}`]))
    die(`hotfix: couldn't record who started ${session}`);
  // Its item, in its record too. With no item given or restored, an agent-started hotfix (by
  // anyone but the user) files one (RISA-2156): an urgent item, in progress with the claim note.
  let filed = false;
  if (!item) {
    // Afresh: making the worktree takes a while, and another start may have filed meanwhile.
    rec = readRecord();
    // `who=${by:-$(sessions get … by)}`: the record's starter; no record to read ends the command (errexit).
    if (!by && !rec) throw new Exit(1);
    const who = by || field("by");
    // A filing the hub queued (`queued f<n>`) is accepted, not failed: it is recorded, and no
    // start files again: one while it is queued refuses, one after it drained takes its item (above).
    let queued = field("filing");
    if (queued)
      die(
        `hotfix: ${session}'s urgent item is still queued (${queued}): once the backlog has it, rerun with --item <its id>`,
      );
    if (who && who !== "user") {
      let title = fix.split("\n")[0] ?? "";
      if ([...title].length > 100) title = `${[...title].slice(0, 99).join("")}…`;
      const file = (topic: string[]) =>
        backlog([
          "add",
          "bug",
          title || `${session}, started by ${who}`,
          ...topic,
          "--status",
          "in-progress",
          "--note",
          `Hotfix ${session} opened by ${who}`,
          "--anyway",
        ]);
      let add = file(["--prd", "fixes-urgent"]);
      // A project with no fixes-urgent row refuses it there (RISA-3127). The item is this hotfix's
      // from the start, so no topic has to pick it up: it is filed with none. Any other failure
      // meets the second filing too, and refuses.
      const untopiced = add.status !== 0;
      if (untopiced) add = file([]);
      if (add.status !== 0)
        die(
          `hotfix: ${session} is made, but no session is opened: its item wasn't filed${add.out ? ` (${lastLine(add.out)})` : ""}. File it (${backlogCmd} add bug "<the fault>" --prd <a fix topic>), then run this again with --item <its id>`,
        );
      queued = lastMatch(add.out, /^queued (f[0-9]*):.*/);
      if (queued) {
        if (!record([`filing=${queued}`]))
          die(`hotfix: ${session}'s urgent item is queued (${queued}), but its record couldn't say so`);
        die(
          `hotfix: ${session} is made, but its urgent item is queued (${queued}): once the backlog has it, rerun with --item <its id>`,
        );
      }
      itemId = lastMatch(add.out, /^added (.*)/);
      if (!itemId) die(`hotfix: ${session} is made, but its urgent item wasn't filed: ${add.out}`);
      filed = true;
      item = itemId;
      claimed = true;
      put(
        1,
        `Filed ${itemId}, an urgent item for ${session}${untopiced ? ", with no topic (fixes-urgent can't take it here)" : ""}: cite it in every commit subject.\n`,
      );
      if (fix) fix = `${itemId}: ${fix}`;
    }
  }
  if (item && !record([`item=${itemId}`, "filing="]))
    die(`hotfix: couldn't record ${session}'s item ${itemId}`);
  // claim_item: the item in progress, with a note naming this hotfix and its starter, once its
  // session opens (a failed open claims nothing); a rerun of the hotfix that claimed it adds nothing.
  const claim = (): void => {
    if (item && !claimed) {
      const who = by || field("by");
      const note = `Hotfix ${session} opened by ${who || "agent"}`;
      if (backlog(["set", itemId, "status=in-progress", "--note", note], "inherit").status !== 0)
        die(
          `hotfix: ${session} is open, but ${itemId} wasn't claimed: ${backlogCmd} set ${itemId} status=in-progress`,
        );
    }
    release(res);
  };
  // The mode every other session gets (RISA-1422): sessions/open-choice.ts's, from one source.
  const pmode = permissionMode(env);
  const wrapper = join(LOOPS_DIR, "sessions", "session.sh");
  const promptSh = join(LOOPS_DIR, "prompt.sh");
  const fixArgs = fix ? [fix] : [];
  const inDir: Env = { ...env, PWD: dir };
  const prompt = (): string => {
    const r = spawnSync(promptSh, ["hotfix", name, ...fixArgs], {
      cwd: dir,
      env: inDir,
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
    });
    return (r.stdout ?? "").replace(/\n+$/, "");
  };
  const sessionArgs = (headless: string[]): string[] => [
    session,
    "--kind",
    "hotfix",
    "--topic",
    name,
    ...headless,
    "--alone",
    "start",
    "--",
    "--model",
    model,
    "--permission-mode",
    pmode,
    "--remote-control",
    session,
  ];
  const q = shellWord;
  const leftAsItWas = item ? `; ${itemId} is left as it was` : "";
  if (open) {
    if (env.RISA_OPEN_HERE !== "1") {
      // Every session kind starts in the background (RISA-4083): a Claude Code background session
      // reached from Remote Control, no tab opened. RISA_OPEN_HERE=1 keeps the session here anyway
      // (the tests' in-place path).
      const started = merged(wrapper, [...sessionArgs(["--headless"]), prompt()], dir, inDir);
      if (started.status !== 0) {
        const last =
          started.out
            .split("\n")
            .filter((l) => !/^\s*$/.test(l))
            .pop() ?? "";
        die(
          `hotfix: ${session}'s session didn't start (${last})${leftAsItWas}${filed ? " (filed for it: its next start takes it)" : ""}`,
        );
      }
      if (started.out) put(1, `${started.out}\n`);
      claim();
      return 0;
    }
    // In place, the session runs in this process from here: it is opening.
    claim();
    const text = prompt();
    process.chdir(dir);
    return start(wrapper, [wrapper, ...sessionArgs([]), text], inDir, { runs: true });
  }
  // No --open: the session that asked carries on in it, so the item is its now.
  claim();
  const promptLine = `"$(${promptSh} hotfix ${name} ${q(fix || "<the fix>")})"`;
  put(
    1,
    `\nStart its session in a new terminal (or rerun with --open; or carry on in the one that asked for it):\n  cd ${dir} && ${wrapper} ${session} -- --model ${q(model)} --permission-mode ${q(pmode)} --remote-control ${session} ${promptLine}\n`,
  );
  return 0;
}

/** The machine config's permission mode; one that doesn't load refuses, its problems first. */
function permissionMode(env: Env): string {
  try {
    return permissionModeOf(loadMachineConfig({ env }));
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    put(2, `machine config: ${e.problems.join("; ")}\n`);
    return die("hotfix: the machine config didn't load");
  }
}

/**
 * REC's live session's pid, or null. The PATH is ENV's meanwhile, as the children's: the daemon's
 * read (`claude agents --json`) finds its claude and that one's Node there.
 */
function livePid(sessions: SessionsModule, rec: SessionRecord | null, env: Env): number | null {
  const path = process.env.PATH;
  if (env.PATH !== undefined) process.env.PATH = env.PATH;
  try {
    const s = sessions.liveState(rec);
    return s.state === "live" ? s.pid : null;
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
}

/**
 * The backlog command in the main checkout, on the config `backlog_run` would give it: chosen in
 * this process (commands/backlog-config.ts), so a call is one Node start. Where that choice is
 * the library's to make (a found config with no listed checkout, or one that doesn't load, whose
 * lines it prints), it is `backlog_run`.
 */
function backlogRunner(h: Here, env: Env) {
  let config: string | null = null;
  let own = true;
  try {
    config = backlogConfig(env as NodeJS.ProcessEnv, h.main);
    own = config !== null || !env.RISA_CONFIG || env.RISA_CONFIG !== env.RISA_CONFIG_FOUND;
  } catch {
    // fallback: backlog_run meets the same config and says what is wrong with it
    own = false;
  }
  const given: Env = { ...env };
  if (config !== null) {
    given.RISA_CONFIG = config;
    delete given.RISA_CONFIG_FOUND;
  }
  const file = join(LOOPS_DIR, "commands/backlog-front.ts");
  return (words: string[], stdout: "pipe" | "inherit" = "pipe"): { status: number; out: string } => {
    if (!own) return libChild("backlog_run", words, h.main, env, { read: true }, { stdout });
    const r = spawnSync("node", [...TS_HOOK_ARGS, file, ...words], {
      cwd: h.main,
      env: given,
      stdio: ["inherit", stdout, "inherit"],
      encoding: "utf8",
      // No cap on what's read (RISA-2489).
      maxBuffer: Infinity,
    });
    return { status: codeOf(r), out: (r.stdout ?? "").replace(/\n+$/, "") };
  };
}

// The filing queue's readers load only on a rerun with a recorded filing: no other start, nor
// a copy of the front door without backlog/, reads them.
const require = createRequire(import.meta.url);
type SessionsModule = typeof import("./door.ts");
/** @returns sessions' door, loaded by a hotfix alone: every command loads this file */
const sessionsModule = (): SessionsModule => require("./door.ts");
const sendModule = (): typeof import("../commands/message-send.ts") => require("../commands/message-send.ts");
/** Whether the hub's queue in MAIN still holds FILING (`f<n>`): waiting, or refused and kept. */
function stillQueued(filing: string, main: string): boolean {
  const door: typeof import("../../backlog/door.ts") = require("../../backlog/door.ts");
  return door.stillQueued(main, filing);
}

/**
 * The item a drained FILING made for SESSION, in fixes-urgent or with no topic: the one whose notes carry its
 * claim note (`Hotfix <session> opened by`) and is in progress. None (or a failed list) refuses,
 * naming the filing; two or more refuse, naming their ids, for the user to pick with --item.
 */
function filedItem(
  filing: string,
  session: string,
  backlog: (words: string[]) => { status: number; out: string },
): string {
  const none = `hotfix: ${session}'s urgent item was queued (${filing}) and the queue has drained, but no in-progress item carries its claim note: find it and rerun with --item <its id>`;
  const r = backlog(["list", "--json", "--notes"]);
  if (r.status !== 0) die(none);
  let rows: { id?: string; status?: string; notes?: string }[];
  try {
    rows = JSON.parse(lastLine(r.out));
  } catch {
    // fallback: a list that can't be read finds no item, refused as none found
    return die(none);
  }
  // Only an in-progress item is this filing's (the status the arm's add gives): a ready, landed or
  // other one carrying the note is a past hotfix's of the same name (RISA-3769).
  const note = `Hotfix ${session} opened by`;
  const found = rows
    .filter((i) => i.status === "in-progress" && String(i.notes ?? "").includes(note))
    .map((i) => String(i.id ?? ""))
    .filter(Boolean);
  if (found.length > 1)
    die(
      `hotfix: ${session}'s urgent item was queued (${filing}) and the queue has drained, but ${found.length} in-progress items carry its claim note (${found.join(", ")}): rerun with --item <its id>`,
    );
  return found[0] || die(none);
}

/**
 * reserve_item: ID's link under .loops/.hotfix-items naming this start's pid and hotfix, made in
 * one step, so two starts can't both take it. A second start refuses while that pid lives, and
 * takes over one whose start died, under a lock (RISA-1742), so two starts meeting one dead
 * holder can't both remove it and link their own; a lock its maker left past 10 s goes.
 */
function reserve(id: string, name: string, h: Here, env: Env, res: Reservation): void {
  const items = `${h.loops}/.hotfix-items`;
  const path = `${items}/${id}`;
  try {
    mkdirSync(items, { recursive: true });
  } catch {
    die(`hotfix: couldn't make ${items}`);
  }
  const mine = `${process.pid} ${name}`;
  if (!link(mine, path)) {
    const holder = readLink(path);
    const space = holder.indexOf(" ");
    const pid = space < 0 ? holder : holder.slice(0, space);
    if (holder && alive(pid))
      die(
        `hotfix: ${id} is being taken by another start (hotfix-${holder.slice(space + 1)}, pid ${pid}): nothing made`,
      );
    const lib = (fn: string, args: string[]): boolean =>
      libChild(fn, args, h.dir, env, { read: true }).status === 0;
    const lock = `${path}.takeover`;
    const taken = `hotfix: ${id} is being taken by another start: nothing made`;
    if (
      !lib("_mkdir_excl", [lock]) &&
      !(lib("_lock_older", [lock, "10"]) && rmdirQuiet(lock) && lib("_mkdir_excl", [lock]))
    )
      die(taken);
    if (readLink(path) === holder) rmSync(path, { force: true });
    if (!link(mine, path)) {
      rmdirQuiet(lock);
      die(taken);
    }
    rmdirQuiet(lock);
  }
  res.path = path;
}

/** Each command's name (its route entry's) to its function. */
export const hotfixArms: [string, Command][] = [["hotfix", hotfix]];
