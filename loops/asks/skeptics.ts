// The skeptic's records (the briefs' builders: skeptic-briefs.ts). A skeptic is a fresh subagent a session
// spawns before it asks the user or takes a risky landing; nothing here calls a
// model. The session records what it answered, and the commands that act on it
// (`ask`, `land`) check that record with checkRecord. `asks/skeptic.ts` is the
// command line.
//
// A record: { id, kind: "ask" | "land" | "plan" | "stall" | "hard" | "code", verdict, why, option,
// session, topic, tip, action, questionHash, askerClass, slice, trigger, at } (a plan one adds its
// pass, a code one its round), one JSON file per verdict
// (`.loops/.skeptic/<id>.json` in the main checkout; machine local, untracked).
// Ids are s1, s2, …, taken exclusively by link(2) of a fully written temp file.
// A record never changes: single use is a marker beside it (`<id>.used`, created
// exclusively, so two commands can't both spend one record).
//
// A verdict is bound to what it approved: a land record to its action and tip,
// an ask record to the hash of its question and options and to the asker's class
// (`defaults` or `waits`). A `decide` on a `waits` question is refused when it
// is recorded and again when it is used: the never list is the user's. A stall
// record (the watch's `skeptic` on a slice agent) is bound to its slice and
// class: `waits` is a step on the never list, which only `ask` answers; its
// `ask` lets `ask` file a question naming that slice. A hard record is Fable's
// answer on a HARD fleet call: an ask record (`user` in place of `ask`) plus the
// trigger that sent it there; a filed `decide` lets a fleet write say
// `--source fable` (checkFable). A plan record is the plan's one review pass
// (skeptic-placement): `go`, `findings` (applied, then the plan lands) or `redesign` (the
// approach is wrong), on pass 1, or pass 2 only after a pass-1 redesign since the draft's
// start; `send-back` stays valid (records written before). The design kind is retired
// (DESIGN_RETIRED): old design records stay, unread, and a new one is refused.
// A plan finish (landing/plan-finish.ts) reads planVerdict: the topic's newest plan record
// since its draft's start stamp (markPlanStart), used or not, of any age.
// A code record is a fresh reviewer's verdict on a topic wave's merged tip (skeptic-placement):
// `go`, `blockers` or the coordinator's `override`, bound to its 40-hex tip and its round
// (codeRound: 2 for a tip descending from blockers recorded since the topic's last landing,
// else 1: a tip past a go is a new wave's round 1, or 2 for a fix past it, RISA-3145). It is never spent and has no age limit.
// A go or blockers code record keeps every finding the answer listed (parseFindings: level,
// place, what, and the slice a finding names: `slice <n>:`, required on a blocker when the brief
// listed slices), so each follow-up is countable, never just the first (RISA-2748, RISA-2117).
//
// The store (fleet-state-4, RISA-1528): the records, their use marks and the plan-start stamps live
// in one of two places, chosen inside this module (storeOf) behind recordVerdict, getRecord,
// listRecords, useRecord, markPlanStart, planStartOf, markLanded and lastLanded: today's folder, or the hub (the skeptic.*
// operations, store/hub-skeptics.ts: ids from s100000, one row each, use one conditional update two
// machines race on). Each export's DIR is the folder, or a SkepticPlace. A hub-backed project
// (landing/land-queue-wait.ts servedFromHub) keeps them on the hub, any other in its folder. The
// config is the one given, or else skepticConfig's: the one in the checkout holding the folder
// (`<main>` of `<main>/.loops/.skeptic`), else the loaded one when RISA_SKEPTIC_DIR names the
// folder; on the hub, the project is its store name and the machine thisMachine. A hub that can't
// serve (down, or below the migration) throws a SkepticError "hub-down": never a fall back to the
// folder. Nor is a store or marker that can't be read: a SkepticError "store". Writes (record, use,
// plan start) ride out a brief outage first (withRetry); reads try once.
// A hub-backed project's folder is the machine's old records until `risa skeptic move`
// (skeptic-move.ts) brings them over and renames it: a read while it still holds any throws a
// SkepticError "unmoved", as an answer without them could be wrong.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  ConfigError,
  configIn,
  inboxStore,
  loadConfig,
  planningStore,
  storeNameOf,
  toolCmd,
} from "../config/config.ts";
import { DocError, roleDoc } from "../prompts/doc.ts";
import { type RetryOpts, withRetry } from "../store/hub-db.ts";
import { defaultHub, thisMachine, unserved } from "../store/live-backend.ts";
import type { Goal } from "./card-goals.ts";
import { SKEPTIC_DIR_VAR, SKEPTIC_FOLDER } from "./card-section.ts";

/** The hash a design go is bound to (registry.ts's planHash, without loading the config it reads). */
export const planHash = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

const ID = /^s(\d+)$/;
const ID_FILE = /^s(\d+)\.json$/;
export const FULL_SHA = /^[0-9a-f]{40}$/;

/** The skeptic records' folder (card-section.ts holds the one rule, RISA-3128). */
export { skepticDir } from "./card-section.ts";

/** How long a verdict counts, in minutes (RISA_SKEPTIC_MAX_MIN). */
export const DEFAULT_MAX_MIN = 60;
/** The verdicts each kind of skeptic can give. */
export const VERDICTS: Record<string, string[]> = {
  ask: ["decide", "ask"],
  land: ["go", "no"],
  plan: ["go", "findings", "redesign", "send-back"],
  stall: ["restart", "leave", "ask"],
  hard: ["decide", "user"],
  code: ["go", "blockers", "override"],
};
/** A backlog id, as an override's why must hold one (the urgent item it filed). */
export const BACKLOG_ID = /\b[A-Z][A-Z0-9]*-\d+\b/;
/** What sends a fleet call to Fable (the session's judgment, named on its hard record). */
export const TRIGGERS = ["charters", "running", "sent-back"];
/** The line a design record or brief is refused with: the plan pass replaced the design review. */
export const DESIGN_RETIRED = `the design review is retired: a design topic's plan gets the plan pass (${toolCmd.prd} prompt skeptic plan --topic <t>, recorded with --kind plan)`;

/**
 * A refusal: its message for the user, and its code for a caller or a test (a short slug naming
 * what was wrong: "topic", "stale", "never-list", …), so neither reads the wording.
 */
export class SkepticError extends Error {
  code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.code = code;
  }
}

/** VALUE: RISA_SKEPTIC_MAX_MIN; returns minutes. */
export function maxAgeMin(value: string | undefined): number {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_MIN;
}

/** The hash an ask record is bound to. */
export const questionHash = (text: string, options: string[] = []): string =>
  createHash("sha256")
    .update(JSON.stringify([text.trim(), options]))
    .digest("hex");

const isAction = (a: string | null | undefined): boolean =>
  a === "force" || a === "no-review" || /^decline \S+$/.test(a ?? "");

