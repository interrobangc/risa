// The courier (realtime-chat-courier-1, RISA-5548): the one process on each machine that brings phone chat's messages
// to the sessions here. What it knows of sessions, claims and folders is handed to it (CourierFacts).
//
// It listens on the hub's `console` channel and passes at each notification and every PASS_MS: it settles takes whose
// answer was lost, tells the hub what may not have been answered, raises a flag and wakes a session where
// mail waits (courier-pass.ts), and beats. At its socket (courier-socket.ts) a session's own hook asks for its mail, and
// the console here sends. The agents' own turns go out by a loop beside this one (run-publish.ts), started here.
//
// A message is claimed once, by console.take, which is never called twice for one token. A take is announced in
// the session's run file before the call and settled after it, so one cut off anywhere (a crash, the hub lost) is
// asked about later by its token, and what it claimed is told as unanswered: never given again. A message found to
// have a bad signature is noted there too, before the hub is asked to reject it.
// A message's pictures are fetched before it may be taken, by a third loop (courier-pictures.ts), and named in its text;
// old ones are removed here each hour, with the hub or without.
// The files an agent sent the user go out by a fourth loop (courier-files.ts), which the publisher hands them.
// It keeps nothing of its own but those, until the hub has them: started again, it reads all this from the run files and the hub.
import { createHash, randomUUID } from "node:crypto";
import { isSessionName } from "../shared/session-name.ts";
import { releaseOf } from "../shared/this-release.ts";
import { HubDown, HubOld, connect as connectHub } from "../store/hub-db.ts";
import type { Db } from "../store/hub-db.ts";
import { verifyConsoleEnvelope } from "./console-envelope.ts";
import { beatRun, courierPass } from "./courier-pass.ts";
import { startFiles } from "./courier-files.ts";
import { startPictures, withPictures } from "./courier-pictures.ts";
import type { RunHere, SeenRun, Waiting } from "./courier-pass.ts";
import { listenCourier } from "./courier-socket.ts";
import type { CourierRequest, HandAnswer, HandAsk } from "./courier-socket.ts";
import { consoleOps } from "./hub-console.ts";
import type { Owner, Queued, TakeAnswer } from "./hub-console.ts";
import { hubLink } from "./hub-link.ts";
import { runTurnsOps } from "./hub-run-turns.ts";
import { sentFilesOps } from "./hub-sent-files.ts";
import type { PostResult } from "./inbox-sweep.ts";
import { readConsoleKey } from "./messages.ts";
import { dropStalePictures } from "./picture-files.ts";
import { startPublisher } from "./run-publish.ts";
import type { LogHere, RunRef, StopHere } from "./run-publish.ts";

const PASS_MS = 5_000;
const EXPIRE_MS = 60_000;
const BEAT_MS = 20_000;
const CLEAN_MS = 3_600_000;
/** A take that isn't on the hub this long after it began never will be: its own limit there is long past. */
const NEVER_MADE_MS = 60_000;

