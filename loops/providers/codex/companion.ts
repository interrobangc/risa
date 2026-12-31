// A driver's companion (PAGE.md, The companion): the command its launch handed in, which the driver starts, talks
// with in JSON lines (one object a line, over the command's stdin and stdout; its stderr goes to the session's log)
// and ends by closing its stdin. The driver knows nothing of what the companion does with what it is told.
//
// A text comes in steps, so that a companion that dies at any of them loses and repeats nothing: it has the driver
// `hold` a note of its own under the text's id, then hands the text over (`take`), hears `taken` or `refused`, does
// what follows, and says it is `settled`. A companion that is started again hears in its `hello` each text not
// settled, with its note and how far it came.
//
// One that dies is started again after a wait, doubled at each death in a row; one that has died MAX_DEATHS times
// in a row is given up: it is started again when the driver asks (`retry`), and every five minutes while there is
// something it was never told or hasn't settled. Each death is logged.
//
// A text taken ONCE is never handed over again whatever its outcome, so more is told of it: `refused` only where it
// surely never reached the program, `unsure` where it may have, and `entered` once the program says it is in the
// thread, which nothing after undoes. A turn's end, and an answer that couldn't be saved, are told again at each start
// until the companion says it has them.
import { spawn } from "node:child_process";
import type { Unsaved } from "./chat-file.ts";
import type { CodexLimits } from "./log.ts";
import { RpcRefusal } from "./rpc.ts";
import type { TurnEnd } from "./turn-facts.ts";

/** How far a text came: held only, being given to the thread, or given to it or refused. */
export type HandedText = (
  | { id: string; note: unknown; state: "held" | "taking" }
  | { id: string; note: unknown; state: "taken"; via: string }
  | { id: string; note: unknown; state: "refused"; error: string }
  /** Once texts only: sent, and no refusal came; in the thread, as the program itself says, its line still to be written; and in the conversation file too. */
  | { id: string; note: unknown; state: "unsure"; error: string }
  | { id: string; note: unknown; state: "confirmed" | "entered" }
) & {
  /** When it was handed over, and when it came to that state, ms; a driver of an older release tells neither. */
  since?: number;
  at?: number;
};

/** What the driver tells, one line each. */
export type DriverTell =
  /** The first line of each start: whose companion it is, how the thread stands, and the texts not settled. */
  | {
      tell: "hello";
      session: string;
      pid: number;
      /** When the driver started, ms. */
      startedMs: number;
      idle: boolean;
      /** The thread has been idle for its wake interval and waits for `wake`. */
      due: boolean;
      texts: HandedText[];
      /** The thread, its running turn, and the launch's conversation file; null: none. A driver of an older release tells none of the three. */
      thread?: string | null;
      turnId?: string | null;
      chatFile?: string | null;
    }
  | { tell: "turn-start"; turnId: string }
  | ({ tell: "turn-end" } & TurnEnd)
  /** An agent's message that couldn't be written to the conversation file at once, and may never be in it. */
  | ({ tell: "unsaved" } & Unsaved)
  /** The thread is idle; `due` once it has been for its wake interval. */
  | { tell: "idle"; due: boolean }
  | { tell: "draft" }
  | { tell: "size"; size: number }
  | { tell: "usage"; limits: CodexLimits; at: number }
  /** How the login did in a turn that ended AT, ms: REFUSED, or good (the turn completed). */
  | { tell: "login"; refused: boolean; at: number }
  | { tell: "denial"; line: string; command: string; thread: string; log: string; cwd: string }
  | { tell: "taken"; id: string; via: string }
  | { tell: "refused"; id: string; error: string }
  | { tell: "unsure"; id: string; error: string }
  /** It is in the thread, and in the conversation file where one is kept. It may come before `taken`, which isn't told then. */
  | { tell: "entered"; id: string }
  /** It is in the thread, but its line can't be written yet: `entered` or its turn's end follows within seconds. */
  | { tell: "confirmed"; id: string };