/** Throws a SkepticError unless the verdict is well formed for its kind. */
function validate({
  kind,
  verdict,
  why,
  option,
  tip,
  action,
  question,
  offers,
  askerClass,
  topic,
  slice,
  trigger,
  round,
  pass,
}: {
  kind: string;
  verdict: string;
  why: string;
  option: string | null;
  tip: string | null;
  action: string | null;
  question: string | null;
  offers: string[];
  askerClass: "defaults" | "waits" | null;
  topic: string;
  slice: string | null;
  trigger: string | null;
  round: number | null;
  pass: number | null;
}): void {
  if (kind === "design") throw new SkepticError(DESIGN_RETIRED, "retired");
  if (!VERDICTS[kind])
    throw new SkepticError(`unknown kind ${kind} (ask, land, plan, stall, hard or code)`, "kind");
  if (!VERDICTS[kind].includes(verdict))
    throw new SkepticError(
      `a ${kind} skeptic answers ${VERDICTS[kind].join(", ").replace(/, (?=[^,]*$)/, " or ")}, not ${verdict}`,
      "verdict",
    );
  if (!topic) throw new SkepticError("a verdict needs a topic", "topic");
  if (!why?.trim()) throw new SkepticError("a verdict needs one line of why", "why");
  if (/[\r\n]/.test(why)) throw new SkepticError("the why is one line", "why-lines");
  if (kind === "land") {
    if (!isAction(action))
      throw new SkepticError(
        'a land verdict names its action: force, no-review or "decline <thread>"',
        "action",
      );
    if (!FULL_SHA.test(tip ?? ""))
      throw new SkepticError(
        "a land verdict needs the full tip it judged (--tip $(git rev-parse HEAD))",
        "tip",
      );
  } else if (kind === "code") {
    if (!FULL_SHA.test(tip ?? ""))
      throw new SkepticError("a code verdict needs the full tip it reviewed (--tip <40-hex sha>)", "tip");
    if (action != null) throw new SkepticError("only a land verdict has an action", "stray-action");
    if (round == null ? verdict !== "override" : !CODE_ROUNDS.includes(round)) throw roundError(round);
    if (verdict === "override" && !BACKLOG_ID.test(why))
      throw new SkepticError(
        "an override's why names the urgent item it filed (its backlog id, RISA-<n>)",
        "override-why",
      );
  } else if (tip != null || action != null)
    throw new SkepticError(
      "only a land verdict has a tip and an action (a code verdict, a tip)",
      "stray-tip",
    );
  if (kind === "plan") {
    if (pass !== 1 && pass !== 2)
      throw new SkepticError("a plan verdict's pass is 1 or 2: there is no third pass", "pass");
  } else if (pass != null) throw new SkepticError("only a plan verdict has a pass", "stray-pass");
  if (kind === "hard") {
    if (!TRIGGERS.includes(trigger as string))
      throw new SkepticError(`a hard verdict names its trigger: --trigger ${TRIGGERS.join("|")}`, "trigger");
  } else if (trigger != null) throw new SkepticError("only a hard verdict has a trigger", "stray-trigger");
  if (kind === "ask" || kind === "hard") {
    const a = `a${kind === "ask" ? "n" : ""} ${kind} verdict`;
    if (!question?.trim()) throw new SkepticError(`${a} needs the question it judged`, "question");
    if (askerClass !== "defaults" && askerClass !== "waits")
      throw new SkepticError(`${a} needs the asker's class: --defaults or --waits`, "class");
    if (new Set(offers).size !== offers.length) throw new SkepticError("options must differ", "offers");
  } else if (kind === "stall") {
    if (!/^\d+$/.test(slice ?? ""))
      throw new SkepticError("a stall verdict names its slice: --slice <n>", "slice");
    if (askerClass !== "defaults" && askerClass !== "waits")
      throw new SkepticError(
        "a stall verdict needs the step's class: --defaults, or --waits for the never list",
        "class",
      );
    if (askerClass === "waits" && verdict !== "ask")
      throw new SkepticError(
        "a step on the never list is the user's: a stall skeptic can only ask",
        "never-list",
      );
    if (question != null || offers.length)
      throw new SkepticError("a stall verdict has no question", "stray-question");
  } else if (question != null || askerClass != null || offers.length)
    throw new SkepticError(
      "only an ask or a hard verdict has a question, its options and a class",
      "stray-question",
    );
  if (kind !== "stall" && slice != null)
    throw new SkepticError("only a stall verdict names a slice", "stray-slice");
  if (verdict === "decide") {
    if (askerClass === "waits")
      throw new SkepticError(
        `a --waits question is the user's: a skeptic can't decide it (answer ${kind === "hard" ? "user" : "ask"})`,
        "never-list",
      );
    if (!offers.includes(option as string))
      throw new SkepticError("decide names one of the question's options", "option");
  } else if (option != null)
    throw new SkepticError("only a decide verdict chooses an option", "stray-option");
}

const idNumbers = (dir: string): number[] =>
  namesIn(dir).flatMap((n) => {
    const m = ID_FILE.exec(n);
    return m ? [Number(m[1])] : [];
  });

export type HubCall = (op: string, args?: any) => any;

/**
 * Where the records are: the project's folder (its hub instead when the project is hub-backed, see
 * the header). CONFIG: the project's (default skepticConfig's); CALL: the hub call (default the
 * machine's hub); RETRY: the writes' retry options.
 */
export type SkepticPlace = {
  dir: string;
  config?: Record<string, any>;
  /** the store the marker is read from (the tests'); default the config's inbox store */
  store?: any;
  env?: NodeJS.ProcessEnv;
  call?: HubCall;
  retry?: RetryOpts;
};
/** A records folder, or a SkepticPlace. */
export type SkepticDir = string | SkepticPlace;

/** The folder of D. */
export const folderOf = (d: SkepticDir): string => (typeof d === "string" ? d : d.dir);

/** A record as the store keeps it: every field but its id and use mark. */
type Document = Omit<SkepticRecord, "id" | "usedAt">;

type Store = {
  hub: boolean;
  record(doc: Document): SkepticRecord;
  get(id: string): SkepticRecord | null;
  list(opts: { topic?: string }): SkepticRecord[];
  /** Spends ID, only if unspent: whether this call spent it, and when it was. */
  use(id: string): { used: boolean; usedAt: string | null };
  planStart(topic: string, at: string): void;
  planStartOf(topic: string): string | null;
  landed(topic: string, at: string): void;
  landedAt(topic: string): string | null;
};

/** The store D names: its project's hub when it is hub-backed, else its folder. */
function storeOf(d: SkepticDir): Store {
  const place = typeof d === "string" ? { dir: d } : d;
  const project = hubProject(place);
  return project ? hubStore(project, place) : folderStore(place.dir);
}

/** The store name of the hub-backed project whose records PLACE holds, or null: they are its folder's. */
export function hubProject({ dir, config, store, env = process.env }: SkepticPlace): string | null {
  const cfg = config ?? skepticConfig(dir, env);
  // No inbox store is no hub; with one, never a guess at the folder.
  const inbox = cfg && inboxStore(cfg);
  if (!inbox) return null;
  if (!queueModule)
    throw new SkepticError(
      `can't tell whether ${storeNameOf(cfg)}'s skeptic records are on the hub: loops/landing/land-queue-wait.ts or backlog/ is missing`,
      "config",
    );
  try {
    return queueModule.servedFromHub({ config: cfg, store, env, strict: true }) ? storeNameOf(cfg) : null;
  } catch (e) {
    throw new SkepticError(
      `can't tell whether ${storeNameOf(cfg)}'s skeptic records are on the hub: its store ${inbox.repo} or the marker there can't be read (${
        e instanceof Error ? e.message : String(e)
      })`,
      "store",
    );
  }
}

