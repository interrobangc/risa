// The plan's home: the only code that knows where a topic's planning lives. Without
// `inbox.planning`, or with it and nothing of the topic in the store, a topic's PRD,
// plan and history are the repo's `<paths.plans>/<topic>-<kind>.md`; with it and the
// store holding the topic's plan or PRD, they are the store's `<folder>/<topic>-<kind>.md`
// (config.mjs's planningStore), read and written through the store module
// (inbox-store.mjs), which alone runs git there. Modelled on the backlog's home
// (backlog-home.mjs), and as best effort: a store read fetches first, else reads the
// last fetched copy; a store it can't fetch and has no fetched copy of is an error (a
// StoreError naming the store), never an empty store.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { planningStore } from "../loops/config/config.mjs";
import { storeFor } from "./inbox-store.mjs";

/** A topic's plan files, in the order writePlans names them. */
export const PLAN_KINDS = /** @type {const} */ (["prd", "plan", "history"]);

/** @typedef {(typeof PLAN_KINDS)[number]} PlanKind */

/**
 * @typedef {{ fetch?: boolean, env?: Record<string, string | undefined> }} ReadOpts
 *   `fetch: false` reads the store clone's last fetched copy with no network; `env`
 *   finds the store's clones (RISA_INBOX_STORE)
 */

/** The file's name, as on the trunk and in the store. @param {string} topic @param {PlanKind} kind */
const fileName = (topic, kind) => `${topic}-${kind}.md`;

/**
 * The topic's KIND file in the planning store's folder (`<folder>/<topic>-<kind>.md`),
 * or null without `inbox.planning`.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {PlanKind} kind
 * @returns {string | null}
 */
export function planPath(config, topic, kind) {
  const planning = planningStore(config);
  return planning ? `${planning.folder}/${fileName(topic, kind)}` : null;
}

/**
 * Where the topic's planning lives: "store" with `inbox.planning` and the store
 * holding the topic's plan or PRD, else "repo". Throws a StoreError when the store
 * can't be fetched and has no fetched copy.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {ReadOpts} [opts]
 * @returns {"store" | "repo"}
 */
export function planHome(config, topic, { env = process.env, fetch = true } = {}) {
  const planning = planningStore(config);
  if (!planning) return "repo";
  const store = storeFor(planning.repo, { env });
  const has = (/** @type {PlanKind} */ kind, /** @type {boolean} */ f) =>
    store.read(/** @type {string} */ (planPath(config, topic, kind)), { fetch: f, strict: true }) !== null;
  return has("plan", fetch) || has("prd", false) ? "store" : "repo";
}

/**
 * The topic's KIND text: the store's copy for a store topic; else, with DIR, the file
 * under that folder's paths.plans; else the file at REF (default HEAD) in MAIN. Null
 * when missing.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {string} topic
 * @param {PlanKind} kind
 * @param {ReadOpts & { ref?: string, dir?: string }} [opts]
 * @returns {string | null}
 */
export function planText(
  config,
  main,
  topic,
  kind,
  { ref = "HEAD", dir, env = process.env, fetch = true } = {},
) {
  if (planHome(config, topic, { env, fetch }) === "store") {
    const planning = /** @type {{ repo: string }} */ (planningStore(config));
    return storeFor(planning.repo, { env }).read(/** @type {string} */ (planPath(config, topic, kind)), {
      fetch: false,
    });
  }
  const rel = `${config.paths.plans}/${fileName(topic, kind)}`;
  if (dir) {
    const path = join(dir, rel);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }
  try {
    return execFileSync("git", ["-C", main, "show", `${ref}:${rel}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/**
 * The store write of the topic's three files (`inbox.planning` only): EDIT gets the
 * store tip's `{ prd, plan, history }` (null: no file yet) and returns their new texts
 * (null or left out: unchanged), run again on the new tip when another push came
 * first. One commit changes every file that changed; null when nothing changed.
 * MESSAGE may be a function, called after each EDIT. Throws without the setting.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {(texts: Record<PlanKind, string | null>) => Partial<Record<PlanKind, string | null>>} edit
 * @param {string | (() => string)} message the commit message
 * @param {{ log?: (line: string) => void, env?: Record<string, string | undefined> }} [opts]
 * @returns {string | null} the store commit
 */
export function writePlans(config, topic, edit, message, { env = process.env, ...opts } = {}) {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: ${topic}'s plan is in the repo (no inbox.planning)`);
  const paths = PLAN_KINDS.map((kind) => /** @type {string} */ (planPath(config, topic, kind)));
  return storeFor(planning.repo, { env }).writeFiles(
    paths,
    (texts) => {
      const next =
        edit(
          /** @type {Record<PlanKind, string | null>} */ (
            Object.fromEntries(PLAN_KINDS.map((kind, i) => [kind, texts[paths[i]] ?? null]))
          ),
        ) ?? {};
      return Object.fromEntries(PLAN_KINDS.map((kind, i) => [paths[i], next[kind] ?? null]));
    },
    message,
    opts,
  );
}

/**
 * The topics with a plan in the store (`<folder>/<topic>-plan.md`), sorted; none
 * without `inbox.planning`. Throws as planHome does on a store it can't read.
 * @param {Record<string, any>} config a valid config
 * @param {ReadOpts} [opts]
 * @returns {string[]}
 */
export function storeTopics(config, { env = process.env, fetch = true } = {}) {
  const planning = planningStore(config);
  if (!planning) return [];
  return storeFor(planning.repo, { env })
    .notes(planning.folder, { fetch, strict: true, dates: false })
    .map(({ name }) => name)
    .filter((name) => name.endsWith("-plan.md"))
    .map((name) => name.slice(0, -"-plan.md".length));
}