/** A take: the run that asked, by its records' folder, its name and launch, and the take's token. */
export type TakeId = { folder: string; name: string; launch: string; token: string };
/** A session's run file that can't be read: where it is, why, and when it was last written (ms). */
export type BadFile = { name: string; launch: string; path: string; why: string; at: number };
/** How long after a bad file couldn't be told of it is tried again. */
const TELL_AGAIN_MS = 5 * 60_000;
/** What the courier is told of this machine; none of it reaches the hub but `holders`. */
export type CourierFacts = {
  machine: string;
  /** The projects here, by their records' folder. */
  projects(): { project: string; folder: string }[];
  /**
   * The live sessions whose records are in FOLDER, and what sessions there left with no answer known, by name. The run
   * file of one that is over goes, unless KEEP says that a conversation it names is still to be read. FAULTS: the runs
   * whose conversation can't be asked for, which `logs` tells too. BAD: the run files that can't be read: each costs
   * its own session alone, and is told to the project (`tellBad`).
   */
  look(
    folder: string,
    now: number,
    keep: (log: LogHere) => boolean,
  ): Promise<{
    runs: Omit<RunHere, "project">[];
    left: { name: string; ids: string[] }[];
    bad: BadFile[];
    faults: string[];
  }>;
  /** Tells PROJECT, whose records' folder is FOLDER, of FILE, once however often it is asked; throws where it can't. */
  tellBad(folder: string, file: BadFile): Promise<void>;
  /** The machine whose claim holds a name's topic, or null, as the hub's claims say now. */
  holders(db: Db): Promise<(project: string, name: string) => string | null>;
  /** Why the session of ASK may take nothing now, or null. */
  whyNot(ask: HandAsk): string | null;
  /** A take is announced (`ok`), or may not be made; settled with what it claimed; or was lost: what it claimed is left. */
  beginTake(take: TakeId): Promise<string>;
  settleTake(take: TakeId, ids: string[]): Promise<void>;
  /** IDS of the take have a bad signature, kept with it until they are rejected. */
  badTake(take: TakeId, ids: string[]): Promise<void>;
  lostTake(take: TakeId, ids: string[]): Promise<void>;
  /** The takes in FOLDER no hook waits for any more. */
  openTakes(folder: string, now: number): (TakeId & { at: number; bad: string[] })[];
  setOwner(
    run: Pick<RunHere, "folder" | "name" | "launch">,
    conversation: string,
    owner: Owner,
    ours: boolean,
  ): Promise<void>;
  /** Those left are told. */
  clearLeft(folder: string, name: string, ids: string[]): Promise<void>;
  flag(run: RunHere, up: boolean): void;
  wake(run: RunHere, text: string): Promise<PostResult>;
  /** The conversations the run files in FOLDER name, for those whose program's file can be read so; FAULTS: what couldn't be read. */
  logs(folder: string): { logs: LogHere[]; faults: string[] };
  /** CONVERSATION, which RUN held before, is done with; false: there is more of it than was SEEN. */
  readLog(
    run: RunRef,
    conversation: string,
    seen: { sizes: Record<string, number>; stops: string[] } | null,
  ): Promise<boolean>;
  /** STOP is settled: by the message ENTRY, or null, its answer never came. OPEN: the turns of its conversation's Stops that still wait. */
  stopTold(stop: StopHere, entry: string | null, open: (string | null)[]): Promise<void>;
  /** No conversation in FOLDER is to be read. */
  forgetLogs(folder: string): void;
};

const OPS = { ...consoleOps, ...runTurnsOps, ...sentFilesOps };
/** The hub's operations the courier calls. */
export type CourierOp = keyof typeof OPS;
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A wake's line: no message's text, and never the same twice, as a repeated line may be dropped. */
const wakeText = () =>
  `Risa: phone chat waits for this session (wake ${randomUUID().slice(0, 8)}). Its messages come beside this line, from Risa's hook. If none came, there is nothing to do: end the turn.`;

