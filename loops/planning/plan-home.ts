// The plan's home: the only code that knows where a topic's planning lives. Without
// `inbox.planning`, or with it and nothing of the topic in the store, a topic's PRD,
// plan and history are the repo's `<paths.plans>/<topic>-<kind>.md`; with it and the
// store holding the topic's plan or PRD, they are the store's `<folder>/<topic>-<kind>.md`
// (config.ts's planningStore), read and written through the store module
// (private-store-write.ts), which alone runs git there. Modelled on the backlog's home
// (storage/homes.ts), and as best effort: a store read fetches first, else reads the
// last fetched copy; a store it can't fetch and has no fetched copy of is an error (a
// StoreError naming the store), never an empty store.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ConfigError, branchKinds, configPath, loadConfig, planningStore } from "../config/config.ts";
import { gitMissingPath } from "../shared/is-main.mjs";
import { StoreError, storeFor } from "../store/private-store-write.ts";

/** A topic's plan files, in the order writePlans names them. */
export const PLAN_KINDS = ["prd", "plan", "history"] as const;

export type PlanKind = (typeof PLAN_KINDS)[number];

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

/**
 * `fetch: false` reads the store clone's last fetched copy with no network; `env`
 * finds the store's clones (RISA_INBOX_STORE); `fetchMs` bounds the fetch: past it, the
 * last fetched copy is read, or a StoreError thrown with none; `by` (epoch ms) ends each of the
 * store's git commands, a local one too.
 */
export type ReadOpts = { fetch?: boolean; env?: Env; fetchMs?: number; by?: number };

/** A plan in the project's own repo that git can't read: not one that isn't there. */
export class PlanUnread extends Error {}

/** How long the published plan's read waits on a store that doesn't answer: a dispatcher's tick reads many. */
const PUBLISHED_FETCH_MS = 10_000;
/** How long one git read of a plan in the project's own repo may take: a tick waits on it. */
const GIT_MS = 30_000;

/** The file's name, as on the trunk and in the store. */
const fileName = (topic: string, kind: PlanKind) => `${topic}-${kind}.md`;

/**
 * The topic's KIND file in the project's own repo, from a checkout's root: under CONFIG's
 * `paths.plans` (`plans` where it names none). The only place this path is built.
 */
export const planFile = (config: { paths?: { plans?: string } }, topic: string, kind: PlanKind): string =>
  `${config.paths?.plans || "plans"}/${fileName(topic, kind)}`;

/**
 * The fix topics' rules, which stay in the project's own repo: the file's path from ROOT, a
 * checkout, and its text, null with no such file.
 */
export function fixRules(config: Config, root: string): { file: string; text: string | null } {
  const file = join(config.paths.plans, "fixes-rules.md");
  try {
    return { file, text: readFileSync(join(root, file), "utf8") };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { file, text: null };
    throw e;
  }
}

/**
 * planFile in the checkout DIR, whole, by the config DIR reads: the default folder with no config
 * there, and with one that doesn't load, which is said on stderr.
 */
export function planFileIn(dir: string, topic: string, kind: PlanKind, env: Env = process.env): string {
  let config: Config = {};
  try {
    config = loadConfig({ path: configPath(env, dir), env }).config;
  } catch (e) {
    if ((e as ConfigError).code !== "ENOENT")
      console.error(
        `${topic}: its plan is looked for in plans/, as the config doesn't load: ${(e as Error).message}`,
      );
  }
  return join(dir, planFile(config, topic, kind));
}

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
  { env = process.env, fetch = true, fetchMs, by }: ReadOpts = {},
): "store" | "repo" {
  const planning = planningStore(config);
  if (!planning) return "repo";
  const store = storeFor(planning.repo, { env });
  const has = (kind: PlanKind, f: boolean) =>
    store.read(planPath(config, topic, kind) as string, { fetch: f, strict: true, fetchMs, by }) !== null;
  return has("plan", fetch) || has("prd", false) ? "store" : "repo";
}