/** What the companion says, one line each. */
export type CompanionSay =
  /** Keep NOTE under the text's id until it is settled. */
  | { say: "hold"; id: string; note: unknown }
  /** ONCE: never handed over a second time, whatever comes of it. AT: when it was handed over, ms, by the companion's word. */
  | { say: "take"; id: string; text: string; once?: true; at?: number }
  | { say: "settled"; id: string }
  /** An idle thread that is due may carry on. */
  | { say: "wake" }
  /** The session is over: the driver of an idle thread ends itself. */
  | { say: "over"; why: string }
  /** The denial is dealt with: it isn't told again. */
  | { say: "reported" }
  /** The turn's end is dealt with, and the unsaved message ID. */
  | { say: "ended"; turnId: string }
  | { say: "noted"; id: string };

/** A text that was never sent to the program. */
export class NotSent extends Error {}

/** Deaths in a row after which a companion is given up. */
export const MAX_DEATHS = 5;
/** The wait before the first restart, ms. */
const RESTART_MS = 1_000;
/** One given up is tried again after this many first waits (five minutes), while it is still owed something. */
const TRY_AGAIN = 300;
/** A companion that ran this long before it died starts its count of deaths afresh, ms. */
const STEADY_MS = 60_000;

export interface Companion {
  /** Starts it; what is told before then is told at its start, where it still matters. */
  start(): void;
  tell(
    t: Exclude<DriverTell, { tell: "hello" | "taken" | "refused" | "unsure" | "entered" | "confirmed" }>,
  ): void;
  /** The once text ID is in the thread. */
  entered(id: string): void;
  /** The once text ID is in the thread, its line not yet in the conversation file. */
  confirmed(id: string): void;
  /** Starts one given up once more: `back` once it says a word, else `gone` again. False, starting none, when one runs or is about to. */
  retry(): boolean;
  /** Closes its stdin: it ends by itself. */
  end(): void;
}

export interface CompanionOpts {
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The log's file descriptor, for its stderr. */
  logFd: number;
  log: (event: string, data?: Record<string, unknown>) => void;
  restartMs?: number;
  hello: () => Omit<Extract<DriverTell, { tell: "hello" }>, "tell" | "texts">;
  /** Gives the thread a text under its ID; rejects when it takes none, with a NotSent when it was never sent. */
  take: (text: string, of: { id: string; once: boolean }) => Promise<{ via: string }>;
  wake: () => void;
  over: (why: string) => void;
  /** It is given up. */
  gone: () => void;
  /** One given up runs again. */
  back: () => void;
}

