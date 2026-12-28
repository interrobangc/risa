// Phone chat for a Codex session (realtime-chat-codex, RISA-5633): its companion (codex-companion.ts) is its hand.
// It binds the launch's run file (chat-run.ts), keeps it true to the turns the driver tells of, takes messages from
// this machine's courier and hands each take to the thread as one text, ONCE: the take's token is the text's id.
//
// What became of a text is the driver's to tell: `entered`, Codex has it in the conversation, which is all that
// counts as given (`confirmed`: it has, and only its line is still to be written, so no wait ends it); `refused`, it never had it; `taken` and `unsure`, it may enter yet, which is waited for until its
// turn's end or HELD_MS and UNSURE_MS. A text that never entered is told as "may not have been answered", and none is
// handed over a second time. One text is out at a time.
//
// The acts run one by one, in the order they came, so a turn's end never comes in the middle of a take. Before the
// first, the session's record must name this driver: the ends of turns that came before wait for it. One that fails
// (the run file's lock, a full disk) is tried again, and those after it wait.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { CompanionSay, DriverTell, HandedText } from "../providers/door.ts";
import { noteStop } from "./chat-logs.ts";
import * as chat from "./chat-run.ts";
import { take } from "./chat-take.ts";

/** How long a text with no answer from Codex may still enter the conversation. */
export const UNSURE_MS = 60_000;
/** How often it looks whether mail waits, and how long after a take that brought none. */
const POLL_MS = 500;
const NONE_MS = 2_000;
/** How long after a failed act it is tried again, and how long the acts left at the driver's end may take. */
const RETRY_MS = 1_000;
const END_MS = 3_000;

type Told<T extends DriverTell["tell"]> = Extract<DriverTell, { tell: T }>;
type Outcome = "taken" | "refused" | "unsure" | "confirmed" | "entered";

/** Whether NOTE, held with a text, is this module's: the text's token. */
const isChatNote = (note: unknown): boolean => typeof (note as { chat?: unknown } | null)?.chat === "string";

export interface CodexChat {
  /** Whether TEXT, told in `hello`, is phone chat's. */
  owns(text: HandedText): boolean;
  turnStart(turnId: string): void;
  turnEnd(end: Told<"turn-end">): void;
  unsaved(lost: Told<"unsaved">): void;
  /** What became of the text ID; nothing for one that isn't phone chat's. */
  heard(id: string, outcome: Outcome): void;
  /** The driver is gone: what was told is still done, for a while. */
  end(): Promise<void>;
}

/**
 * Phone chat for the driver HELLO is of, whose program is CLI. MINE says whether the session's record, read afresh,
 * names it. With no thread or no conversation file (a driver of an older release), or no run in ENV, it is off: it
 * takes nothing and keeps nothing.
 */