/**
 * The config of the project whose records DIR holds: the one in the checkout holding it
 * (`<main>/.loops/.skeptic`), else the loaded one when DIR is that or RISA_SKEPTIC_DIR names it;
 * null when there is none. A config there that can't be read throws: which store is the
 * project's can't be told, and the folder would be a guess.
 */
export function skepticConfig(dir: string, env: NodeJS.ProcessEnv = process.env): Record<string, any> | null {
  const at = resolve(dir);
  const loops = dirname(at);
  const shaped = basename(at) === SKEPTIC_FOLDER && basename(loops) === ".loops";
  const override = env[SKEPTIC_DIR_VAR];
  try {
    const own = shaped ? configIn(dirname(loops)) : null;
    if (own) return loadConfig({ path: own, env }).config;
    if (!shaped && !(override && resolve(override) === at)) return null;
    return loadConfig({ env }).config;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    // fallback: no project config there is no project, so its records are the folder's
    if (e.code === "ENOENT") return null;
    throw new SkepticError(`can't tell where ${dir}'s skeptic records are: ${e.message}`, "config");
  }
}

function hubStore(project: string, { dir, env = process.env, call, retry }: SkepticPlace): Store {
  const machine = thisMachine(env);
  const hub = call ?? defaultHub(env);
  const guard =
    (c: HubCall): HubCall =>
    (op, args) => {
      try {
        return c(op, { project, ...args });
      } catch (e) {
        if (!unserved(e)) throw e;
        throw new SkepticError(
          `${project}'s skeptic records are on the hub, and the hub can't be asked (${
            e instanceof Error ? e.message : String(e)
          })`,
          "hub-down",
        );
      }
    };
  const read = guard(hub);
  // This machine's old records, not on the hub yet: an answer without them could be wrong.
  const once: HubCall = (op, args) => {
    if (holdsRecords(dir))
      throw new SkepticError(
        `${project}'s skeptic records are on the hub, and ${dir} still holds this machine's old ones: run \`${toolCmd.prd} skeptic move\` once on this machine`,
        "unmoved",
      );
    return read(op, args);
  };
  const sure = guard(withRetry(hub, { what: `skeptic: ${project}'s records on the hub`, ...retry }));
  return {
    hub: true,
    record: (doc) => sure("skeptic.record", { machine, record: doc }),
    get: (id) => once("skeptic.get", { id }),
    list: ({ topic }) => once("skeptic.list", topic ? { topic } : {}),
    // One token a use, the same on each retry: a first try whose answer was lost is still this use.
    use: (id) => sure("skeptic.use", { id, token: randomUUID() }),
    planStart: (topic, at) => void sure("skeptic.planStart", { topic, at }),
    planStartOf: (topic) => once("skeptic.planStartOf", { topic }),
    landed: (topic, at) => void sure("skeptic.landed", { topic, at }),
    landedAt: (topic) => once("skeptic.landedAt", { topic }),
  };
}

