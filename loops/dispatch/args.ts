// The dispatcher's command line (cut from main.ts, RISA-5075): what its flags ask for, and the pairs refused.
import type { backlogIds } from "../config/config.ts";
import { GO_BY, MAX_WAVE_MIN, allowableTopic, untilId } from "../scheduling/door.ts";
import { isLedgerId } from "../shared/ledger-id.ts";
import { MAX_CAP } from "./state.ts";

const NOTHING_ASKED = {
  every: 60,
  once: false,
  dryRun: false,
  json: false,
  pause: null as string | null,
  until: null as string | null,
  resume: false,
  project: null as string | null,
  /** The user's standing order a pause is given on. */
  order: null as string | null,
  stop: false,
  restart: false,
  everySet: false,
  /** Internal: the stopped one's pid, passed by --restart: its keep-alive stops are kept. */
  restarted: null as string | null,
  cap: null as string | null,
  allow: null as string | null,
  waveMin: null as string | null,
  waveGo: null as string | null,
  by: null as string | null,
  why: null as string | null,
  /** Internal: the old code's hash, passed by the re-exec. */
  reexec: null as string | null,
  /** Internal: a start by the dispatcher service's unit, dispatcher-service.ts. */
  service: false,
  help: undefined as boolean | undefined,
};

/** What one run of the command was asked for. */
export type Asked = typeof NOTHING_ASKED;

/** The words after a flag. */
type Words = {
  /** The next, whatever it is, taken. */
  next(): string | undefined;
  /** The next when it is no flag, taken; else "", nothing taken. */
  word(): string;
  /** Whether the next is WORD; not taken. */
  isNext(word: string): boolean;
};

const within = (v: string, shape: RegExp, max: number) => shape.test(v) && Number(v) >= 1 && Number(v) <= max;

/** What each flag does to what is asked; its own value refused here, a pair of flags after all are read. */
const FLAGS = new Map<string, (o: Asked, w: Words) => void>([
  [
    "--every",
    (o, w) => {
      o.every = Number(w.next());
      if (!(o.every > 0)) throw new Error("--every takes a number of seconds");
      o.everySet = true;
    },
  ],
  ["--once", (o) => void (o.once = true)],
  ["--dry-run", (o) => void (o.dryRun = true)],
  ["--json", (o) => void (o.json = true)],
  ["--pause", (o, w) => void (o.pause = w.word())],
  [
    "--until",
    (o, w) => {
      // Its shape is checked once all is read: a --project may follow it.
      o.until = w.word();
      // `--pause --until RISA-n <why>`: the why may follow the id.
      if (o.pause === "") o.pause = w.word();
    },
  ],
  ["--resume", (o) => void (o.resume = true)],
  [
    "--project",
    (o, w) => {
      o.project = w.word();
      if (!o.project) throw new Error("--project takes a project's name");
    },
  ],
  [
    "--order",
    (o, w) => {
      o.order = w.word();
      if (!isLedgerId(o.order)) throw new Error("--order takes an entry of the ledger (p<n>)");
    },
  ],
  ["--stop", (o) => void (o.stop = true)],
  ["--restart", (o) => void (o.restart = true)],
  ["--restarted", (o, w) => void (o.restarted = w.next() ?? "")],
  [
    "--cap",
    (o, w) => {
      o.cap = w.next() ?? "";
      if (o.cap !== "default" && !within(o.cap, /^[0-9]+$/, MAX_CAP))
        throw new Error(`--cap takes a number from 1 to ${MAX_CAP}, or default`);
    },
  ],
  [
    "--allow",
    (o, w) => {
      o.allow = w.next() ?? "";
      if (o.allow !== "none" && !allowableTopic(o.allow)) throw new Error("--allow takes a topic, or none");
    },
  ],
  [
    "--wave-min",
    (o, w) => {
      o.waveMin = w.next() ?? "";
      if (o.waveMin !== "default" && !within(o.waveMin, /^[1-9][0-9]?$/, MAX_WAVE_MIN))
        throw new Error(`--wave-min takes a number from 1 to ${MAX_WAVE_MIN}, or default`);
    },
  ],
  [
    "--wave-go",
    (o, w) => {
      o.waveGo = w.next() ?? "";
      if (!allowableTopic(o.waveGo)) throw new Error("--wave-go takes a topic");
      if (w.isNext("none")) o.why = w.next() as string;
    },
  ],
  [
    "--by",
    (o, w) => {
      o.by = w.next() ?? "";
      if (!GO_BY.includes(o.by)) throw new Error(`--by takes ${GO_BY.join(" or ")}`);
    },
  ],
  [
    "--why",
    (o, w) => {
      o.why = (w.next() ?? "").trim();
      if (!o.why) throw new Error("--why takes a reason");
    },
  ],
  ["--reexec", (o, w) => void (o.reexec = w.next() ?? "")],
  ["--service", (o) => void (o.service = true)],
  ["-h", (o) => void (o.help = true)],
  ["--help", (o) => void (o.help = true)],
]);

/** Refuses the flags of O that don't go together, or lack the one they need. */
function refusePairs(o: Asked) {
  if (o.project !== null && o.pause === null && !o.resume)
    throw new Error("--project goes with --pause or --resume");
  if (o.until !== null && o.pause === null) throw new Error("--until goes with --pause");
  if (o.order !== null && (o.pause === null || o.resume)) throw new Error("--order goes with --pause");
  if (o.json && !o.once && !o.dryRun) throw new Error("--json goes with --once or --dry-run");
  if ((o.by !== null || o.why !== null) && o.waveGo === null)
    throw new Error("--by and --why go with --wave-go");
  if (o.waveGo !== null && o.why !== "none" && (o.by === null || o.why === null))
    throw new Error("--wave-go takes --by user|coordinator and --why <text> (or none, to take it back)");
}

/** What ARGV asks for; throws what it refuses. IDS: the project's, for the shape of --until's. */
export function parse(argv: string[], ids: ReturnType<typeof backlogIds> | null = null): Asked {
  const o: Asked = { ...NOTHING_ASKED };
  let i = 0;
  const words: Words = {
    next: () => argv[i++],
    word: () => (argv[i] && !argv[i].startsWith("--") ? argv[i++] : ""),
    isNext: (word) => argv[i] === word,
  };
  while (i < argv.length) {
    const a = argv[i++];
    const take = FLAGS.get(a);
    if (!take)
      throw new Error(
        `dispatch: unknown argument ${a} (--every <s>, --once, --dry-run, --json, --pause [<why>] [--until <id>] [--order <p-id>] [--project <name>], --resume [--project <name>], --stop, --restart, --cap <n>|default, --allow <topic>|none, --wave-min <n>|default, --wave-go <topic> --by user|coordinator --why <text>)`,
      );
    take(o, words);
  }
  // Another project's ids are pauseCommand's to check: left as typed.
  if (o.until !== null && (o.project === null || !o.until)) {
    const id = untilId(o.until, ids ?? undefined);
    if (!id) throw new Error("--until takes an item id (RISA-n)");
    o.until = id;
  }
  refusePairs(o);
  return o;
}
