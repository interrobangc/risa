// The files agents sent the user (files-in-chat, RISA-6387): the courier's fourth loop. The publisher hands it each send
// it reads in a conversation, whose files it copies at once (sent-file-store.ts) and puts on the hub from there
// (hub-sent-files.ts), on a connection of its own: a large one holds up no turn and no take.
//
// What waits is in that folder alone, so the next courier goes on with it, and a file put twice is one row. One whose
// put fails stays and is tried again, after the others, until it is stale.
import { HubDown, HubOld } from "../store/hub-db.ts";
import type { Db, connect as connectHub } from "../store/hub-db.ts";
import type { SentFiles } from "../providers/door.ts";
import type { CourierOp } from "./courier.ts";
import { hubLink } from "./hub-link.ts";
import type { PutAnswer } from "./hub-sent-files.ts";
import { dropStaged, dropStaleStaged, hasCopy, readStaged, stage, waiting } from "./sent-file-store.ts";
import type { Sender } from "./sent-file-store.ts";

/** How often it looks with nobody asking, and how long a file whose put failed is left. */
const EACH_MS = 60_000;
const CLEAN_MS = 3_600_000;
/** How long a put under way at the stop may still take. */
const STOP_MS = 2_000;
/** The seconds a call may take at least: 10 MB on a slow line. */
const CALL_SECONDS = 120;

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type Files = {
  /** WHO's conversation was read, and SENT in it. Never throws: a file that can't be copied is told. */
  take(who: Sender, sent: SentFiles[] | undefined): void;
  /** Resolves once it has stopped, a put under way made or cut off (STOP_MS). */
  done: Promise<void>;
};

export function startFiles({
  env,
  signal,
  log,
  connect,
  call: hubCall,
}: {
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  log: (line: string) => void;
  connect: typeof connectHub;
  call: (db: Db, op: CourierOp, args: any) => Promise<any>;
}): Files {
  const link = hubLink({ env, connect, log, seconds: CALL_SECONDS });
  /** The last thing said of each subject: a fault that lasts is one line. */
  const said = new Map<string, string>();
  const say = (of: string, line: string) => {
    if (said.get(of) !== line) log(line);
    said.set(of, line);
  };

  let isNudged = false;
  let wakeUp = () => {};
  /** The hub is out: a file sent meanwhile doesn't shorten the wait for it. */
  let isOut = false;
  const nudge = () => {
    if (isOut) return;
    isNudged = true;
    wakeUp();
  };
  async function rest(ms: number) {
    if (!isNudged && !signal.aborted)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        wakeUp = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    isNudged = false;
  }

  let isCut = false;
  const call = async (op: CourierOp, args?: unknown) => {
    const hub = await link.open();
    if (isCut) throw new HubDown("the courier is stopping");
    const answer = await hubCall(hub, op, args);
    link.served();
    said.delete("hub");
    return answer;
  };

  /** When each file's put last failed. */
  const failed = new Map<string, number>();
  /** Since when no copy may be stored, as the hub last said. */
  let heldAt = -Infinity;

  /** The file ID put on the hub. Throws where the hub is out. */
  async function put(id: string) {
    try {
      if (Date.now() - heldAt < EACH_MS && hasCopy(id, env)) return;
      const ask = readStaged(id, env);
      if (!ask) return;
      // Until it has an answer: one that takes the connection with it each time comes after the others.
      failed.set(id, Date.now());
      const answer: PutAnswer = await call("files.put", ask);
      if ("wait" in answer) {
        failed.delete(id);
        heldAt = Date.now();
        return say("wait", `files that agents sent wait here: ${answer.wait}`);
      }
      if (ask.data != null) said.delete("wait");
      if ("refused" in answer)
        log(`${ask.file}, sent by ${ask.project}/${ask.name}, isn't put on the hub: ${answer.refused}`);
      dropStaged(id, env);
      failed.delete(id);
      said.delete(id);
    } catch (e) {
      if (e instanceof HubDown || e instanceof HubOld) throw e;
      // fallback: it stays, and is tried again until it is stale
      failed.set(id, Date.now());
      say(id, `the sent file ${id} isn't on the hub yet: ${why(e)}`);
    }
  }

  let cleanedAt = -Infinity;
  /** What is past its days goes, here and on the hub. Throws where the hub is out: it is tried again. */
  async function clean() {
    if (Date.now() - cleanedAt < CLEAN_MS) return;
    try {
      const gone = dropStaleStaged(env);
      if (gone) log(`removed ${gone} old or half-written copies of sent files`);
    } catch (e) {
      say("clean", `the old copies of sent files couldn't be removed: ${why(e)}`);
    }
    try {
      const gone = await call("files.expire");
      if (gone) log(`${gone} copies of sent files on the hub were past their days`);
    } catch (e) {
      if (e instanceof HubDown || e instanceof HubOld) throw e;
      log(`the hub's old copies of sent files couldn't be removed: ${why(e)}`);
    }
    cleanedAt = Date.now();
  }

  async function round() {
    await clean();
    const ids = waiting(env);
    for (const id of failed.keys())
      if (!ids.includes(id)) {
        failed.delete(id);
        said.delete(id);
      }
    const last = (id: string) => failed.get(id) ?? 0;
    for (const id of ids.sort((a, b) => last(a) - last(b))) {
      if (signal.aborted) return;
      // Its own fault, which the next moment won't mend.
      if (said.has(id) && Date.now() - last(id) < EACH_MS) continue;
      await put(id);
    }
  }

  async function run() {
    let cut: NodeJS.Timeout | undefined;
    const cutOff = () => {
      isCut = true;
      void link.close();
    };
    signal.addEventListener("abort", () => {
      wakeUp();
      // A connection that isn't there yet is not waited for.
      if (link.db()) cut = setTimeout(cutOff, STOP_MS);
      else cutOff();
    });
    while (!signal.aborted) {
      let restMs = EACH_MS;
      isOut = false;
      try {
        await round();
      } catch (e) {
        if (!signal.aborted) say("hub", `sent files can't be put on the hub: ${why(e)}`);
        isOut = true;
        isNudged = false;
        restMs = (await link.lost(e)) ?? EACH_MS;
      }
      await rest(restMs);
    }
    clearTimeout(cut);
    await link.close();
  }

  return {
    take(who, sent) {
      if (!sent) return;
      for (const one of sent)
        for (const fault of stage(who, one, env))
          log(`a file ${who.project}/${who.name} sent couldn't be copied: ${fault}`);
      nudge();
    },
    done: run(),
  };
}