const usedAt = (dir: string, id: string): string | null => {
  try {
    return statSync(join(dir, `${id}.used`)).mtime.toISOString();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

// A plan's draft begins at its start stamp (`plan-start-<topic>` beside the records,
// machine local as they are): markPlanStart writes it when a planner's start newly sets
// the row's `draft`, so a replan's draft never counts the first plan's verdicts.
const planStartFile = (dir: string, topic: string): string => join(dir, `plan-start-${topic}`);
// A topic's landing mark (`.landed-<topic>` beside the records; the listing ignores it).
const landedFile = (dir: string, topic: string): string => join(dir, `.landed-${encodeURIComponent(topic)}`);
const PLAN_START_FILE = /^plan-start-(.+)$/;
const LANDED_FILE = /^\.landed-(.+)$/;

/** DIR's file names; none when it's missing. */
const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};

/** Whether folder DIR holds a record, a plan-start stamp or a landing mark: what a move brings over. */
export const holdsRecords = (dir: string): boolean =>
  namesIn(dir).some((n) => ID_FILE.test(n) || PLAN_START_FILE.test(n) || LANDED_FILE.test(n));

/** A topic's stamp or mark: when (ISO). */
export type TopicMark = { topic: string; at: string };

/**
 * Everything folder DIR holds, for the move (skeptic-move.ts): its records (use marks read) by
 * number, plan-start stamps and landing marks, and UNREADABLE, the names of the files that don't read as one.
 */
export function folderContents(dir: string): {
  records: SkepticRecord[];
  planStarts: TopicMark[];
  landed: TopicMark[];
  unreadable: string[];
} {
  const store = folderStore(dir);
  const unreadable: string[] = [];
  const names = namesIn(dir).sort();
  const records = idNumbers(dir)
    .sort((a, b) => a - b)
    .flatMap((n) => {
      const r = store.get(`s${n}`);
      if (r && Number.isFinite(Date.parse(r.at))) return [{ ...r, id: `s${n}` }];
      unreadable.push(`s${n}.json`);
      return [];
    });
  const marks = (file: RegExp, topicOf: (name: string) => string): TopicMark[] =>
    names.flatMap((name) => {
      const m = file.exec(name);
      if (!m) return [];
      const at = Date.parse(textOrNull(join(dir, name)) ?? "");
      if (Number.isFinite(at)) return [{ topic: topicOf(m[1]), at: new Date(at).toISOString() }];
      unreadable.push(name);
      return [];
    });
  return {
    records,
    planStarts: marks(PLAN_START_FILE, (t) => t),
    landed: marks(LANDED_FILE, decodeURIComponent),
    unreadable,
  };
}

/** FILE's trimmed text, or null when it's missing. */
const textOrNull = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

function folderStore(dir: string): Store {
  const get = (id: string): SkepticRecord | null => {
    let text: string;
    try {
      text = readFileSync(join(dir, `${id}.json`), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    try {
      return { ...JSON.parse(text), usedAt: usedAt(dir, id) };
    } catch {
      return null;
    }
  };
  return {
    hub: false,
    record(doc) {
      mkdirSync(dir, { recursive: true });
      let n = Math.max(0, ...idNumbers(dir)) + 1;
      for (;;) {
        const id = `s${n}`;
        const record = { id, ...doc };
        const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
        writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
        try {
          linkSync(tmp, join(dir, `${id}.json`));
          return { ...record, usedAt: null };
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
          n++;
        } finally {
          unlinkSync(tmp);
        }
      }
    },
    get,
    list: ({ topic }) =>
      idNumbers(dir)
        .sort((a, b) => a - b)
        .flatMap((n) => get(`s${n}`) ?? [])
        .filter((r) => !topic || r.topic === topic),
    use(id) {
      try {
        closeSync(openSync(join(dir, `${id}.used`), "wx"));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        return { used: false, usedAt: usedAt(dir, id) };
      }
      return { used: true, usedAt: usedAt(dir, id) };
    },
    planStart(topic, at) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(planStartFile(dir, topic), at + "\n");
    },
    planStartOf: (topic) => textOrNull(planStartFile(dir, topic)),
    landed(topic, at) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(landedFile(dir, topic), at + "\n");
    },
    landedAt: (topic) => textOrNull(landedFile(dir, topic)),
  };
}

/** A code finding's levels, as the brief names them. */
export const FINDING_LEVELS = ["blocker", "follow-up", "test-pruning"];

export type Finding = { level: string; where: string; what: string; slice?: number };

/**
 * A stored record, as getRecord reads it back: its fields (a plan one adds its pass, a code one
 * its round and findings), then when it was spent, or null.
 */
export type SkepticRecord = {
  id: string;
  kind: string;
  verdict: string;
  why: string;
  option: string | null;
  session: string | null;
  topic: string;
  tip: string | null;
  action: string | null;
  questionHash: string | null;
  askerClass: "defaults" | "waits" | null;
  slice: string | null;
  trigger: string | null;
  pass?: number | null;
  round?: number | null;
  findings?: Finding[];
  /** A builder topic's review: the answer to each goal of its card; an older record has none. */
  goals?: Goal[];
  /** An ask verdict whose answer wants the question reworded: the change, as the skeptic wrote it. */
  wording?: string;
  at: string;
  usedAt: string | null;
};

/** A finding line's shape, as the brief asks for it. */
export const FINDING_LINE = `${FINDING_LEVELS.join("|")} <file:line> [slice <n>:] <what>`;

/**
 * A finding's place, a regex source: a path, so it holds a `/` or a file extension, with an
 * optional `:line` or range and optional backticks (`only:` is no place).
 */
const PLACE = "`?(?:[^\\s`:]*/[^\\s`:]*|[^\\s`:/]*\\.[a-z]\\w*)`?(?::\\d+(?:-\\d+)?)?`?:?";

/**
 * Every finding line of a code skeptic's answer (FINDING_LINE, its place a path, PLACE; a list
 * marker, a number or bold allowed), in order, after its verdict line. Every later line opening
 * with a level word (FINDING_LEVELS by stem, any ending allowed, a hyphen read as a space or hyphen) is a
 * finding line and reads whole or stops, the second non-blank one too: it is the why only when
 * it doesn't open with one, so an answer with no why loses none (RISA-2755). An optional
 * `slice <n>:` after the place is the finding's slice; an old answer with none still parses
 * (RISA-2117). Pure.
 */
export function parseFindings(answer: string): Finding[] {
  const line = new RegExp(
    `^\\s*(?:(?:[-*]|\\d+[.)])\\s+)?\\**(${FINDING_LEVELS.join("|")})[*:]*\\s+(${PLACE})\\s+(?:slice\\s+(\\d+):\\s*)?(.*\\S)\\s*$`,
    "i",
  );
  // A level word spelled near enough (blockers, follow up, test-prune, test pruned: its stem, the
  // word less an -ing, -er or -e, then any ending) is a finding line too,
  // so a misspelt one fails below instead of dropping out.
  const words = FINDING_LEVELS.map(
    (level) => `${level.replace(/(?:ing|er|e)$/, "").replaceAll("-", "[- ]?")}\\w*`,
  ).join("|");
  const named = new RegExp(`^\\W*(?:\\d+[.)])?\\W*(?:${words})\\b`, "i");
  const rest = answer
    .split("\n")
    .filter((l: string) => l.trim())
    .slice(1);
  const lines = rest.filter((l) => named.test(l));
  const findings: Finding[] = lines.flatMap((l: string): Finding[] => {
    const m = line.exec(l);
    if (!m) return [];
    const where = m[2].replaceAll("`", "").replace(/:$/, "");
    const level = m[1].toLowerCase();
    return [m[3] ? { level, where, slice: Number(m[3]), what: m[4] } : { level, where, what: m[4] }];
  });
  if (findings.length < lines.length) {
    const bad = lines.find((l) => !line.test(l));
    const asWhy = bad === rest[0] ? " (a why line never opens with a level word)" : "";
    throw new SkepticError(
      `${lines.length - findings.length} finding line(s) don't read as \`${FINDING_LINE}\`${asWhy}: ${bad?.trim()}`,
      "finding-line",
    );
  }
  return findings;
}

/**
 * Findings ride only on a code go or blockers, and agree with it: blockers lists one, a go none.
 * When the brief listed slices (SLICES, their numbers), each blocker names one of them
 * (RISA-2117); any other finding keeps whatever slice it names (RISA-2878).
 */
function checkFindings(kind: string, verdict: string, findings: Finding[], slices: number[] | null): void {
  if (kind !== "code" || verdict === "override")
    throw new SkepticError("only a code go or blockers records its findings", "stray-findings");
  if (!Array.isArray(findings) || findings.some((f) => !FINDING_LEVELS.includes(f?.level)))
    throw new SkepticError(`each finding is ${FINDING_LEVELS.join(", ")}`, "finding-level");
  const blockers = findings.filter((f) => f.level === "blocker").length;
  if (verdict === "blockers" && !blockers)
    throw new SkepticError(
      "a blockers verdict lists at least one blocker line in its findings",
      "no-blocker",
    );
  if (verdict === "go" && blockers)
    throw new SkepticError(
      `a go lists no blocker, and its findings list ${blockers}: record blockers`,
      "go-blocker",
    );
  if (!slices?.length) return;
  const bare = findings.find((f) => f.level === "blocker" && f.slice == null);
  if (bare)
    throw new SkepticError(
      `the brief listed slices, so each blocker names its slice (\`blocker <file:line> slice <n>: <what>\`), and this one doesn't: ${bare.where} ${bare.what}`,
      "blocker-slice",
    );
  const stray = findings.find((f) => f.level === "blocker" && !slices.includes(f.slice as number));
  if (stray)
    throw new SkepticError(
      `${stray.where} names slice ${stray.slice}, and the brief listed slices ${slices.join(", ")}`,
      "finding-slice",
    );
}

/** A code record's findings counted, e.g. "2 blockers, 1 follow-up", or "" with none recorded. */
export function findingCounts(findings: Finding[] | null | undefined): string {
  if (!findings) return "";
  if (!findings.length) return "no findings";
  return FINDING_LEVELS.flatMap((level) => {
    const n = findings.filter((f) => f.level === level).length;
    return n ? [`${n} ${level}${n === 1 ? "" : "s"}`] : [];
  }).join(", ");
}

/** A code review's rounds: 3 only for a fix past round-2 blockers (codeRoundRefusal). */
export const CODE_ROUNDS = [1, 2, 3];
const ROUND_USAGE = "a code verdict or brief names its round: --round 1, 2 or 3";
/** The refusal for a round outside CODE_ROUNDS: "round-4" past 3, else "round". */
export const roundError = (round: number | null | undefined): SkepticError =>
  round != null && round > 3
    ? new SkepticError(NO_ROUND_4, "round-4")
    : new SkepticError(ROUND_USAGE, "round");
/** A fourth code review round is never run: the user decides (RISA-2916). */
export const NO_ROUND_4 =
  "there is no round 4: a fix past round-3 blockers is the user's call. Ask the user: land it with --no-review on their word, or close the topic for a replan";

/** Round 2 is spent and the tip is its blockers' own: a fix comes before round 3 (RISA-3137). */
export const FIX_FIRST =
  "round 2 is spent and this tip is its blockers' own: fix the blockers first, commit the fix on top, then review that commit with --round 3";

/**
 * Record a verdict; returns the stored record.
 * @param input pass: a plan verdict's, 1 by default; findings: a code go's or blockers' (parseFindings);
 *   goals: that answer's goal lines (parseGoals);
 *   slices: the slice numbers the code brief listed (codeSlices), each blocker naming one;
 *   repo: a checkout holding the tip, letting a code override follow a round-2 blockers tip's fix commits
 */
export function recordVerdict(
  dir: SkepticDir,
  input: {
    kind: string;
    verdict: string;
    why: string;
    topic: string;
    session?: string | null;
    option?: string | null;
    tip?: string | null;
    action?: string | null;
    question?: string | null;
    offers?: string[];
    askerClass?: "defaults" | "waits" | null;
    slice?: string | null;
    trigger?: string | null;
    round?: number | null;
    pass?: number | null;
    findings?: Finding[] | null;
    goals?: Goal[];
    slices?: number[] | null;
    repo?: string | null;
    wording?: string | null;
    now?: number;
  },
): SkepticRecord {
  const {
    kind,
    verdict,
    why,
    topic,
    session = null,
    option = null,
    tip = null,
    action = null,
    question = null,
    offers = [],
    askerClass = null,
    slice = null,
    trigger = null,
    round = null,
    findings = null,
    goals = [],
    slices = null,
    repo = null,
    wording = null,
    now,
  } = input;
  const pass = kind === "plan" ? (input.pass ?? 1) : (input.pass ?? null);
  validate({
    kind,
    verdict,
    why,
    option,
    tip,
    action,
    question,
    offers,
    askerClass,
    topic,
    slice,
    trigger,
    round: kind === "code" ? round : null,
    pass,
  });
  if (kind === "plan" && pass === 2) {
    const start = planStartOf(dir, topic);
    const redesigned = listRecords(dir, { topic }).some(
      (r) =>
        r.kind === "plan" &&
        r.verdict === "redesign" &&
        (r.pass ?? 1) === 1 &&
        (start == null || Date.parse(r.at) > start),
    );
    if (!redesigned)
      throw new SkepticError(
        `a second plan pass follows only a pass-1 redesign, and ${topic} has none since its draft began`,
        "no-redesign",
      );
  }
  if (findings != null) checkFindings(kind, verdict, findings, slices);
  if (kind === "code" && verdict === "override") {
    const atTip = listRecords(dir, { topic }).some(
      (r) => r.kind === "code" && r.verdict === "blockers" && r.round === 2 && r.tip === tip,
    );
    // A fix commit on the blocked tip: a round-2 blockers since the last landing, its tip
    // an ancestor of this one (RISA-2876).
    const below =
      !atTip &&
      repo != null &&
      codeRecordsSince(dir, topic).some(
        (r) => r.verdict === "blockers" && r.round === 2 && isAncestor(repo, r.tip, tip),
      );
    if (!atTip && !below)
      throw new SkepticError(
        `an override needs a round-2 blockers record for ${topic} at ${(tip as string).slice(0, 7)} or one of its ancestors: none is recorded`,
        "no-blockers",
      );
  }
  const base: Document = {
    kind,
    verdict,
    why: why.trim(),
    option,
    session,
    topic,
    tip,
    action,
    questionHash: kind === "ask" || kind === "hard" ? questionHash(question as string, offers) : null,
    askerClass,
    slice,
    trigger,
    ...(kind === "plan" ? { pass } : {}),
    ...(kind === "code" ? { round } : {}),
    ...(findings != null ? { findings } : {}),
    ...(goals.length ? { goals } : {}),
    ...(wording != null ? { wording } : {}),
    at: new Date(now ?? Date.now()).toISOString(),
  };
  return storeOf(dir).record(base);
}

/** The record, or null when there's none. */
export function getRecord(dir: SkepticDir, id: string | null | undefined): SkepticRecord | null {
  if (!ID.test(id ?? "")) return null;
  return storeOf(dir).get(id as string);
}

/** The records, oldest first. */
export function listRecords(dir: SkepticDir, { topic }: { topic?: string } = {}): SkepticRecord[] {
  return storeOf(dir).list({ topic });
}

/**
 * A checker's refusal: its code (what was wrong, for callers and tests) and its reason (the sentence
 * the user reads).
 */
const no = (code: string, reason: string): Refusal => ({ ok: false, code, reason });

/** A checker's answer: allowed, or its refusal. */
type Check = { ok: true } | Refusal;
type Refusal = { ok: false; code: string; reason: string };

/** What an action asks of a record: `ask` files a question, `decided` a settled one, `reword` rewords one. */
export type Wanted =
  | { use: "land"; topic: string; action: string; tip: string }
  | { use: "reword"; topic: string; askerClass: "defaults" | "waits" }
  | { use: "ask"; topic: string; questionHash: string; askerClass: "defaults" | "waits"; question?: string }
  | {
      use: "decided";
      topic: string;
      questionHash: string;
      chose: string | null;
      askerClass?: "defaults" | "waits";
    };

function checkLand(record: SkepticRecord, wanted: Extract<Wanted, { use: "land" }>): Check {
  if (record.kind !== "land") return no("kind", `${record.id} is a ${record.kind} verdict, not a landing's`);
  if (record.action !== wanted.action)
    return no("action", `${record.id} judged "${record.action}", not "${wanted.action}"`);
  if (record.tip !== wanted.tip)
    return no(
      "tip",
      `${record.id} judged ${record.tip?.slice(0, 7)}, and the tip is ${wanted.tip?.slice(0, 7)}`,
    );
  if (record.verdict !== "go") return no("verdict", `the skeptic said ${record.verdict}: ${record.why}`);
  return { ok: true };
}

/** The "question" refusal: the record binds to the exact text and options it was recorded with (RISA-2228). */
const otherQuestion = (record: SkepticRecord): string =>
  `${record.id} judged another question or other options: a record is bound to the exact --question text and --offer options it was recorded with. Record the skeptic again with the very text and options the ask files (${toolCmd.prd} skeptic record --kind ${record.kind} --question "<that text>" --offer <each option>; for a card, the whole card text, not a label), then file with the new id`;

function checkAsk(record: SkepticRecord, wanted: Extract<Wanted, { use: "ask" }>): Check {
  if (record.kind === "land")
    return record.verdict === "no"
      ? { ok: true }
      : no("nothing-to-ask", `${record.id} is a land go: nothing to ask the user`);
  if (record.kind === "design") return no("retired", `${record.id} is a design record: ${DESIGN_RETIRED}`);
  if (record.kind === "plan")
    return record.verdict === "go"
      ? no(
          "nothing-to-ask",
          `${record.id} is a plan go: nothing to ask the user (only a findings' or a redesign's "your call" is theirs)`,
        )
      : { ok: true };
  if (record.kind === "stall") {
    if (record.verdict !== "ask")
      return no(
        "nothing-to-ask",
        `${record.id} is a stall ${record.verdict}: act on it (mark the slice), nothing to ask the user`,
      );
    const names = new RegExp(`\\b(slice ${record.slice}|${wanted.topic}-${record.slice})\\b`, "i");
    if (!names.test(wanted.question ?? ""))
      return no(
        "slice",
        `${record.id} judged slice ${record.slice}: name "slice ${record.slice}" in the question`,
      );
    if (record.askerClass === "waits" && wanted.askerClass !== "waits")
      return no("class", `${record.id} judged a step on the never list: the question takes --waits`);
    return { ok: true };
  }
  if (record.verdict === "decide")
    return no(
      "decided",
      `${record.kind === "hard" ? "Fable" : "the skeptic"} decided this one: file it with ${toolCmd.prd} ask --decided --skeptic ${record.id}`,
    );
  if (record.verdict !== (record.kind === "hard" ? "user" : "ask"))
    return no("verdict", `${record.id} has no ${record.kind === "hard" ? "user" : "ask"} verdict`);
  if (record.questionHash !== wanted.questionHash) return no("question", otherQuestion(record));
  if (record.askerClass !== wanted.askerClass)
    return no("class", `${record.id} judged a --${record.askerClass} question, not --${wanted.askerClass}`);
  return { ok: true };
}

/** A verdict that wanted the question reworded allows the reworded one, in the class it judged. */
function checkReword(record: SkepticRecord, wanted: Extract<Wanted, { use: "reword" }>): Check {
  if (record.kind !== "ask" || record.verdict !== "ask" || !record.wording)
    return no("verdict", `${record.id} asked for no other wording: only an ask verdict that did is reworded`);
  if (record.askerClass !== wanted.askerClass)
    return no("class", `${record.id} judged a --${record.askerClass} question, not --${wanted.askerClass}`);
  return { ok: true };
}

function checkDecided(record: SkepticRecord, wanted: Extract<Wanted, { use: "decided" }>): Check {
  if ((record.kind !== "ask" && record.kind !== "hard") || record.verdict !== "decide")
    return no("verdict", `${record.id} isn't a decide verdict: only a skeptic's decide files a decision`);
  if (record.askerClass !== "defaults" || wanted.askerClass === "waits")
    return no("never-list", "a --waits question is the user's: a skeptic can't decide it");
  if (record.questionHash !== wanted.questionHash) return no("question", otherQuestion(record));
  if (record.option !== wanted.chose)
    return no("option", `${record.id} chose "${record.option}", not "${wanted.chose}"`);
  return { ok: true };
}

/**
 * Does this record allow this action? Pure, given `now` and `maxMin` (their
 * defaults are the clock and RISA_SKEPTIC_MAX_MIN). WANTED: `ask` files a question,
 * `decided` a settled one, `reword` records a question again in the words its skeptic asked for.
 */
export function checkRecord(
  record: SkepticRecord | null,
  wanted: Wanted,
  {
    now = Date.now(),
    maxMin = maxAgeMin(process.env.RISA_SKEPTIC_MAX_MIN),
  }: { now?: number; maxMin?: number } = {},
): Check {
  if (!record) return no("missing", "no such skeptic record");
  if (record.topic !== wanted.topic)
    return no("topic", `${record.id} is for ${record.topic}, not ${wanted.topic}`);
  const at = Date.parse(record.at);
  if (!Number.isFinite(at) || at > now) return no("time", `${record.id} has no usable time`);
  if (now - at > maxMin * 60_000)
    return no("stale", `${record.id} is over ${maxMin} minutes old: run the skeptic again`);
  if (record.usedAt) return no("used", `${record.id} was already used: each question gets its own skeptic`);
  if (wanted.use === "land") return checkLand(record, wanted);
  if (wanted.use === "ask") return checkAsk(record, wanted);
  if (wanted.use === "reword") return checkReword(record, wanted);
  if (wanted.use === "decided") return checkDecided(record, wanted);
  return no("use", `unknown use ${(wanted as { use: string }).use}`);
}

/**
 * May a fleet write say `--source fable` on this record? Pure, given `now` and
 * `maxMin`; spends nothing and checks no topic: one filed decision covers every
 * write it needs within its hour.
 */
export function checkFable(
  record: SkepticRecord | null,
  {
    now = Date.now(),
    maxMin = maxAgeMin(process.env.RISA_SKEPTIC_MAX_MIN),
  }: { now?: number; maxMin?: number } = {},
): Check {
  if (!record) return no("missing", "no such skeptic record");
  if (record.kind !== "hard")
    return no(
      "kind",
      `${record.id} is a${record.kind === "ask" ? "n" : ""} ${record.kind} record, not Fable's`,
    );
  if (record.verdict !== "decide")
    return no("verdict", `${record.id} is Fable's ${record.verdict}: the call is the user's`);
  const at = Date.parse(record.at);
  if (!Number.isFinite(at) || at > now) return no("time", `${record.id} has no usable time`);
  if (now - at > maxMin * 60_000) return no("stale", `${record.id} is over ${maxMin} minutes old`);
  if (!record.usedAt)
    return no("unfiled", `${record.id} isn't filed yet: ask --decided --skeptic ${record.id} first`);
  return { ok: true };
}

/**
 * Check a record and spend it, for the single-use actions (an ask, a decision).
 * Returns the record; throws a SkepticError with the reason otherwise.
 */
export function useRecord(
  dir: SkepticDir,
  id: string,
  wanted: Wanted,
  opts?: { now?: number; maxMin?: number },
): SkepticRecord {
  const store = storeOf(dir);
  const record = ID.test(id ?? "") ? store.get(id) : null;
  const result = checkRecord(record, wanted, opts);
  if (result.ok === false) throw new SkepticError(result.reason, result.code);
  const spent = store.use(id);
  if (!spent.used)
    throw new SkepticError(`${id} was already used: each question gets its own skeptic`, "used");
  return { ...(record as SkepticRecord), usedAt: spent.usedAt };
}

/** Stamp the time TOPIC's draft began. */
export function markPlanStart(dir: SkepticDir, topic: string, now: number = Date.now()): void {
  if (!/^[\w.-]+$/.test(topic ?? "")) throw new SkepticError(`not a topic: ${topic}`, "topic");
  storeOf(dir).planStart(topic, new Date(now).toISOString());
}

/** When TOPIC's draft began (ms), or null with no stamp. */
export function planStartOf(dir: SkepticDir, topic: string): number | null {
  const at = Date.parse(storeOf(dir).planStartOf(topic) ?? "");
  return Number.isFinite(at) ? at : null;
}

/**
 * The topic's newest plan record made after its start stamp (every one with no stamp),
 * used or not and of any age: a plan finish's verdict (landing/plan-finish.ts). Null when none.
 */
export function planVerdict(dir: SkepticDir, topic: string): SkepticRecord | null {
  const start = planStartOf(dir, topic);
  const records = listRecords(dir, { topic }).filter(
    (r) => r.kind === "plan" && (start == null || Date.parse(r.at) > start),
  );
  return records.at(-1) ?? null;
}

/** When the topic last landed (ms), or 0. */
export function lastLanded(dir: SkepticDir, topic: string): number {
  const at = Date.parse(storeOf(dir).landedAt(topic) ?? "");
  return Number.isFinite(at) ? at : 0;
}

/** Mark the topic landed at NOW (land, after the merge); on the hub a later mark already there stays. */
export function markLanded(dir: SkepticDir, topic: string, now: number = Date.now()): void {
  storeOf(dir).landed(topic, new Date(now).toISOString());
}

/** The topic's code records since its last landing, oldest first. */
export function codeRecordsSince(dir: SkepticDir, topic: string): SkepticRecord[] {
  const since = lastLanded(dir, topic);
  return listRecords(dir, { topic }).filter((r) => r.kind === "code" && Date.parse(r.at) > since);
}

/** Does commit A descend into B (A an ancestor of B, or B itself) in REPO? Unknown commits: no. */
export const isAncestor = (repo: string, a: string | null, b: string | null): boolean =>
  spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", a, b], { stdio: "ignore" }).status === 0;

/**
 * The code review round TIP is on: 2 when the newest code record since the topic's last
 * landing on a tip TIP descends from found blockers (a fix past them), else 1: no such
 * record, or the newest was a go or override, so TIP's later code is a new wave's, reviewed
 * whole (RISA-3079). REPO: a checkout holding the tip.
 */
export function codeRound(dir: SkepticDir, topic: string, tip: string, repo: string): 1 | 2 {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "blockers" ? 2 : 1;
}

/** The newest code record since the topic's last landing on TIP or a tip it descends from, or null. */
export const lastCodeReview = (
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
): SkepticRecord | null => codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip)) ?? null;