/** The companion of one driver, not yet started. */
export function companionOf(opts: CompanionOpts): Companion {
  const { log } = opts;
  let child: ReturnType<typeof spawn> | null = null;
  let deaths = 0;
  let ended = false;
  let givenUp = false;
  let timer: NodeJS.Timeout | null = null;
  /** The next try of one given up. */
  let again: NodeJS.Timeout | null = null;
  const texts = new Map<string, HandedText>();
  /** The last size and denial, told again at each start: one told to a companion that died may be lost. */
  const last = new Map<string, DriverTell>();
  /** The ends of turns and the unsaved messages it hasn't said it has, by their ids. */
  const owed = new Map<string, DriverTell>();
  /** Each usage window's last reading, told again so too: a snapshot may name one window alone. */
  const windows = new Map<string, { at: number; limits: CodexLimits }>();
  /** The windows' readings, those of one time in one line, oldest first. */
  const usages = (): DriverTell[] => {
    const byTime = new Map<number, CodexLimits>();
    for (const { at, limits } of windows.values()) byTime.set(at, { ...byTime.get(at), ...limits });
    return [...byTime].sort(([a], [b]) => a - b).map(([at, limits]) => ({ tell: "usage", limits, at }));
  };

  const write = (t: DriverTell) => void child?.stdin?.write(`${JSON.stringify(t)}\n`);

  const outcome = (text: HandedText) => {
    texts.set(text.id, { ...text, since: texts.get(text.id)?.since, at: Date.now() });
    if (text.state === "taken") write({ tell: "taken", id: text.id, via: text.via });
    else if (text.state === "refused" || text.state === "unsure")
      write({ tell: text.state, id: text.id, error: text.error });
  };
  /** The outcome of a text taken once: none for one settled, or in the thread already. */
  const onceOutcome = (text: HandedText) => {
    const known = texts.get(text.id);
    if (known && known.state !== "entered" && known.state !== "confirmed") outcome(text);
  };

  const hear = (m: CompanionSay) => {
    if (givenUp) {
      givenUp = false;
      log("companion back");
      opts.back();
    }
    switch (m.say) {
      case "hold":
        return void texts.set(m.id, { id: m.id, note: m.note, state: "held" });
      case "take": {
        const { id } = m;
        const note = texts.get(id)?.note ?? null;
        texts.set(id, { id, note, state: "taking", since: m.at ?? Date.now() });
        if (m.once)
          return void opts.take(m.text, { id, once: true }).then(
            ({ via }) => onceOutcome({ id, note, state: "taken", via }),
            (e: Error) => {
              const state = e instanceof RpcRefusal || e instanceof NotSent ? "refused" : "unsure";
              onceOutcome({ id, note, state, error: e.message });
            },
          );
        return void opts.take(m.text, { id, once: false }).then(
          ({ via }) => outcome({ id, note, state: "taken", via }),
          (e: Error) => outcome({ id, note, state: "refused", error: e.message }),
        );
      }
      case "settled":
        return void texts.delete(m.id);
      case "wake":
        return opts.wake();
      case "over":
        return opts.over(m.why);
      case "reported":
        return void last.delete("denial");
      case "ended":
        return void owed.delete(m.turnId);
      case "noted":
        return void owed.delete(m.id);
      default:
        log("companion said nothing known", { said: m });
    }
  };

  const tryAgain = () => {
    again = setTimeout(
      () => (texts.size || owed.size ? start() : tryAgain()),
      (opts.restartMs ?? RESTART_MS) * TRY_AGAIN,
    );
  };

  const start = () => {
    timer = null;
    if (again) clearTimeout(again);
    again = null;
    if (ended) return;
    const [bin, ...args] = opts.command as [string, ...string[]];
    const startedAt = Date.now();
    let over = false;
    const died = (how: string) => {
      if (over) return;
      over = true;
      child = null;
      if (ended) return;
      if (Date.now() - startedAt >= STEADY_MS) deaths = 0;
      deaths++;
      if (deaths >= MAX_DEATHS) {
        givenUp = true;
        log("companion gone", { how, deaths, held: [...texts.values()] });
        tryAgain();
        return opts.gone();
      }
      const waitMs = (opts.restartMs ?? RESTART_MS) * 2 ** (deaths - 1);
      log("companion died", { how, deaths, waitMs });
      timer = setTimeout(start, waitMs);
    };
    const c = spawn(bin, args, { cwd: opts.cwd, env: opts.env, stdio: ["pipe", "pipe", opts.logFd] });
    child = c;
    c.on("error", (e: Error) => died(e.message));
    // `close`, not `exit`: what it said before it died has all been read by then.
    c.on("close", (code: number | null, signal: string | null) =>
      died(signal ? `signal ${signal}` : `code ${code}`),
    );
    c.stdin.on("error", (e: Error) => log("companion not told", { error: e.message }));
    c.stdout.setEncoding("utf8");
    let buf = "";
    c.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let said: CompanionSay;
        try {
          said = JSON.parse(line) as CompanionSay;
        } catch (e) {
          log("companion's line not read", { line: line.slice(0, 500), error: (e as Error).message });
          continue;
        }
        hear(said);
      }
    });
    write({ tell: "hello", ...opts.hello(), texts: [...texts.values()] });
    for (const t of [...owed.values(), ...last.values(), ...usages()]) write(t);
  };

  return {
    start,
    tell(t) {
      if (t.tell === "size" || t.tell === "denial" || t.tell === "login") last.set(t.tell, t);
      if (t.tell === "turn-end") owed.set(t.turnId, t);
      if (t.tell === "unsaved") owed.set(t.id, t);
      if (t.tell === "usage")
        for (const [name, window] of Object.entries(t.limits))
          windows.set(name, { at: t.at, limits: { [name]: window } });
      write(t);
    },
    entered(id) {
      const known = texts.get(id);
      if (!known) return;
      texts.set(id, { id, note: known.note, state: "entered", since: known.since });
      write({ tell: "entered", id });
    },
    confirmed(id) {
      const known = texts.get(id);
      if (!known) return;
      texts.set(id, { id, note: known.note, state: "confirmed", since: known.since, at: Date.now() });
      write({ tell: "confirmed", id });
    },
    retry() {
      if (child || timer) return false;
      start();
      return true;
    },
    end() {
      ended = true;
      if (timer) clearTimeout(timer);
      if (again) clearTimeout(again);
      child?.stdin?.end();
    },
  };
}
