#!/usr/bin/env node
// The landing queue's command (landing-queue), for land.sh: the wait
// (land-line.ts) a verb at a time. The project is the config's (RISA_CONFIG)
// store name, as landing/land-fence.ts and coordinator.ts read it; the machine
// live-backend.ts thisMachine; the session RISA_SESSION_NAME.
//
//   enter --branch B [--kind land|ship] [--hot --by user|coordinator] [--keep-file F] [--wait]
//                     waits to be the head; prints the id alone on stdout, progress on
//                     stderr; not live: prints nothing. Exit 0; 1 refused. F, when it
//                     exists and names B, is the place a keep left: asked for on the join,
//                     the file removed once the entry is the head.
//   keep --id N --file F  the entry's kept place (RISA-2274; queueing/line-wait.ts keepPlace)
//                         written to F ({ branch, since, until }); prints the refusal's
//                         clause naming it and until when; gone or not live: nothing
//   hold --id N --pid P [--ships DIR --version V]
//                         renews while P lives (or, with DIR, a hook of V's ship whose runner
//                         died lives on: the ship lock names it), then leaves: exit 0, or 1 when the entry is gone;
//                         SIGTERM ends it between two renewals (never inside one, which may
//                         hold the queue file's lock), leaving the entry: exit 143
//   place --id N          exit 0 head, 1 waiting, 2 gone
//   commit --id N         exit 0, or 1 refused
//   leave --id N          exit 0; once the hub's retries are spent, its line names the entry
//                         and the command that removes it once the hub answers
//
// commit, and an enter given --wait (a landing that goes back to the queue), wait for a hub
// that doesn't answer (landing/land-line.ts waitOut: 20 minutes, RISA_LAND_HUB_WAIT).
// Any other enter, place and leave try a hub call that fails to connect again a few times,
// about two minutes (landing/hub-retry.ts, RISA-3412, RISA-3413): each edit is safe to repeat
// (a join hands the same branch its own entry back, a renew only stamps, a commit keeps its
// stamp). hold rides out a down hub on its own poll; note, keep and list try once.
//   note <text…>          one coordinator note for the project (notes.add)
//   list                  one line an entry: place, branch, kind, machine (session), hot and by
//                         whom, minutes waiting or holding; none:
//                         `the landing queue is empty (this project lands through it)`;
//                         not live: `no queue: this project has no hub`
//
// Any verb takes --project NAME: that project, the queue taken as live and no config read
// (risa ship's merge-back, which has decided both, starts its hold so: release/ship.ts).
//
// The hub can't answer: the fence's line on stderr, exit 75. A usage error or a config that
// doesn't load: exit 2.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { thisMachine, unserved } from "../store/live-backend.ts";
import { storeNameOf } from "../fleet/peers.ts";
import { HOT_BY, LINE_KINDS as KINDS } from "./land-note.ts";
import { type RetryOpts, withRetry } from "./hub-retry.ts";
import {
  QueueDown,
  QueueRefused,
  commit,
  defaultCall,
  downLine,
  enter,
  hold,
  keepPlace,
  leave,
  list,
  place,
  queueLive,
  waitOut,
} from "./land-line.ts";

/** The exit code for a hub that can't answer (EX_TEMPFAIL). */
export const DOWN_EXIT = 75;

const USAGE =
  "usage: land-queue-cli.ts enter --branch B [--kind land|ship] [--hot --by user|coordinator]" +
  " [--keep-file F] [--wait] | keep --id N --file F | hold --id N --pid P [--ships DIR --version V] | place --id N | commit --id N | leave --id N | note <text…> | list" +
  " (any but note: [--project NAME])";