/**
 * The review TIP's diff starts past, for a plan in parts (landing-call-0): the newest go or
 * blockers since the topic's last landing on another tip it descends from, not yet on the trunk
 * (TRUNK, a ref in REPO), or null: the diff starts at the trunk. codeBriefBase reads a go alone.
 */
export function codeReviewedBelow(
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
  trunk: string | undefined,
): SkepticRecord | null {
  const last = codeRecordsSince(dir, topic).findLast(
    (r) => r.verdict !== "override" && isAncestor(repo, r.tip, tip),
  );
  if (!last || last.tip === tip) return null;
  return trunk != null && isAncestor(repo, last.tip, trunk) ? null : last;
}

/** Is the newest code record since the topic's last landing on an ancestor of TIP a go on another tip? */
const pastGo = (dir: SkepticDir, topic: string, tip: string, repo: string): boolean => {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "go" && last.tip !== tip;
};

/**
 * The round TIP's next code review runs, as land's refusal names it (RISA-2975): 4 (none:
 * NO_ROUND_4, the user's call) at or past round-3 blockers; once round 2 is spent (two
 * round-2 blockers since the topic's last landing, codeBriefRefusal), 0 (none: FIX_FIRST)
 * at the newest round-2 blockers tip itself, where no fix is on top yet, and 3 on a tip
 * past it (RISA-3137); else codeRound.
 */