/**
 * The topic's KIND text: the store's copy for a store topic; else, with DIR, the file
 * under that folder's paths.plans; else the file at REF (default HEAD) in MAIN. Null
 * when missing; throws, as planHome does, on a store it can't read. A file at REF git can't read is missing
 * too, but UNREAD hears of it, and with STRICT it is a PlanUnread; a REF that isn't there holds none either way.
 * Only a caller that hears, by STRICT or UNREAD, has its git reads bounded (each by GITMS), and one that never ran
 * or was killed is unread; the others wait for git, or a killed read would pass for no plan.
 */
export function planText(
  config: Config,
  main: string,
  topic: string,
  kind: PlanKind,
  {
    ref = "HEAD",
    dir,
    env = process.env,
    fetch = true,
    fetchMs,
    by,
    strict = false,
    gitMs = GIT_MS,
    unread,
  }: ReadOpts & {
    ref?: string;
    dir?: string;
    strict?: boolean;
    gitMs?: number;
    unread?: (why: unknown) => void;
  } = {},
): string | null {
  if (planHome(config, topic, { env, fetch, fetchMs, by }) === "store") {
    const planning = planningStore(config) as { repo: string };
    return storeFor(planning.repo, { env }).read(planPath(config, topic, kind) as string, {
      fetch: false,
      strict: true,
      by,
    });
  }
  // What is left once the store has answered: BY ends this read too.
  const left = () => (by === undefined ? gitMs : Math.max(1, Math.ceil(Math.min(gitMs, by - Date.now()))));
  const limit = left();
  const rel = planFile(config, topic, kind);
  if (dir) {
    const path = join(dir, rel);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  }
  try {
    return execFileSync("git", ["-C", main, "show", `${ref}:${rel}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      timeout: strict || unread ? limit : undefined,
      killSignal: "SIGKILL",
    });
  } catch (e) {
    if (!strict) {
      // fallback: no such file or branch is no plan
      const said = String((e as { stderr?: unknown }).stderr ?? "");
      if (!gitMissingPath(said) && !/invalid object name|unknown revision/.test(said)) unread?.(e);
      return null;
    }
    const { code, status, message } = e as NodeJS.ErrnoException & { status?: number | null };
    // No status: git never ran, or was killed, and says nothing of the file.
    const killed = code === "ETIMEDOUT" ? `git gave no answer in ${limit / 1000} s` : message;
    const why = typeof status === "number" ? unreadAt(main, ref, rel, left()) : killed;
    if (why !== null) throw new PlanUnread(`${ref}:${rel} in ${main}: ${why}`, { cause: e });
    return null;
  }
}

/** Why git can't say whether REF in MAIN holds the file REL, or null: it doesn't, or there is no such ref. */
function unreadAt(main: string, ref: string, rel: string, timeout: number): string | null {
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", main, ...args], { encoding: "utf8", timeout, killSignal: "SIGKILL" });
    // No status: it never ran, or was killed at its limit, and says nothing of the file or the ref.
    const failed = r.status === null ? (r.error?.message ?? `git was ended by ${r.signal}`) : null;
    return { status: r.status, out: r.stdout?.trim(), why: r.stderr?.trim(), failed };
  };
  const listed = git("ls-tree", "--full-tree", "--name-only", ref, "--", rel);
  if (listed.failed) return listed.failed;
  if (listed.status === 0) return listed.out ? "it is there, and git can't show it" : null;
  const at = git("rev-parse", "--verify", "--quiet", ref);
  if (at.failed) return at.failed;
  return at.status === 1 && !at.why ? null : listed.why || `git ended with ${listed.status}`;
}

/**
 * TOPIC's plan as every machine sees it: the store's copy, else the file on origin's trunk (the
 * last fetched copy) in MAIN; null with none, or an empty one. A plan that can't be read, there or in the store's
 * copy, throws a PlanUnread; a store with no copy here to read, its StoreError: no topic's plan is known then.
 */
export const publishedPlan = (
  config: Config,
  main: string,
  topic: string,
  { env = process.env, fetch = true }: Omit<ReadOpts, "fetchMs"> = {},
): string | null => {
  const ref = `origin/${branchKinds(config).trunk}`;
  try {
    return (
      planText(config, main, topic, "plan", { ref, env, strict: true, fetch, fetchMs: PUBLISHED_FETCH_MS }) ||
      null
    );
  } catch (e) {
    if (!(e instanceof StoreError) || e.noCopy) throw e;
    throw new PlanUnread(e.message, { cause: e });
  }
};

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