export function codexChat({
  hello,
  env,
  cli,
  mine,
  say,
  log,
  pollMs = POLL_MS,
  now = Date.now,
}: {
  hello: Told<"hello">;
  env: NodeJS.ProcessEnv;
  cli: string;
  mine: () => boolean;
  say: (s: CompanionSay) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  pollMs?: number;
  now?: () => number;
}): CodexChat {
  const { thread, chatFile, pid } = hello;
  const run = thread && chatFile ? chat.runOf(env) : null;
  const texts = hello.texts.filter((t) => isChatNote(t.note));
  const owns = (text: HandedText) => isChatNote(text.note);
  if (!run || !thread || !chatFile) {
    for (const { id } of texts) say({ say: "settled", id });
    return {
      owns,
      turnStart() {},
      turnEnd: ({ turnId }) => say({ say: "ended", turnId }),
      unsaved: ({ id }) => say({ say: "noted", id }),
      heard() {},
      async end() {},
    };
  }

  let over = false;
  let bound = false;
  /** The text on its way, and until when it may still enter. */
  let out: { token: string; until: number } | null = null;
  /** The turn that ran at the start, until it is opened. */
  let running = hello.turnId ?? null;
  let takeAt = 0;
  /** The turns told as over: the driver may tell a short one's start after its end. */
  const ended = new Set<string>();

  const settled = (token: string) => {
    if (out?.token === token) out = null;
    say({ say: "settled", id: token });
  };
  /** TOKEN's text never surely reached the conversation. */
  const drop = (token: string) => {
    chat.dropTake(run, token);
    settled(token);
  };
  /** TOKEN's outcome WAS, since AT. */
  const outcome = (token: string, was: Outcome, at: number) => {
    if (out?.token !== token) return;
    if (was === "refused") return drop(token);
    if (was === "unsure") return void (out.until = Math.min(out.until, at + UNSURE_MS));
    if (was === "confirmed") {
      // `entered` or its turn's end comes within seconds, whatever was left of its wait.
      chat.holdTake(run, token, at);
      out.until = at + chat.HELD_MS;
      return;
    }
    // Taken: its wait runs since it was handed over.
    if (was !== "entered") return;
    chat.gaveTake(run, token);
    settled(token);
  };

  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Whether the run file is this driver's; false: its record doesn't name it. */
  const bind = (): boolean => {
    const file = chat.readRun(run);
    if (file?.conversation === thread && file.pid === pid) return true;
    if (!mine()) return false;
    if (!file) chat.reserveRun(run, { program: cli });
    return chat.bindRun(run, { conversation: thread, transcript: chatFile, socket: null, pid }, "", env);
  };
  /** What a companion before this one left, once bound. */
  const recover = () => {
    for (; texts[0]; texts.shift()) {
      // Its wait goes on from when it was handed over, never anew, whatever has become of its claim since.
      const { id, state, at = now(), since = at } = texts[0];
      out = { token: id, until: since + chat.HELD_MS };
      if (state === "held" || state === "refused") drop(id);
      else if (state !== "taking") outcome(id, state, at);
    }
  };
  /** TURNID opens. One before it whose end is still to be told keeps its messages: that end settles them. */
  const open = (turnId: string) => {
    if (!ended.has(turnId)) chat.openTurn(run, turnId, now(), { keep: true });
  };

  let acts: Promise<void> = Promise.resolve();
  let failing = "";
  /** ACT done after those before it, tried again until it is or the driver has been gone too long. */
  const then = (act: () => void) => {
    acts = acts.then(async () => {
      for (;;) {
        try {
          bound ||= bind();
          if (bound) {
            recover();
            if (running) open(running);
            running = null;
            act();
            failing = "";
            return;
          }
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          if (error !== failing) log("phone chat's act failed", { error });
          failing = error;
        }
        // At the end one more try is worth its wait; a record that never named this driver has nothing to keep.
        if (over) return;
        await pause(bound || failing ? RETRY_MS : pollMs);
      }
    });
  };

  const tryTake = async () => {
    if (out && now() >= out.until) {
      log("phone chat's text never entered the conversation", { text: out.token });
      drop(out.token);
    }
    if (over || out || now() < takeAt || !existsSync(chat.mailFlag(run.sessions, run.name)) || !mine())
      return;
    const token = randomUUID();
    // Held by the driver before the take is made: a companion started after this one died knows its token.
    say({ say: "hold", id: token, note: { chat: token } });
    const got = await take(run, thread, env, token);
    if (!got) {
      takeAt = now() + NONE_MS;
      return settled(token);
    }
    if (over) return drop(token);
    const at = now();
    try {
      chat.holdTake(run, token, at);
    } catch (e) {
      drop(token);
      throw e;
    }
    out = { token, until: at + chat.HELD_MS };
    say({ say: "take", id: token, text: got.text, once: true, at });
  };
  /** A look for mail is queued: one at a time. */
  let looking = false;
  const look = () => {
    if (looking || over) return;
    looking = true;
    then(() => {});
    acts = acts
      .then(() => (bound ? tryTake() : undefined))
      // fallback: the next look tries again
      .catch((e: unknown) =>
        log("phone chat's look failed", { error: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => (looking = false));
  };
  const timer = setInterval(look, pollMs);
  look();

  return {
    owns,
    turnStart: (turnId) => then(() => open(turnId)),
    turnEnd: ({ turnId, status, texts: given, last }) =>
      then(() => {
        const answers = status === "completed";
        if (answers && last) noteStop(run, thread, { turn: turnId, said: last.said, id: last.id });
        const answered = given.filter((t) => answers && t.entered).map((t) => t.id);
        const left = given.map((t) => t.id).filter((id) => !answered.includes(id));
        chat.endTurnOf(run, turnId, { answered, left });
        // One that never entered its turn is waited for no longer.
        for (const id of left) if (out?.token === id) settled(id);
        ended.add(turnId);
        say({ say: "ended", turnId });
      }),
    unsaved: ({ turnId, id, said }) =>
      then(() => {
        noteStop(run, thread, { turn: turnId, said, id });
        say({ say: "noted", id });
      }),
    heard(id, was) {
      const at = now();
      then(() => outcome(id, was, at));
    },
    async end() {
      over = true;
      clearInterval(timer);
      await Promise.race([acts, pause(END_MS)]);
    },
  };
}