export function codeNextRound(dir: SkepticDir, topic: string, tip: string, repo: string): 0 | 1 | 2 | 3 | 4 {
  // Read from the refusals themselves, never a copy of their rules: round 4 is what
  // codeRoundRefusal refuses at any --round; round 3 once codeBriefRefusal refuses round 2.
  if (codeRoundRefusal(dir, topic, tip, repo, 1)?.code === "round-4") return 4;
  const records = codeRecordsSince(dir, topic);
  const below2 = records.some(
    (r) => r.verdict === "blockers" && r.round === 2 && isAncestor(repo, r.tip, tip),
  );
  if (!codeBriefRefusal(dir, topic) || !below2) return codeRound(dir, topic, tip, repo);
  // Round 3 reviews a fix: at the blockers tip itself there is none yet (RISA-3137).
  const last = records.findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "blockers" && last.round === 2 && last.tip === tip ? 0 : 3;
}

/**
 * Where TIP's round-1 code brief starts: the tip of the newest code record since the topic's
 * last landing on a tip TIP descends from, when that record was a go on another tip not yet
 * on the trunk (TRUNK, a ref in REPO); else null, and the brief starts from the trunk
 * (RISA-3089). Code past a go already has its go: only the code since is reviewed.
 */
export function codeBriefBase(
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
  trunk: string | undefined,
): string | null {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  if (last?.verdict !== "go" || last.tip === tip) return null;
  return trunk != null && isAncestor(repo, last.tip, trunk) ? null : last.tip;
}

