// The plan's home: the only code that knows where a topic's planning lives. Without
// `inbox.planning`, or with it and nothing of the topic in the store, a topic's PRD,
// plan and history are the repo's `<paths.plans>/<topic>-<kind>.md`; with it and the
// store holding the topic's plan or PRD, they are the store's `<folder>/<topic>-<kind>.md`
// (config.ts's planningStore), read and written through the store module
// (private-store-write.ts), which alone runs git there. Modelled on the backlog's home
// (backlog-home.ts), and as best effort: a store read fetches first, else reads the
// last fetched copy; a store it can't fetch and has no fetched copy of is an error (a
// StoreError naming the store), never an empty store.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { planningStore } from "../loops/config/config.ts";
import { storeFor } from "../loops/store/private-store-write.ts";

/** A topic's plan files, in the order writePlans names them. */
export const PLAN_KINDS = ["prd", "plan", "history"] as const;

export type PlanKind = (typeof PLAN_KINDS)[number];

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

/**
 * `fetch: false` reads the store clone's last fetched copy with no network; `env`
 * finds the store's clones (RISA_INBOX_STORE).
 */
export type ReadOpts = { fetch?: boolean; env?: Env };

/** The file's name, as on the trunk and in the store. */
const fileName = (topic: string, kind: PlanKind) => `${topic}-${kind}.md`;

/**
 * The topic's KIND file in the planning store's folder (`<folder>/<topic>-<kind>.md`),
 * or null without `inbox.planning`.
 */
export function planPath(config: Config, topic: string, kind: PlanKind): string | null {
  const planning = planningStore(config);
  return planning ? `${planning.folder}/${fileName(topic, kind)}` : null;
}

/**
 * Where the topic's planning lives: "store" with `inbox.planning` and the store
 * holding the topic's plan or PRD, else "repo". Throws a StoreError when the store
 * can't be fetched and has no fetched copy.
 */
export function planHome(
  config: Config,
  topic: string,
  { env = process.env, fetch = true }: ReadOpts = {},
): "store" | "repo" {
  const planning = planningStore(config);
  if (!planning) return "repo";
  const store = storeFor(planning.repo, { env });
  const has = (kind: PlanKind, f: boolean) =>
    store.read(planPath(config, topic, kind) as string, { fetch: f, strict: true }) !== null;
  return has("plan", fetch) || has("prd", false) ? "store" : "repo";
}

/**
 * The topic's KIND text: the store's copy for a store topic; else, with DIR, the file
 * under that folder's paths.plans; else the file at REF (default HEAD) in MAIN. Null
 * when missing.
 */
export function planText(
  config: Config,
  main: string,
  topic: string,
  kind: PlanKind,
  { ref = "HEAD", dir, env = process.env, fetch = true }: ReadOpts & { ref?: string; dir?: string } = {},
): string | null {
  if (planHome(config, topic, { env, fetch }) === "store") {
    const planning = planningStore(config) as { repo: string };
    return storeFor(planning.repo, { env }).read(planPath(config, topic, kind) as string, {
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
 */
export function writePlans(
  config: Config,
  topic: string,
  edit: (texts: Record<PlanKind, string | null>) => Partial<Record<PlanKind, string | null>>,
  message: string | (() => string),
  { env = process.env, ...opts }: { log?: (line: string) => void; env?: Env; lockWaitMs?: number } = {},
): string | null {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: ${topic}'s plan is in the repo (no inbox.planning)`);
  const paths = PLAN_KINDS.map((kind) => planPath(config, topic, kind) as string);
  return storeFor(planning.repo, { env }).writeFiles(
    paths,
    (texts) => {
      const next =
        edit(
          Object.fromEntries(PLAN_KINDS.map((kind, i) => [kind, texts[paths[i]] ?? null])) as Record<
            PlanKind,
            string | null
          >,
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
 */
export function storeTopics(config: Config, { env = process.env, fetch = true }: ReadOpts = {}): string[] {
  const planning = planningStore(config);
  if (!planning) return [];
  return storeFor(planning.repo, { env })
    .notes(planning.folder, { fetch, strict: true, dates: false })
    .map(({ name }) => name)
    .filter((name) => name.endsWith("-plan.md"))
    .map((name) => name.slice(0, -"-plan.md".length));
}