/** One list line for entry E at PLACE, NOW in ms. */
export function entryLine(e: any, place: number, now: number): string {
  const since = Date.parse(place === 0 ? (e.headAt ?? e.enqueuedAt) : e.enqueuedAt);
  const mins = Math.max(0, Math.floor((now - since) / 60_000));
  return [
    String(place),
    e.branch,
    e.kind ?? "land",
    `${e.machine}${e.session ? ` (${e.session})` : ""}`,
    ...(e.hot ? [`hot (${e.hotBy ?? "?"})`] : []),
    `${place === 0 ? "holding" : "waiting"} ${mins} min`,
  ].join("  ");
}

/** The kept place FILE holds for BRANCH, or null (none, another branch's, unreadable). */
function readKeep(file: string, branch: string) {
  if (!file) return null;
  try {
    const k = JSON.parse(readFileSync(file, "utf8"));
    return k?.branch === branch && typeof k.since === "string" && typeof k.until === "string"
      ? { since: k.since, until: k.until }
      : null;
  } catch (e) {
    // No mark kept is the common case.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`land-queue-cli: kept place unread: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The CLI's own path, for the command a stuck leave names. */
const SELF = fileURLToPath(import.meta.url);

/** The line for a leave the hub never answered: the entry, and the command that removes it. */
export const leaveLine = (id: number, project: string) =>
  `land: entry ${id} is still in ${project}'s landing queue (its lease drops it); once the hub answers, ` +
  `\`node ${SELF} leave --id ${id} --project ${project}\` removes it`;

/** The local time of ISO, as HH:MM. */
const clock = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** The command; resolves to the exit code. */
export async function main(
  argv: string[],
  io: {
    env?: NodeJS.ProcessEnv;
    out?: (s: string) => void;
    err?: (s: string) => void;
    call?: Function;
    config?: Record<string, any>;
    store?: any;
    live?: boolean;
    retry?: RetryOpts;
  } = {},
): Promise<number> {
  const { env = process.env } = io;
  const out = io.out ?? ((s: string) => void process.stdout.write(`${s}\n`));
  const err = io.err ?? ((s: string) => void process.stderr.write(`${s}\n`));
  const [verb, ...rest] = argv;
  const opts: Record<string, string | true> = {};
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (verb !== "note" && a.startsWith("--")) {
      const k = a.slice(2);
      if (k === "hot" || k === "wait") opts[k] = true;
      else opts[k] = rest[++i] ?? "";
    } else words.push(a);
  }
  const usage = (why: string = "") => {
    err(why ? `land-queue: ${why}\n${USAGE}` : USAGE);
    return 2;
  };
  if (!["enter", "keep", "hold", "place", "commit", "leave", "note", "list"].includes(verb)) return usage();
  if (verb !== "note" && words.length) return usage(`unexpected ${words.join(" ")}`);
  const num = (k: string) => {
    const n = Number(opts[k]);
    return typeof opts[k] === "string" && Number.isSafeInteger(n) && n > 0 ? n : null;
  };
  const named = typeof opts.project === "string" && opts.project ? opts.project : null;
  if (opts.project !== undefined && !named) return usage("--project needs a name");
  let config = io.config;
  if (!config && !named)
    try {
      config = loadConfig({ env }).config;
    } catch (e) {
      if (e instanceof ConfigError) {
        err(`land-queue: ${e.problems.join("; ")}`);
        return 2;
      }
      throw e;
    }
  const project = named ?? storeNameOf(config!);
  const live = io.live ?? (named ? true : queueLive({ config, store: io.store, env }));
  const call = io.call ?? defaultCall(env);
  const base = { project, env, call, live };
  const ask = call as (op: string, args?: any) => any;
  const retry = { what: "land: the landing queue's hub", log: err, ...io.retry };
  const retried =
    verb === "commit" || opts.wait === true ? waitOut(ask, { ...retry, env }) : withRetry(ask, retry);
  const sure = { ...base, call: retried };

  try {
    if (verb === "enter") {
      const branch = opts.branch;
      if (typeof branch !== "string" || !branch) return usage("enter needs --branch");
      const kind = typeof opts.kind === "string" ? opts.kind : "land";
      if (!KINDS.includes(kind)) return usage(`no kind ${kind} (${KINDS.join(", ")})`);
      const hot = opts.hot === true;
      const by = typeof opts.by === "string" ? opts.by : null;
      if (hot && !HOT_BY.includes(by ?? "")) return usage(`--hot needs --by ${HOT_BY.join("|")}`);
      if (!hot && by) return usage("--by goes with --hot");
      const keepFile = typeof opts["keep-file"] === "string" ? opts["keep-file"] : "";
      const r = await enter({
        ...sure,
        branch,
        kind,
        hot,
        hotBy: by,
        machine: thisMachine(env),
        session: env.RISA_SESSION_NAME || null,
        log: err,
        keep: readKeep(keepFile, branch),
      });
      if (keepFile) rmSync(keepFile, { force: true });
      if (r.id != null) out(String(r.id));
      return 0;
    }
    if (verb === "note") {
      const text = words.join(" ").trim();
      if (!text) return usage("note needs a text");
      if (!live) {
        err("no queue: this project has no hub");
        return 0;
      }
      try {
        await call("notes.add", { project, text });
      } catch (e) {
        if (unserved(e)) throw new QueueDown(downLine(project, e), { cause: e });
        throw e;
      }
      return 0;
    }
    if (verb === "list") {
      if (!live) {
        out("no queue: this project has no hub");
        return 0;
      }
      const entries = await list(base);
      if (!entries.length) out("the landing queue is empty (this project lands through it)");
      const now = Date.now();
      entries.forEach((e, i) => out(entryLine(e, i, now)));
      return 0;
    }
    const id = num("id");
    if (id == null) return usage(`${verb} needs --id N`);
    if (verb === "hold") {
      const pid = num("pid");
      if (pid == null) return usage("hold needs --pid P");
      const { ships, version } = opts;
      if (typeof ships !== "string") return (await hold({ ...base, id, pid })).gone ? 1 : 0;
      const { shipHeld } = await import("./tag-proposal.ts");
      const { pidAlive } = await import("./line-hold.ts");
      const held = () => pidAlive(pid) || shipHeld(ships)?.version === version;
      return (await hold({ ...base, id, pid, held })).gone ? 1 : 0;
    }
    if (verb === "keep") {
      const file = typeof opts.file === "string" ? opts.file : "";
      if (!file) return usage("keep needs --file F");
      const k = await keepPlace({ ...base, id });
      if (!k) return 0;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(k)}\n`);
      out(
        `it keeps its place in the landing queue until ${clock(k.until)}: land again by then to join ahead of the landings that queued after it`,
      );
      return 0;
    }
    if (verb === "place") return { head: 0, waiting: 1, gone: 2 }[await place({ ...sure, id })];
    if (verb === "commit") {
      const r = await commit({ ...sure, id });
      if (!r.ok) err(`land: ${r.refused}`);
      return r.ok ? 0 : 1;
    }
    try {
      await leave({ ...sure, id });
    } catch (e) {
      if (!(e instanceof QueueDown)) throw e;
      err(`${e.message}\n${leaveLine(id, project)}`);
      return DOWN_EXIT;
    }
    return 0;
  } catch (e) {
    if (e instanceof QueueDown) {
      err(e.message);
      return DOWN_EXIT;
    }
    if (e instanceof QueueRefused) {
      err(e.message);
      return 1;
    }
    throw e;
  }
}

if (isMain(import.meta.url)) {
  // A renewal is synchronous: the handler runs between two, so a stopped hold never leaves a
  // call half made (the file seam's lock, a hub call's child).
  if (process.argv[2] === "hold") process.once("SIGTERM", () => process.exit(143));
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (e) => {
      process.stderr.write(`land-queue: ${e instanceof Error ? e.message : e}\n`);
      process.exitCode = 1;
    },
  );
}