/**
 * The refusal (a SkepticError: "round-mismatch", "round-3-unblocked" or "round-4") for a
 * --round that isn't TIP's round, or null. Round 3 is a fix past round-2
 * blockers: TIP descends from a round-2 blockers tip since the topic's last landing, and
 * from no round-3 blockers tip. A tip at or past round-3 blockers is round 4 at any --round, the
 * user's call (RISA-2916).
 */
export function codeRoundRefusal(
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
  round: number | string | null | undefined,
): SkepticError | null {
  if (Number(round) > 3) return roundError(Number(round));
  // Round-3 blockers at TIP or below it: any further review is round 4, whatever --round says.
  const blocked = codeRecordsSince(dir, topic).filter(
    (r) => r.verdict === "blockers" && isAncestor(repo, r.tip, tip),
  );
  if (blocked.some((r) => r.round === 3)) return roundError(4);
  if (Number(round) === 3) {
    if (blocked.some((r) => r.round === 2 && r.tip !== tip)) return null;
    return new SkepticError(
      `${tip.slice(0, 7)} descends from no round-2 blockers tip of ${topic}'s since its last landing: round 3 follows round-2 blockers, so run it with --round ${codeRound(dir, topic, tip, repo)}`,
      "round-3-unblocked",
    );
  }
  const right = codeRound(dir, topic, tip, repo);
  // A fix past a go (a red CI's or a land refusal's) is that go's round 2 on the fix's diff,
  // as the orchestrator brief's rounds rule says; a new wave past it may still run round 1
  // (RISA-3079). Either way the brief's diff starts at the go's tip (codeBriefBase, RISA-3145).
  if (Number(round) === 2 && right === 1 && pastGo(dir, topic, tip, repo)) return null;
  return Number(round) === right
    ? null
    : new SkepticError(
        `${tip.slice(0, 7)} is ${topic}'s round ${right}, not ${round}: run it with --round ${right}`,
        "round-mismatch",
      );
}

/**
 * A round-2 code brief past two round-2 blockers since the topic's last landing is the
 * coordinator's call, not a third review: the refusal naming its moves, or null.
 */
export function codeBriefRefusal(dir: SkepticDir, topic: string): string | null {
  const blocked = codeRecordsSince(dir, topic).filter((r) => r.verdict === "blockers" && r.round === 2);
  if (blocked.length < 2) return null;
  return `${topic} has had two round-2 code reviews with blockers since its last landing (${blocked.map((r) => r.id).join(", ")}): no third. The coordinator overrides (${toolCmd.prd} skeptic record --kind code --verdict override --tip <tip> --why "<the urgent item's id>: …") or closes the topic for a replan.`;
}

/** The records as lines for `skeptic`. */
export function formatRecords(records: SkepticRecord[]): string {
  if (!records.length) return "No skeptic verdicts.";
  return records
    .map((r) => {
      const bound =
        r.kind === "land"
          ? ` ${r.action} @${(r.tip as string).slice(0, 7)}`
          : r.kind === "stall"
            ? ` slice ${r.slice}`
            : r.kind === "hard"
              ? ` ${r.trigger}`
              : r.kind === "code"
                ? `${r.round ? ` round ${r.round}` : ""} @${(r.tip as string).slice(0, 7)}${r.findings ? ` (${findingCounts(r.findings)})` : ""}`
                : "";
      const chose = r.option ? ` "${r.option}"` : "";
      const used = r.usedAt ? " (used)" : "";
      return `${r.id}  ${r.at}  ${r.topic}  ${r.kind}${bound}: ${r.verdict}${chose}${used}: ${r.why}`;
    })
    .join("\n");
}

// A role doc's section (or, with no heading, the whole doc), as `doc <role> [section]` prints it, without its first line.
const section = (
  role: string,
  heading: string | undefined,
  config: Record<string, any>,
  root: string,
): string => {
  try {
    return roleDoc(role, { config, root, section: heading }).split("\n").slice(1).join("\n").trim();
  } catch (e) {
    if (e instanceof DocError) throw new SkepticError(`the brief needs it: ${e.message}`, "doc-missing");
    throw e;
  }
};

/**
 * A backlog/ module, or null when backlog/ isn't beside loops/: the CLIs that load this
 * module also run from a copy of loops/ alone (the tests' temp repos), with no
 * `inbox.planning`. Imported, not required: the store module's graph has a top-level await.
 */
