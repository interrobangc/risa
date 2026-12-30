// hotfix-arm.ts: the glue of hotfix, the session start that was prd.sh's last arm
// (ddd-command-router-1-3-3), a function of the command map's shape (commands.ts). Its own steps
// are TypeScript: the name and options are hotfix-options.ts's; the item's reservation, read and
// filing hotfix-item.ts's. commands/new.sh, prompt.sh, session.sh and the backlog command run as children. The session record (sessions.ts) and the machine config are read and
// written in this process (RISA-4668).
//
// loops/commands/arms-hotfix.test.mjs holds what it starts and writes (the sessions, the worktree, the
// backlog, the reservations and the sessions records) to what the bash arm did.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Command, Start } from "./commands.ts";
import { LOOPS_DIR } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { backgroundLine, configText, folder, handedOn, programStart, put } from "./arms-base.ts";
import { codeOf } from "./arms-checkout.ts";
import {
  backlogRunner,
  fileItem,
  filedItem,
  isDir,
  lastMatch,
  readItem,
  release,
  stillQueued,
} from "./hotfix-item.ts";
import type { Reservation } from "./hotfix-item.ts";
import { followModel } from "./hotfix-follow.ts";
import { Exit, defaultStarter, die, hotfixOptions } from "./hotfix-options.ts";
import { MachineConfigError, loadMachineConfig, permissionModeOf } from "../config/machine.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { shellWord } from "./start-arms.ts";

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

