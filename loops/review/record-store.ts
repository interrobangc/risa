// Where the records are kept (fleet-state-4, RISA-1528): the records, their use marks, the
// plan-start stamps and the landed marks live in one of two places, chosen by storeOf: the
// project's folder, or the hub (the skeptic.* operations, hub-skeptics.ts: ids from s100000,
// one row each, use one conditional update two machines race on). Each export's DIR is the folder,
// or a SkepticPlace. A hub-backed project (store/served.ts servedFromHub) keeps them on the hub,
// any other in its folder.
//
// In the folder: one JSON file per verdict (`.loops/.skeptic/<id>.json` in the main checkout;
// machine local, untracked). Ids are s1, s2, …, taken exclusively by link(2) of a fully written
// temp file. A record never changes: single use is a marker beside it (`<id>.used`, created
// exclusively, so two commands can't both spend one record).
//
// The config is the one given, or else skepticConfig's: the one in the checkout holding the folder
// (`<main>` of `<main>/.loops/.skeptic`), else the loaded one when RISA_SKEPTIC_DIR names the
// folder; on the hub, the project is its store name and the machine thisMachine. A hub that can't
// serve (down, or below the migration) throws a SkepticError "hub-down": never a fall back to the
// folder. Nor is a store or marker that can't be read: a SkepticError "store". Writes (record, use,
// plan start) ride out a brief outage first (withRetry); reads try once.
// A hub-backed project's folder is the machine's old records until `risa skeptic move`
// (skeptic-move.ts) brings them over and renames it: a read while it still holds any throws a
// SkepticError "unmoved", as an answer without them could be wrong.
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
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
import { ConfigError, configIn, inboxStore, loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { type RetryOpts, withRetry } from "../store/hub-db.ts";
import { defaultHub, thisMachine, unserved } from "../store/live-backend.ts";
import { SKEPTIC_DIR_VAR, SKEPTIC_FOLDER } from "./skeptic-dir.ts";
import { ID, ID_FILE, SkepticError, type SkepticRecord } from "./verdict-values.ts";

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
export type Document = Omit<SkepticRecord, "id" | "usedAt">;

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
export function storeOf(d: SkepticDir): Store {
  const place = typeof d === "string" ? { dir: d } : d;
  const project = hubProject(place);
  return project ? hubStore(project, place) : folderStore(place.dir);
}

const require = createRequire(import.meta.url);

/**
 * The module telling a hub-backed project (servedFromHub), or null when it isn't here: a test's repo may
 * hold a few of loops/' modules. Loaded when first asked: the door loads with require(), so no top-level
 * await finds it, and vitest.config.mjs reaches this module, so no static import does (RISA-4280).
 */
const servedModule = (): typeof import("../store/served.ts") | null => {
  try {
    return require("../store/served.ts");
  } catch (e) {
    const { code, message } = e as { code?: string; message?: unknown };
    const missing = code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND";
    if (missing && String(message).includes("store/served.ts")) return null;
    throw e;
  }
};

/** The store name of the hub-backed project whose records PLACE holds, or null: they are its folder's. */
export function hubProject({ dir, config, store, env = process.env }: SkepticPlace): string | null {
  const cfg = config ?? skepticConfig(dir, env);
  // No inbox store is no hub; with one, never a guess at the folder.
  const inbox = cfg && inboxStore(cfg);
  if (!inbox) return null;
  const served = servedModule();
  if (!served)
    throw new SkepticError(
      `can't tell whether ${storeNameOf(cfg)}'s skeptic records are on the hub: loops/store/served.ts or backlog/ is missing`,
      "config",
    );
  try {
    return served.servedFromHub({ config: cfg, store, env, strict: true }) ? storeNameOf(cfg) : null;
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

/** The record, or null when there's none. */
export function getRecord(dir: SkepticDir, id: string | null | undefined): SkepticRecord | null {
  if (!ID.test(id ?? "")) return null;
  return storeOf(dir).get(id as string);
}

/** The records, oldest first. */
export function listRecords(dir: SkepticDir, { topic }: { topic?: string } = {}): SkepticRecord[] {
  return storeOf(dir).list({ topic });
}