const optional = <T>(spec: string): Promise<T | null> =>
  import(spec).catch((e: { code?: string; message?: unknown }) => {
    if (e?.code === "ERR_MODULE_NOT_FOUND" && String(e.message).includes(spec.slice(6))) return null;
    throw e;
  });
/** The preferences home, or null without backlog/. */
export const prefsHomeModule = await optional<typeof import("../../backlog/prefs-home.ts")>(
  "../../backlog/prefs-home.ts",
);
/** The store module (its StoreError), or null without backlog/. */
export const storeModule = await optional<typeof import("../../backlog/inbox-store-read.ts")>(
  "../../backlog/inbox-store-read.ts",
);

/**
 * The landing queue's module (its servedFromHub), or null without it or backlog/, which it reads the
 * store through. Never a static import: vitest.config.mjs reaches this module (through
 * check-budget.ts), Vite bundles that graph, and inbox-store-read.ts's top-level await then waits
 * on its own chunk for good: vitest exits 0 with no test run.
 */
const queueModule =
  storeModule &&
  (await optional<typeof import("../landing/land-queue-wait.ts")>("../landing/land-queue-wait.ts"));

/** The preferences home, refused when backlog/ isn't beside loops/. */
const prefsHome = (): typeof import("../../backlog/prefs-home.ts") => {
  if (!prefsHomeModule)
    throw new SkepticError(
      "the brief needs the preferences home (backlog/prefs-home.ts), and it's missing",
      "doc-missing",
    );
  return prefsHomeModule;
};

const readDoc = (root: string, file: string): string => {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      throw new SkepticError(`the brief needs ${file}, and it's missing`, "doc-missing");
    throw e;
  }
};

/**
 * The rules a skeptic judges by, as the docs have them today. A doc that lost
 * its rule is refused: a brief without the never list must not go out. The
 * preferences doc is read by its home (backlog/prefs-home.ts: the planning store's
 * copy, fetching first, else the checkout's `paths.preferences`); a store it can't
 * read throws its StoreError. Without backlog/ beside loops/, only a project with no `inbox.planning` reads.
 * @param root the checkout whose docs to read
 * @param config its project config (by default, the one in ROOT
 *   in either form: configIn; none there, or both, is the loader's ConfigError)
 * @param opts how the doc's home is
 *   read (`fetch: false`: the store's last fetched copy, no network)
 */
export function readRules(
  root: string,
  config: Record<string, any> = loadConfig({ path: configIn(root) ?? root }).config,
  opts: import("../../backlog/prefs-home.ts").ReadOpts = {},
): { preferences: string; neverList: string; whatToAsk: string; fixesRules: string; sliceRules: string } {
  const prefsPath = config.paths?.preferences;
  if (!prefsPath)
    throw new SkepticError("the brief needs the preferences doc, and the config names none", "doc-unnamed");
  // Without inbox.planning the home is the checkout's file (prefs-home.ts says so too).
  const preferences = planningStore(config)
    ? prefsHome().prefsText(config, root, opts)
    : readDoc(root, prefsPath);
  if (preferences === null)
    throw new SkepticError(`the brief needs ${prefsPath}, and it's missing`, "doc-missing");
  const fixes = readDoc(root, join(config.paths.plans, "fixes-rules.md"));
  const silence = preferences.split("\n").find((l: string) => l.includes("**Default on silence:**")) ?? "";
  const never = /Never \(`--waits`\):\s*(.+?)\s*\([^()]*\d{4}-\d{2}-\d{2}\)\s*$/.exec(silence)?.[1];
  if (!never) throw new SkepticError(`${prefsPath} has no never list to brief from`, "never-list-missing");
  return {
    preferences: preferences.trim(),
    // The line's list ends with its own period; the briefs add theirs (RISA-2315).
    neverList: never.replace(/\.+$/, ""),
    whatToAsk: section("planner", "What to ask", config, root).split("**Unattended**")[0].trim(),
    fixesRules: fixes.split("\n").slice(1).join("\n").trim(),
    // The slice rules, the project's additions merged in (RISA-2117): both reviews embed their sections.
    sliceRules: section("slice-rules", undefined, config, root),
  };
}

/**
 * The slice numbers a tip merged, from its merges' subjects (trunk..tip): a
 * `slice/<topic>/<n>` branch merged (never one merged into), or a subject scoped to the
 * topic naming `(slice <n>`. Pure. RISA-2808.
 */
export function mergedSlices(subjects: string[], topic: string): Set<number> {
  const esc = topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const branch = new RegExp(`(?<!into ['"]?)\\bslice/${esc}/(\\d+)\\b`, "g");
  const scoped = new RegExp(`^\\w+\\(${esc}\\)!?:.*\\(slice (\\d+)\\b`);
  const out = new Set<number>();
  for (const s of subjects) {
    for (const m of s.matchAll(branch)) out.add(Number(m[1]));
    const m = scoped.exec(s);
    if (m) out.add(Number(m[1]));
  }
  return out;
}

/**
 * The subject of a redo's revert commit: sessions/slice-session.ts redo wrote it before its
 * rerun kept the slice's merges (RISA-2851); revertedSlices still reads it in history (RISA-3097). Pure.
 */
export function rerunRevertSubject(topic: string, n: number | string): string {
  return `revert(${topic}): slice ${n} reruns on opus`;
}

/**
 * The slice numbers a redo reverted, from subjects in rerunRevertSubject's form (RISA-3097). Pure.
 */
export function revertedSlices(subjects: string[], topic: string): Set<number> {
  const [head, tail] = rerunRevertSubject(topic, "\0").split("\0");
  const out = new Set<number>();
  for (const s of subjects) {
    if (!s.startsWith(head) || !s.endsWith(tail)) continue;
    const n = s.slice(head.length, s.length - tail.length);
    if (/^\d+$/.test(n)) out.add(Number(n));
  }
  return out;
}

/**
 * What a code blockers record prints after its id: each blocker's slice and model, then the
 * rerun line for each Sonnet slice a blocker names (RISA-2117), which the orchestrator runs as
 * printed; a slice already rerun is opus, and gets none. SHOWN: codeSlices's, or null for a plan
 * in parts, whose blockers name no slice and rerun none. Pure.
 */
export function blockerLines(
  findings: Finding[],
  shown: { n: number; model: string; rerun?: boolean }[] | null,
  topic: string,
): string[] {
  if (!shown) return findings.filter((f) => f.level === "blocker").map((f) => `blocker ${f.where}`);
  const modelOf = new Map(shown.map((sl) => [sl.n, sl.model]));
  const label = new Map(shown.map((sl) => [sl.n, sl.rerun ? `${sl.model}, already rerun` : sl.model]));
  const blockers = findings.filter((f) => f.level === "blocker");
  const lines = blockers.map((f) =>
    f.slice == null
      ? `blocker ${f.where}: no slice named`
      : `blocker ${f.where}: slice ${f.slice}, ${label.get(f.slice) ?? "model unknown"}`,
  );
  const sonnet = [...new Set(blockers.map((f) => f.slice))].filter(
    (n): n is number => n != null && modelOf.get(n) === "sonnet",
  );
  for (const n of sonnet) lines.push(`${toolCmd.prd} slice ${topic} ${n} --redo code-blocker`);
  return lines;
}