/**
 * hotfix: the arm's steps in its order. The name and options; with an item (--item, or the one
 * a rerun's record names) its reservation, its read and its checks; the worktree; who started it
 * and, for an agent with no item, the urgent item filed; the permission mode; then the session
 * start in the background (--open) or the printed start line. The item is
 * claimed once its session opens; the reservation goes on every return and refusal but the session's start,
 * which claims first.
 */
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
  const usage = `${configText(h, "tool.prd")} hotfix <name> [--open] [--interactive] [--now] [--model <m>] [--by <who>] [--item <id>] [--follows <topic>] ["<the fix>"]`;
  const name = args[0] ?? "";
  // `${1:?…}`: bash's own line, naming the script and the line it sat on.
  if (name === "") die(`${join(LOOPS_DIR, "prd.sh")}: line 62: 1: usage: ${usage}`);
  const { open, modelGiven, ...given } = hotfixOptions(name, args.slice(1), env);
  let { model } = given;
  let { by, item, fix, follows } = given;
  const session = `hotfix-${name}`;
  // The program follows the model named here: one no program runs is refused before anything is made,
  // filed or handed to the coordinator.
  const programOn = (asked: string) => {
    const chosen = programStart("hotfix", { kind: "hotfix", role: null, asked, env });
    return "refused" in chosen ? die(chosen.refused) : chosen;
  };
  let program = programOn(modelGiven ? model : "");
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
  // The topic a rerun's hotfix follows is its record's (RISA-5242), handed over or opened here.
  follows ||= field("follows");
  // Who started it: a standing worktree's record says, and nothing changes its mark (RISA-5728); with the
  // worktree gone, an old record's starter doesn't count. A standing one that names no starter is unmarked,
  // as an agent's.
  const starter = isDir(dir) && rec ? field("by") || "agent" : "";
  if (starter && by && (by === "user") !== (starter === "user"))
    die(
      `hotfix: ${session} is ${starter === "user" ? "the user's, interactive" : `unmarked, started by ${starter}`}, and stays so: rerun it without ${by === "user" ? "--interactive" : `--by ${by}`}`,
    );
  by = starter || by;
  // A backlog session's open is the coordinator's: asked for, and nothing made here (RISA-4701).
  if (open) {
    const known = item || field("item") || filedSince();
    const line = [
      ...[
        configText(h, "tool.prd"),
        "hotfix",
        name,
        "--open",
        by === "user" ? "--interactive" : "--by coordinator",
      ],
      ...(known ? [`--item ${shellWord(known)}`] : []),
      // A follow-up's is read at the open, from its topic's row (hotfix-follow.ts).
      ...(follows && !modelGiven ? [] : [`--model ${shellWord(model)}`]),
      ...(follows ? [`--follows ${shellWord(follows)}`] : []),
      // In plain quotes, for the coordinator to read: shellWord escapes every space.
      ...(fix ? [`'${fix.replaceAll("'", `'\\''`)}'`] : []),
    ].join(" ");
    const on = follows && !modelGiven ? `on ${follows}'s builder model` : `on ${model}`;
    const text = `Open a hotfix, ${name}${known ? `, for ${known}` : ""}${by === "user" ? ", interactive (the user's word)" : ""}, ${on}, unless one is open on the same fault. Run: ${line}`;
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
      now: given.now,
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
  // A small follow-up of a topic runs on that topic's builder model (RISA-5242).
  // Its program follows that model too: a topic built on another program's model is followed there.
  if (follows && !modelGiven) {
    model = followModel(follows, backlog, env);
    program = programOn(model);
  }
  // With no --item, a rerun restores the item its record names, and that runs the same
  // reservation and checks as --item (RISA-2187).
  const restored = item ? "" : field("item");
  // A filing the hub queued and has since filed (RISA-3712): its item, found by its claim note,
  // is taken as --item would take it. One still queued refuses below, as it did.
  if (!item && !restored) {
    item = filedSince();
  }
  if (item || restored) {
    const read = readItem(item || restored, name, h, env, res, backlog);
    ({ itemId, claimed } = read);
    item ||= restored;
    if (restored) {
      if (fix !== "" && !fix.startsWith(`${itemId}: `)) fix = `${itemId}: ${fix}`;
    } else if (fix !== "") fix = `${itemId}: ${fix}`;
    else fix = `${itemId}: ${read.title}${read.notes ? `\n\nIts notes:\n${read.notes}` : ""}`;
  }
  // An open by anyone but the user with no fix text and no item (RISA-2195): its session would
  // start not knowing the fault, so nothing is made, filed or claimed (the reservation goes on exit).
  if (open && fix === "" && !item) {
    const who = by;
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
  // user-started hotfix asks "PR or local?", any other runs through. --by or --interactive sets it; else a
  // first start records defaultStarter's pick (an agent's Bash shell is no terminal of the user's,
  // RISA-2446), and a rerun keeps it.
  by ||= defaultStarter(Boolean(process.stdin.isTTY), Boolean(process.stdout.isTTY), env);
  if (!starter && !record(["kind=hotfix", `topic=${name}`, `by=${by}`]))
    die(`hotfix: couldn't record who started ${session}`);
  // Its item, in its record too. With no item given or restored, an agent-started hotfix (by
  // anyone but the user) files one (RISA-2156): an urgent item, in progress with the claim note.
  let filed = false;
  if (!item) {
    // Afresh: making the worktree takes a while, and another start may have filed meanwhile.
    rec = readRecord();
    const who = by;
    // A filing the hub queued (`queued f<n>`) is accepted, not failed: it is recorded, and no
    // start files again: one while it is queued refuses, one after it drained takes its item (above).
    let queued = field("filing");
    if (queued)
      die(
        `hotfix: ${session}'s urgent item is still queued (${queued}): once the backlog has it, rerun with --item <its id>`,
      );
    if (who !== "user") {
      const { out, untopiced } = fileItem(session, who, fix, backlog, backlogCmd);
      queued = lastMatch(out, /^queued (f[0-9]*):.*/);
      if (queued) {
        if (!record([`filing=${queued}`]))
          die(`hotfix: ${session}'s urgent item is queued (${queued}), but its record couldn't say so`);
        die(
          `hotfix: ${session} is made, but its urgent item is queued (${queued}): once the backlog has it, rerun with --item <its id>`,
        );
      }
      itemId = lastMatch(out, /^added (.*)/);
      if (!itemId) die(`hotfix: ${session} is made, but its urgent item wasn't filed: ${out}`);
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
  if (follows && !record([`follows=${follows}`])) die(`hotfix: couldn't record the topic ${session} follows`);
  if (item && !record([`item=${itemId}`, "filing="]))
    die(`hotfix: couldn't record ${session}'s item ${itemId}`);
  // claim_item: the item in progress, with a note naming this hotfix and its starter, once its
  // session opens (a failed open claims nothing); a rerun of the hotfix that claimed it adds nothing.
  const claim = (): void => {
    if (item && !claimed) {
      const note = `Hotfix ${session} opened by ${by}`;
      if (backlog(["set", itemId, "status=in-progress", "--note", note], "inherit").status !== 0)
        die(
          `hotfix: ${session} is open, but ${itemId} wasn't claimed: ${backlogCmd} set ${itemId} status=in-progress`,
        );
    }
    release(res);
  };
  // The fix text as it was given, in the record for its review (RISA-4768): written only once this start is
  // the one that won, and before anything after that can fail, so another start's refused words never stand
  // there and its own always do. They go below what the record says by then of this same worktree; an old
  // worktree's, under the same name, are dropped.
  const keepOpening = (): void => {
    try {
      const openingOf = madeAs(dir);
      for (let tries = 0; tries < 20; tries++) {
        const was = readRecord();
        const same = (now: SessionRecord | null) =>
          now?.opening === was?.opening && now?.openingOf === was?.openingOf;
        const words = (was?.openingOf ?? "") === openingOf ? (was?.opening ?? "") : "";
        const opening = openedAgain(words, given.fix) ?? (words || undefined);
        if (sessions.writeRecord(sessionsDir, session, { opening, openingOf }, { when: same })) return;
      }
      throw new Error("its record kept changing");
    } catch (e) {
      die(
        `hotfix: ${session} is open, but the words it was opened with weren't recorded for its review (${e instanceof Error ? e.message : e})`,
      );
    }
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
      env: { ...inDir, ...program.promptEnv },
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
    });
    return (r.stdout ?? "").replace(/\n+$/, "");
  };
  const words = program.words({ model, permissionMode: pmode, remote: session });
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
    ...words,
  ];
  const q = shellWord;
  const leftAsItWas = item ? `; ${itemId} is left as it was` : "";
  if (open) {
    if (env.RISA_OPEN_HERE !== "1" || program.other) {
      // Every session kind starts in the background (RISA-4083): a Claude Code background session
      // reached from Remote Control, no tab opened. RISA_OPEN_HERE=1 keeps the session here anyway
      // (the tests' in-place path).
      const background = program.other ? program.flags : ["--headless"];
      if (program.other && env.RISA_OPEN_HERE === "1") put(2, backgroundLine("hotfix", session, program));
      const started = merged(wrapper, [...sessionArgs(background), prompt()], dir, inDir);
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
      keepOpening();
      claim();
      return 0;
    }
    // In place, the session runs in this process from here: it is opening.
    keepOpening();
    claim();
    const text = prompt();
    process.chdir(dir);
    return start(wrapper, [wrapper, ...sessionArgs([]), text], inDir, { runs: true });
  }
  // No --open: the session that asked carries on in it, so the item is its now.
  keepOpening();
  claim();
  // On another program than the default one the line names it, and whose prompt it renders.
  const promptVars = Object.entries(program.promptEnv)
    .map(([k, v]) => `${k}=${v} `)
    .join("");
  const flags = program.flags.map((f) => `${f} `).join("");
  const promptLine = `"$(${promptVars}${promptSh} hotfix ${name} ${q(fix || "<the fix>")})"`;
  put(
    1,
    `\nStart its session in a new terminal (or rerun with --open; or carry on in the one that asked for it):\n  cd ${dir} && ${wrapper} ${session} ${flags}-- ${words.map(q).join(" ")} ${promptLine}\n`,
  );
  return 0;
}

/** What tells the worktree at DIR from an earlier one of its name: its `.git` file, written as it is made; "" with none. */
function madeAs(dir: string): string {
  const made = statSync(join(dir, ".git"), { throwIfNoEntry: false });
  return made ? `${made.ino}:${made.mtimeMs}` : "";
}

/** What a rerun with FIX leaves a hotfix opened with WORDS: FIX below them; null when it says nothing new. */
function openedAgain(words: string, fix: string): string | null {
  const reopened = "\n\nOpened again with:\n\n";
  if (fix === "" || words.split(reopened).includes(fix)) return null;
  return words ? `${words}${reopened}${fix}` : fix;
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

const require = createRequire(import.meta.url);
type SessionsModule = typeof import("../sessions/door.ts");
/** @returns sessions' door, loaded by a hotfix alone: every command loads this file */
const sessionsModule = (): SessionsModule => require("../sessions/door.ts");
const sendModule = (): typeof import("./message-send.ts") => require("./message-send.ts");
/** Each command's name (its route entry's) to its function. */
export const hotfixArms: [string, Command][] = [["hotfix", hotfix]];
