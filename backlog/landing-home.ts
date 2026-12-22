// The landings home: the only code that knows where a project's landing reports live
// in the store. With `inbox.planning`, a landing's report is the store's
// `to-test-<folder>/<date>-<HHMM>-<topic>.md` (config.ts's planningStore's folder): a
// root folder per project, as `research/` is one, so the store's project list (root
// `.md` files) and the plan-topic listing (`<folder>/…-plan.md`) never see it. Without
// the setting there is no store home (land keeps the checkout's `to-test/` file).
// Read and written through the store module (private-store-write.ts), which alone runs git
// there. Modelled on the plan's home (plan-home.ts): a store read fetches first, else
// reads the last fetched copy; a store it can't fetch and has no fetched copy of is an
// error (a StoreError naming the store), never an empty folder. Each write is one
// store commit.
import { planningStore } from "../loops/config/config.ts";
import { StoreError } from "../loops/store/private-store-read.ts";
import { storeFor } from "../loops/store/private-store-write.ts";

/** A report's name (no `.md`): `<YYYY-MM-DD>-<HHMM>-<topic slug>`, the slug maybe `-<n>`. */
export const LANDING_NAME = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})-([\w][\w.-]*)$/;

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

/**
 * `fetch: false` reads the store clone's last fetched copy with no network; `env`
 * finds the store's clones (RISA_INBOX_STORE).
 */
export type ReadOpts = { fetch?: boolean; env?: Env };
type WriteOpts = { log?: (line: string) => void; env?: Env };

/** A name the module refuses (malformed, or no such report for an append). */
export class LandingRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LandingRefusal";
  }
}

/**
 * The project's reports folder in the store (`to-test-<folder>`), or null without
 * `inbox.planning`.
 */
export function landingsPath(config: Config): string | null {
  const planning = planningStore(config);
  return planning ? `to-test-${planning.folder}` : null;
}

/** NAME without a trailing `.md`, checked. */
const bare = (name: string) => {
  const n = name.replace(/\.md$/, "");
  if (!LANDING_NAME.test(n) || n.includes(".."))
    throw new LandingRefusal(`${name}: not a landing report's name (<YYYY-MM-DD>-<HHMM>-<topic>)`);
  return n;
};

/** The config's store and folder; throws without `inbox.planning`. */
const home = (config: Config, env: Env) => {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: no landing reports in the store (no inbox.planning)`);
  return { store: storeFor(planning.repo, { env }), folder: `to-test-${planning.folder}` };
};

/**
 * The project's reports, newest first: each name (no `.md`), its date (`YYYY-MM-DD
 * HH:MM`, from the name) and its topic (the rest of the name). None without
 * `inbox.planning`. Throws a StoreError when the store can't be fetched and has no
 * fetched copy.
 */
export function listLandings(
  config: Config,
  { env = process.env, fetch = true }: ReadOpts = {},
): { name: string; date: string; topic: string }[] {
  if (!planningStore(config)) return [];
  const { store, folder } = home(config, env);
  return store
    .notes(folder, { fetch, strict: true, dates: false })
    .map(({ name }) => name.replace(/\.md$/, ""))
    .flatMap((name) => {
      const m = LANDING_NAME.exec(name);
      return m ? [{ name, date: `${m[1]} ${m[2]}:${m[3]}`, topic: m[4] }] : [];
    })
    .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/**
 * The report NAME's text (with or without `.md`), or null when there is none or no
 * `inbox.planning`. Throws as listLandings does, and a LandingRefusal on a bad name.
 */
export function landingText(
  config: Config,
  name: string,
  { env = process.env, fetch = true }: ReadOpts = {},
): string | null {
  const n = bare(name);
  if (!planningStore(config)) return null;
  const { store, folder } = home(config, env);
  return store.read(`${folder}/${n}.md`, { fetch, strict: true });
}

/** Thrown inside a write's edit when another writer took the name first. */
class Taken extends Error {}

/**
 * Writes TEXT as a report under STEM (`<date>-<HHMM>-<topic>`) and returns the name it
 * wrote: STEM when free, else the first free `STEM-2`, `STEM-3`, …. When STEM or one
 * of its suffixes already holds TEXT, returns that name and writes nothing (a resumed
 * landing writes no second report). One store commit. Throws without
 * `inbox.planning`, a LandingRefusal on a bad stem, and a StoreError as the store's
 * write does.
 */
export function writeLanding(
  config: Config,
  stem: string,
  text: string,
  { env = process.env, ...opts }: WriteOpts = {},
): string {
  const s = bare(stem);
  const { store, folder } = home(config, env);
  for (let race = 0; race < 5; race++) {
    const have = new Set(
      store.notes(folder, { fetch: true, strict: true, dates: false }).map(({ name }) => name),
    );
    let name = s;
    for (let n = 2; have.has(`${name}.md`); n++) {
      if (store.read(`${folder}/${name}.md`, { fetch: false }) === text) return name;
      name = `${s}-${n}`;
    }
    try {
      store.write(
        `${folder}/${name}.md`,
        (base: string | null) => {
          if (base !== null && base !== text) throw new Taken();
          return text;
        },
        `landing(${s.replace(LANDING_NAME, "$4")}): ${name}`,
        opts,
      );
      return name;
    } catch (e) {
      if (!(e instanceof Taken)) throw e;
    }
  }
  throw new StoreError(`${s}: another writer kept taking the report's name; nothing was written`);
}

/**
 * Adds LINE at the end of report NAME in one store commit (the flakes-retry bullet).
 * Returns the commit, or null when nothing changed. Throws without `inbox.planning`,
 * a LandingRefusal on a bad name or no such report, and a StoreError as the store's
 * write does.
 */
export function appendLanding(
  config: Config,
  name: string,
  line: string,
  { env = process.env, ...opts }: WriteOpts = {},
): string | null {
  const n = bare(name);
  const { store, folder } = home(config, env);
  return store.write(
    `${folder}/${n}.md`,
    (base: string | null) => {
      if (base === null) throw new LandingRefusal(`${n}: no such landing report`);
      return `${base.replace(/\n*$/, "\n")}${line.replace(/\n+$/, "")}\n`;
    },
    `landing(${n.replace(LANDING_NAME, "$4")}): append to ${n}`,
    opts,
  );
}