/** The courier, until SIGNAL: resolves once every request under way is answered. Run it under its lock alone. */
export async function runCourier(
  facts: CourierFacts,
  {
    env = process.env,
    signal,
    log,
    connect = connectHub,
    call: hubCall = (db, op, args) => (OPS[op] as (db: Db, args: any) => Promise<any>)(db, args),
    passMs = PASS_MS,
    beatMs = BEAT_MS,
    now,
  }: {
    env?: NodeJS.ProcessEnv;
    signal: AbortSignal;
    log: (line: string) => void;
    connect?: typeof connectHub;
    /** The hub's operation OP (tests cut it off). */
    call?: (db: Db, op: CourierOp, args: any) => Promise<any>;
    passMs?: number;
    beatMs?: number;
    /** The publisher's clock (tests move it). */
    now?: () => number;
  },
): Promise<void> {
  const startedAt = new Date().toISOString();
  const link = hubLink({ env, connect, log });
  /** The projects switched on, as the last pass knew them. */
  let switched: { project: string; folder: string; since?: string }[] = [];
  let doorAt: string | null = null;
  let waiting: Waiting = {};
  let expiredAt = -Infinity;
  let beatAt = -Infinity;
  let cleanedAt = -Infinity;
  let told = "";
  /** Says LINE unless it was the last thing said: a fault that lasts is one line. */
  const say = (line: string) => {
    if (line !== told) log(line);
    told = line;
  };
  let nudged = false;
  let wakeUp = () => {};
  const nudge = () => {
    nudged = true;
    wakeUp();
  };
  signal.addEventListener("abort", nudge);
  const rest = async (ms: number) => {
    if (!nudged && !signal.aborted)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        wakeUp = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    nudged = false;
  };

  const call = async (op: CourierOp, args?: unknown) => {
    const hub = link.db();
    if (!hub) throw new HubDown("the courier has no connection to the hub");
    const answer = await hubCall(hub, op, args);
    doorAt = new Date().toISOString();
    return answer;
  };

  /** IDS of TOKEN's take, whose signature is bad, rejected on the hub. */
  async function reject(ids: string[], token: string) {
    for (const id of ids) {
      await call("console.reject", { id, token });
      log(`message ${id} has a bad signature: rejected`);
    }
  }

  /** The tokens of the takes under way here, which settle themselves: no pass judges one of them meanwhile. */
  const taking = new Set<string>();

  /** Messages for ASK's session, whose take is announced: claimed, checked, and settled in its run file. */
  async function take(ask: HandAsk): Promise<HandAnswer> {
    const { folder, name, launch, conversation, token, room } = ask;
    const id: TakeId = { folder, name, launch, token };
    if (!isSessionName(name) || !/^[\w-]+$/.test(launch)) throw new Error("not a session's ask");
    const project = facts.projects().find((p) => p.folder === folder)?.project;
    if (!project) return { refused: "its project isn't one of this machine's" };
    /** Nothing was asked of the hub. */
    const no = async (refused: string) => {
      await facts.settleTake(id, []);
      return { refused };
    };
    if (signal.aborted) return no("the courier is stopping");
    const hub = link.db();
    if (!hub) return no("the hub is down");
    const closed = facts.whyNot(ask);
    if (closed) return no(closed);
    let holder: string | null;
    try {
      holder = (await facts.holders(hub))(project, name);
    } catch (e) {
      say(`the claims can't be read: ${why(e)}`);
      return no("the claims can't be read");
    }
    if (holder !== null && holder !== facts.machine) return no(`${holder} runs its topic`);
    const begun = await facts.beginTake(id);
    if (begun !== "ok") return no(begun);
    // As they are now: a pass forgets those of a message once it is claimed.
    const held = pictures.settled();
    const ready = [...held.keys()];
    const who = { project, name, machine: facts.machine, run: launch, conversation, token, room, ready };
    let answer: TakeAnswer;
    try {
      answer = await call("console.take", who);
    } catch (e) {
      // It may have been made: the token stays in the run file, and a pass asks what became of it.
      say(`a take for ${project}/${name} got no answer: ${why(e)}`);
      return { refused: "the hub didn't answer" };
    }
    if ("refused" in answer) {
      await facts.setOwner(id, conversation, answer.owner, false);
      return no("the conversation is another session's");
    }
    if (answer.used) {
      await facts.lostTake(id, answer.used);
      return { refused: "this take was made before" };
    }
    const key = readConsoleKey(env);
    const good = answer.messages.filter((m) => verifyConsoleEnvelope(m, key) !== "bad");
    const bad = answer.messages.filter((m) => !good.includes(m)).map((m) => m.id);
    try {
      if (bad.length) await facts.badTake(id, bad);
      await reject(bad, token);
    } catch (e) {
      // The token stays here too: a pass rejects these and tells the others, as none was given.
      say(`a bad signature for ${project}/${name} isn't rejected yet: ${why(e)}`);
      return { refused: "the hub didn't answer" };
    }
    await facts.settleTake(
      id,
      good.map((m) => m.id),
    );
    const messages = good.map((m) => ({ id: m.id, text: withPictures(m, held.get(m.id)) }));
    return { messages, word: key ? "user" : "claim" };
  }

  async function answer({ ask, ...a }: CourierRequest & Record<string, any>): Promise<unknown> {
    if (ask === "take") {
      taking.add(a.token);
      return take(a as HandAsk).finally(() => taking.delete(a.token));
    }
    if (ask === "send") {
      // The bytes are the request's `pictures` alone, and never on the connection the takes use.
      const message = { ...a.envelope, data: a.pictures };
      return a.pictures === undefined ? call("console.send", message) : pictures.send(message);
    }
    if (ask === "cancel") return call("console.cancel", a);
    if (ask === "lookup") return call("console.lookup", a);
    throw new Error(`this courier has no "${ask}"`);
  }

  /** What became of the takes nobody waits for. */
  async function settleLost(folder: string) {
    const asked = Date.now();
    const open = facts.openTakes(folder, asked).filter((t) => !taking.has(t.token));
    if (!open.length) return;
    const claimed: Record<string, string[]> = await call("console.taken", {
      machine: facts.machine,
      tokens: open.map((t) => t.token),
    });
    // One whose session's lock is held is left to the next pass, and holds up no other session's.
    for (const t of open)
      await part(async () => {
        const ids = claimed[t.token] ?? [];
        const bad = ids.filter((id) => t.bad.includes(id));
        await reject(bad, t.token);
        if (ids.length || asked - t.at >= NEVER_MADE_MS)
          await facts.lostTake(
            t,
            ids.filter((id) => !bad.includes(id)),
          );
      });
  }

  async function bind(run: RunHere) {
    if (!run.chat || !run.conversation || run.owner !== null) return;
    const { project, name, conversation } = run;
    const owner: Owner = await call("console.bind", { project, name, conversation });
    const ours = owner.project === project && owner.name === name;
    await facts.setOwner(run, conversation, owner, ours);
    run.owner = ours ? "ours" : owner;
    if (!ours)
      log(`${project}/${name} is on ${owner.project}/${owner.name}'s conversation: it takes no phone chat`);
  }

  async function wake(run: SeenRun) {
    const r = await facts.wake(run, wakeText());
    if (r.ok === false) log(`${run.project}/${run.name} wasn't woken: ${r.reason}`);
  }

  /** When each bad run file was last told of, or its telling tried; Infinity: it is told. */
  const badTold = new Map<string, number>();
  /** Tells of FILE, beside the pass, as that takes seconds. */
  function tellBad(folder: string, file: BadFile) {
    const key = `${file.path} ${file.at}`;
    if (Date.now() - (badTold.get(key) ?? -Infinity) < TELL_AGAIN_MS) return;
    badTold.set(key, Infinity);
    log(`${file.name} takes no phone chat: ${file.path} can't be read: ${file.why}`);
    facts.tellBad(folder, file).catch((e) => {
      badTold.set(key, Date.now());
      log(`${file.path} couldn't be told of: ${why(e)}`);
    });
  }

  /** STEP, whose fault is told and stops nothing beside it, unless the hub itself is out. */
  async function part(step: () => Promise<unknown>) {
    try {
      await step();
    } catch (e) {
      if (e instanceof HubDown || e instanceof HubOld) throw e;
      failed = true;
      say(`part of the pass failed: ${why(e)}`);
    }
  }
  let failed = false;

  async function beat(runs: SeenRun[]) {
    const key = readConsoleKey(env);
    await call("courier.beat", {
      machine: facts.machine,
      release: releaseOf(),
      startedAt,
      doorAt,
      keyPrint: key && createHash("sha256").update(key).digest("hex").slice(0, 12),
      runs: runs.map((run) => beatRun(run, publisher.behind(run))),
    });
    beatAt = Date.now();
  }

  async function pass(db: Db) {
    failed = false;
    const projects = facts.projects();
    const names = projects.map((p) => p.project);
    const { on, since, rows }: Queued = await call("console.queued", { projects: names });
    switched = projects.filter((p) => on.includes(p.project)).map((p) => ({ ...p, since: since[p.project] }));
    const holderOf = await facts.holders(db);
    const runs: SeenRun[] = [];
    const faults: string[] = [];
    for (const { project, folder } of projects)
      await part(async () => {
        await settleLost(folder);
        if (!on.includes(project)) facts.forgetLogs(folder);
        const seen = await facts.look(folder, Date.now(), publisher.keep);
        for (const file of seen.bad) if (on.includes(project)) tellBad(folder, file);
        // The publisher tells those of a project switched on.
        if (!on.includes(project)) faults.push(...seen.faults);
        for (const run of seen.runs) {
          const holder = holderOf(project, run.name);
          runs.push({ ...run, project, mayTake: holder === null || holder === facts.machine });
        }
        for (const { name, ids } of seen.left)
          await part(async () => {
            await call("console.unanswered", { ids, machine: facts.machine });
            await facts.clearLeft(folder, name, ids);
          });
      });
    await part(async () => {
      if (faults.length) throw new Error(faults.join("; "));
    });
    for (const run of runs) if (on.includes(run.project)) await part(() => bind(run));
    const ready = [...pictures.settled().keys()];
    const step = courierPass(waiting, { now: Date.now(), runs, queued: rows, ready });
    pictures.want(
      step.pictured,
      rows.map((r) => r.id),
    );
    waiting = step.waiting;
    for (const { run, up } of step.flags) await part(async () => facts.flag(run, up));
    await Promise.all(step.wakes.map(wake));
    for (const { id, reason } of step.refuse)
      await part(() => call("console.refuse", { id, machine: facts.machine, reason }));
    if (Date.now() - expiredAt >= EXPIRE_MS)
      await part(async () => {
        await call("console.expire");
        expiredAt = Date.now();
      });
    if (Date.now() - beatAt >= beatMs) await part(() => beat(runs));
  }

  /** Listens on its own connection, which opens itself again: each time, what came meanwhile is looked for. */
  const listen = (db: Db) => {
    const ours = (project: string) => facts.projects().some((p) => p.project === project);
    return db.listen("console", (project) => ours(project) && nudge(), nudge);
  };
  const files = startFiles({ env, signal, log, connect, call: hubCall });
  const publisher = startPublisher(facts, {
    env,
    signal,
    log,
    connect,
    call: hubCall,
    projects: () => switched,
    passMs,
    takeFiles: files.take,
    ...(now ? { now } : {}),
  });
  const pictures = startPictures({ env, signal, log, connect, call: hubCall, nudge });
  /** Removes the old pictures here. */
  function clean() {
    if (Date.now() - cleanedAt < CLEAN_MS) return;
    cleanedAt = Date.now();
    try {
      const gone = dropStalePictures(env);
      if (gone) log(`removed ${gone} old picture folders or half-written files`);
    } catch (e) {
      log(`the old pictures couldn't be removed: ${why(e)}`);
    }
  }
  const door = await listenCourier(answer, { env, log });
  log(`started, pid ${process.pid}, release ${releaseOf() ?? "unknown"}, as ${facts.machine}`);
  // A connection that isn't there yet is not waited for.
  signal.addEventListener("abort", () => void (link.db() ?? link.close()));
  while (!signal.aborted) {
    let restMs = passMs;
    clean();
    try {
      await pass(await link.open(listen));
      if (!failed) say("serving");
      link.served();
    } catch (e) {
      say(`the pass failed: ${why(e)}`);
      restMs = (await link.lost(e)) ?? restMs;
    }
    await rest(restMs);
  }
  await door.close();
  await pictures.stop();
  await publisher.done;
  await files.done;
  await link.close();
  log(`stopped, pid ${process.pid}`);
}
