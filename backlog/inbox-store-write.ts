// The inbox store's writing half (inbox-store-read.ts has the clone and the reads): a write
// builds a commit on the tracking ref's tip from a temporary index, changing only its file,
// and pushes it without force. A write can remove a file: its edit gives REMOVE in place of
// text, and a file at the tip is deleted in the commit (one absent is unchanged). A refused
// push waits a backoff (BACKOFF_MS doubling, plus up to as much again at random, capped at
// BACKOFF_CAP_MS; RISA_INBOX_STORE_BACKOFF_MS sets the first wait, 0 none) and is fetched
// and rebuilt on the new tip, TRIES times in all; then it fails, naming git's last push
// error, and nothing was written. A write holds a lock folder in the clone (`write.lock`,
// backlog/lock.ts's withLock) across its fetch, edit and push, so this machine's writers
// queue instead of racing each other (RISA-1295); a wait on it past 5 s is logged, and at 20 s
// it fails naming the lock (RISA-4556). A write that fails once its edit ran
// saves the edited files under storeRoot's `unwritten/` and its error names that folder,
// the store and the git step it stopped at, so a note is never lost (RISA-3110).
//
// The store-moved wake-up (fleet-state-2-2, RISA-1344): after a write's push, while the
// pushed commit's marker (fleet-live.json, loops/store/live-backend.ts) lists `messages`, the
// write tells the hub (`store.moved`, the store's id: storeIdOf) so a message watcher
// fetches at once. A plain hub call with a 2 s timeout (MOVED_TIMEOUT_MS), skipped while
// this machine's hub state says down (hubQuiet), every error swallowed and the state never
// written: it never fails or holds up a write by more than that, and a missed one is only a
// later fetch. `storeFor`'s `hub` option injects the call.
//
// Also here: storeFor (the reads and these writes on one clone), finding the store, and the
// store CLI (the inbox session's entry point), run by path; under node_modules the ts hook
// in NODE_OPTIONS (bin/risa, loops/shared/lib.sh) lets Node run it. Its main runs unawaited.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { configIn, inboxStore, loadConfig } from "../loops/config/config.ts";
import { HUB_VAR, MACHINE_DIR, MachineConfigError, loadMachineConfig } from "../loops/config/machine.ts";
import { isMain } from "../loops/shared/is-main.mjs";
import { withLock } from "./lock.ts";
import {
  BACKOFF_MS,
  BRANCH,
  MOVED_TIMEOUT_MS,
  NAME,
  REMOTE,
  REMOVE,
  StoreError,
  TRACKING,
  TRIES,
  UNWRITTEN,
  WRITE_LOCK,
  backoffMs,
  checkFile,
  cloneName,
  cloneOf,
  errorText,
  gitError,
  readsOf,
  refStamp,
  sleepSync,
  storeIdOf,
  wakeUp,
} from "./inbox-store-read.ts";
import type { Clone, EditedText, Env, Exec, HubFn } from "./inbox-store-read.ts";

/** A write's seams and the caller's own input (a note's text), printed whole when a failed write has no edit to keep. */
export interface WriteOpts {
  log?: (line: string) => void;
  sleep?: (ms: number) => void;
  random?: () => number;
  input?: string;
  /** How long to wait for the clone's write lock (default: lock.ts's 20 s). */
  lockWaitMs?: number;
}

/** The edit a write builds: the new texts, the files they change, and the commit message. */
interface Edit {
  next: Record<string, EditedText>;
  changed: string[];
  text: string;
}

/** The folder the clones are in: RISA_INBOX_STORE, else ~/.risa/inbox-store. */
export const storeRoot = (env: Env = process.env): string =>
  resolve(env.RISA_INBOX_STORE || join(env.HOME || homedir(), MACHINE_DIR, "inbox-store"));

/** Clone folders whose write lock this process holds: a write inside a write doesn't wait on itself. */
const writing = new Set<string>();

/** A run killed at its timeout: says so, with the wait; else null. */
const timedOut = (e: unknown): string | null => {
  const err = e as { code?: string; signal?: string } | null | undefined;
  return err?.code === "ETIMEDOUT" ? `it timed out (${gitError(e)})` : null;
};

/**
 * Why a push was refused: git's `!` line (the ref and its reason: fetch first, a
 * hook declined), else its error line.
 */
const refusal = (e: unknown): string => {
  const err = e as { stderr?: unknown } | null | undefined;
  const bang = String(err?.stderr ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("! "));
  return bang ? bang.replace(/\s+/g, " ") : gitError(e);
};

/**
 * The store-moved wake-up after a push of COMMIT: only while its marker lists `messages`
 * and the hub state doesn't say down; every error swallowed, no state written. MARKERAT is
 * a commit with COMMIT's marker (its parent, when the write left the marker alone), whose
 * copy may be read already.
 */
const moved = (clone: Clone, hub: HubFn | undefined, markerAt: string | null) => {
  const w = wakeUp();
  if (!w) return;
  try {
    if (!w.parseMarker(clone.show(markerAt, w.MARKER_FILE)).kinds.includes("messages")) return;
    const procEnv = clone.env as NodeJS.ProcessEnv;
    if (w.hubQuiet({ dir: w.cacheDir(procEnv) })) return;
    let call = hub;
    if (!call) {
      const withUrl = w.hubEnv(procEnv);
      if (!withUrl[HUB_VAR]) return;
      call = (op, args) => w.hubCall(op, args, { env: withUrl, timeoutMs: MOVED_TIMEOUT_MS });
    }
    const r = call("store.moved", { store: storeIdOf(clone.repo) }) as
      PromiseLike<unknown> | null | undefined;
    if (typeof r?.then === "function") r.then(undefined, () => {});
  } catch {
    // Only a wake-up: the watcher's next listen or the home's refetch sees the store.
  }
};

/**
 * Saves a failed write's edit where it can be recovered: each changed file whole, at its
 * store path, in a new folder under storeRoot's UNWRITTEN, with the commit message (and
 * the files it removes) in commit-message.txt. Returns the folder, or null when it
 * couldn't be saved: then LOG prints why (the fs error) and each file whole.
 */
const saveUnwritten = (
  clone: Clone,
  { next, changed, text }: Edit,
  log: (line: string) => void,
): string | null => {
  const at = join(
    storeRoot(clone.env),
    UNWRITTEN,
    `${cloneName(clone.repo)}-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`,
  );
  const removed = changed.filter((f) => next[f] === REMOVE);
  try {
    for (const file of changed) {
      if (next[file] === REMOVE) continue;
      mkdirSync(dirname(join(at, file)), { recursive: true });
      writeFileSync(join(at, file), next[file] as string);
    }
    mkdirSync(at, { recursive: true });
    writeFileSync(
      join(at, "commit-message.txt"),
      `${text.replace(/\n*$/, "\n")}${removed.map((f) => `\nremoves ${f}`).join("")}`,
    );
    return at;
  } catch (e) {
    // fallback: a save that fails prints each file whole instead, so the edit is still kept.
    log(`couldn't save the unwritten edit in ${at}: ${errorText(e)}`);
    for (const file of changed)
      log(next[file] === REMOVE ? `--- ${file}: removed` : `--- ${file}:\n${String(next[file])}`);
    return null;
  }
};

type EditFn = (texts: Record<string, string | null>) => Record<string, EditedText>;

/** writeFiles' fetch-edit-push loop, under the write lock. */
const writeLocked = (
  clone: Clone,
  hub: HubFn | undefined,
  files: string[],
  edit: EditFn,
  message: string | (() => string),
  { log = (line) => console.error(line), sleep = sleepSync, random = Math.random, input }: WriteOpts = {},
): string | null => {
  const { repo, dir, env, cached, state, run, tryRun, fetch, tip, showMany } = clone;
  const firstWait = Number(env.RISA_INBOX_STORE_BACKOFF_MS);
  const backoff = env.RISA_INBOX_STORE_BACKOFF_MS && Number.isFinite(firstWait) ? firstWait : BACKOFF_MS;
  const tmpIndex = join(dir, `inbox-store-index-${process.pid}`);
  let pushError = "";
  /** The last edit, for a failed write to save. */
  let pending: Edit | null = null;
  /** EDIT on BASE's files: what it changes, or null when nothing. */
  const editOn = (base: string | null): Edit | null => {
    const texts = showMany(base, files);
    const next = edit({ ...texts }) ?? {};
    const changed = files.filter((file) => {
      const text = next[file];
      if (text === REMOVE) return texts[file] !== null;
      return typeof text === "string" && text !== texts[file];
    });
    if (!changed.length) return null;
    return { next, changed, text: typeof message === "function" ? message() : message };
  };
  /**
   * The StoreError of a write that failed (WHAT) at git's step: the edit saved, or printed
   * whole. With no edit to keep (EDITERROR: it failed on the last fetched copy), the
   * error says why and the caller's INPUT, when it gave one, is printed whole.
   */
  const failed = (what: string, editError: unknown = undefined): StoreError => {
    const saved = pending && saveUnwritten(clone, pending, log);
    if (!pending && input !== undefined) log(`--- the unwritten input:\n${input}`);
    const kept = pending
      ? saved
        ? `; the edit is saved in ${saved} (${pending.changed.join(", ")})`
        : "; the edit couldn't be saved, so it is printed above"
      : editError === undefined
        ? ""
        : `; the edit failed on the last fetched copy too (${errorText(editError)})${
            input === undefined ? "" : ", so the input is printed above"
          }`;
    return new StoreError(`${what} (at git ${state.step}, in ${dir}); nothing was written${kept}`);
  };
  try {
    for (let tries = 1; tries <= TRIES; tries++) {
      if (!fetch({ sleep, quiet: true })) {
        // Offline before any edit: the edit on the last fetched copy is what to keep.
        let editError: unknown;
        if (!pending)
          try {
            pending = editOn(tip());
          } catch (e) {
            // fallback: the edit's error goes into the StoreError, and the caller's input is printed.
            editError = e;
          }
        state.step = "fetch";
        throw failed(
          `couldn't fetch the inbox store (${repo}): ${state.fetchError || "the fetch failed"}`,
          editError,
        );
      }
      const base = tip();
      const made = editOn(base);
      if (!made) return null;
      pending = made;
      const { next, changed, text } = made;
      let commit;
      try {
        const extraEnv = { GIT_INDEX_FILE: tmpIndex };
        rmSync(tmpIndex, { force: true });
        if (base) run(["read-tree", base], { extraEnv });
        for (const file of changed) {
          if (next[file] === REMOVE) {
            // Mode 0 drops the entry; --force-remove would want a work tree, and the clone is bare.
            run(["update-index", "--index-info"], { extraEnv, input: `0 ${"0".repeat(40)}\t${file}\n` });
            continue;
          }
          const blob = run(["hash-object", "-w", "--stdin"], { input: next[file] as string }).trim();
          run(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], { extraEnv });
        }
        const tree = run(["write-tree"], { extraEnv }).trim();
        commit = run(["commit-tree", tree, ...(base ? ["-p", base] : []), "-F", "-"], {
          input: text.endsWith("\n") ? text : `${text}\n`,
        }).trim();
      } catch (e) {
        throw failed(`the inbox store (${repo}) failed: ${timedOut(e) ?? gitError(e)}`);
      }
      try {
        const before = cached ? refStamp(dir) : null;
        run(["push", "--quiet", REMOTE, `${commit}:refs/heads/${BRANCH}`], { quiet: true });
        // The push moves the tracking ref itself (the remote's fetch refspec); only a ref it
        // left alone is set here.
        if (!before || refStamp(dir) === before) tryRun(["update-ref", TRACKING, commit]);
        const marker = wakeUp()?.MARKER_FILE;
        moved(clone, hub, marker && changed.includes(marker) ? commit : base);
        return commit;
      } catch (e) {
        pushError = timedOut(e) ?? refusal(e);
      }
      if (tries < TRIES) {
        log(`the inbox store moved; building the edit on its new tip`);
        sleep(backoffMs(tries, { base: backoff, random }));
      }
    }
  } finally {
    rmSync(tmpIndex, { force: true });
  }
  state.step = "push";
  throw failed(
    `the inbox store (${repo}) refused ${TRIES} pushes (it kept moving, or the push fails): ${pushError || "no error from git"}`,
  );
};

/**
 * The store for a git URL (REPO, a config's `inbox.repo`). HUB is the store-moved wake-up's
 * hub call (default: hubCall with this machine's hub URL and a 2 s timeout, none with no
 * URL). EXEC runs each git command in the clone (default execFileSync; a test's seam,
 * counting them).
 */
export function storeFor(
  repo: string,
  { env = process.env, hub, exec = execFileSync }: { env?: Env; hub?: HubFn; exec?: Exec } = {},
) {
  const clone = cloneOf(repo, storeRoot(env), { env, exec });
  const { dir } = clone;
  /**
   * `write` for several files at once: EDIT gets the tip's copy of each of FILES
   * (`{ [file]: text | null }`, null: no file yet) and returns the same keys' new
   * texts (null, or the same text: unchanged; REMOVE: delete the file, unchanged when it
   * is already absent). One commit, built on the tip, changes
   * every file that changed; a refused push is fetched and EDIT run again on the new
   * tip, TRIES times in all, as `write` does. Returns the commit, or null when nothing
   * changed. A MESSAGE function (the commit message) is called after each EDIT, so it can
   * name what that run of the edit did. A refused push waits `backoffMs` first (SLEEP and
   * RANDOM are seams for a test); the whole loop runs under the clone's write lock.
   */
  const writeFiles = (
    files: string[],
    edit: EditFn,
    message: string | (() => string),
    opts: WriteOpts = {},
  ) => {
    for (const file of files) checkFile(file);
    clone.ensure();
    if (writing.has(dir)) return writeLocked(clone, hub, files, edit, message, opts);
    return withLock(
      join(dir, WRITE_LOCK),
      () => {
        writing.add(dir);
        try {
          return writeLocked(clone, hub, files, edit, message, opts);
        } finally {
          writing.delete(dir);
        }
      },
      {
        Error: StoreError,
        what: "nothing was written: the inbox store",
        waitMs: opts.lockWaitMs,
        onWait: () =>
          (opts.log ?? console.error)(
            `waiting on the inbox store's write lock (${join(dir, WRITE_LOCK)}): another write on this machine holds it`,
          ),
      },
    );
  };
  return {
    repo,
    /** The clone's folder. */
    dir,
    ...readsOf(clone),
    /**
     * Applies EDIT to the tip's copy of FILE (null: no file yet) and pushes the result
     * as one commit changing only that file (REMOVE from EDIT deletes it). Returns the
     * commit, or null when the edit changed nothing. Throws a StoreError, naming git's error, when the store can't
     * be fetched or after TRIES refused pushes; nothing was written then. A throw from
     * EDIT stops it.
     */
    write(
      file: string,
      edit: (text: string | null) => EditedText,
      message: string,
      opts: { log?: (line: string) => void; sleep?: (ms: number) => void; random?: () => number } = {},
    ): string | null {
      return writeFiles([file], (texts) => ({ [file]: edit(texts[file] ?? null) }), message, opts);
    },
    writeFiles,
  };
}

// ---- finding the store -----------------------------------------------------

/** A machine config repo with an `inbox` group. */
export interface StoreProject {
  name: string;
  file: string;
  repo: string;
  main: string;
  configPath: string;
  config: Record<string, any>;
}

/**
 * The machine config's repos that have an `inbox` group, each config in either form
 * (configIn, RISA-1108). A repo with none, with both, or whose config doesn't load is
 * left out. None without a machine config.
 */
export function storeProjects({ env = process.env }: { env?: Env } = {}): StoreProject[] {
  const machine = loadMachineConfig({ env });
  const out: StoreProject[] = [];
  for (const r of machine?.repos ?? []) {
    let configPath;
    let config;
    try {
      configPath = configIn(r.path);
      if (!configPath) continue;
      config = loadConfig({ path: configPath, env }).config;
    } catch {
      continue;
    }
    const s = inboxStore(config);
    if (s) out.push({ name: config.name, file: s.file, repo: s.repo, main: r.path, configPath, config });
  }
  return out;
}

/**
 * The store's projects: the machine config's repos with an inbox file at REPO (the store's
 * URL; in the machine config's order), then the store's other files (sorted). Each by the
 * name `--project` takes (its file's stem), with its config's name and main checkout when
 * this machine has it.
 */
export function storeProjectList(
  repo: string,
  { env = process.env, fetch = true }: { env?: Env; fetch?: boolean } = {},
): { project: string; name: string | null; main: string | null }[] {
  const stem = (file: string) => file.replace(/\.md$/, "");
  const here = storeProjects({ env }).filter((p) => p.repo === repo);
  const out: { project: string; name: string | null; main: string | null }[] = here.map((p) => ({
    project: stem(p.file),
    name: p.config.name,
    main: p.main,
  }));
  for (const file of storeFor(repo, { env }).files({ fetch }))
    if (!out.some((p) => p.project === stem(file))) out.push({ project: stem(file), name: null, main: null });
  return out;
}

/**
 * The store this machine uses (its URL): the machine config's repos' `inbox.repo` (all the
 * same; two differing refuse, naming both), else the one existing clone under storeRoot.
 * Throws a StoreError when there is none, or more than one to choose from.
 */
export function findStoreRepo({ env = process.env }: { env?: Env } = {}): string {
  const projects = storeProjects({ env });
  const repos = [...new Set(projects.map((p) => p.repo))];
  if (repos.length > 1) {
    const [a, b] = repos.map((repo) => projects.find((p) => p.repo === repo));
    throw new StoreError(
      `the machine config's repos name different inbox stores: ${a?.repo} (${a?.main}) and ${b?.repo} (${b?.main}); give them one inbox.repo`,
    );
  }
  if (repos.length) return repos[0];
  const root = storeRoot(env);
  const clones: string[] = existsSync(root)
    ? readdirSync(root).filter((n: string) => !n.includes(".tmp-") && existsSync(join(root, n, "HEAD")))
    : [];
  // Two clones of one URL (an older clone's name, a copy) are one store.
  const urls = [
    ...new Set(
      clones.map((n) => {
        try {
          return execFileSync("git", ["-C", join(root, n), "config", "--get", `remote.${REMOTE}.url`], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          }).trim();
        } catch {
          return "";
        }
      }),
    ),
  ].filter(Boolean);
  if (urls.length === 1) return urls[0];
  if (urls.length > 1)
    throw new StoreError(
      `no repo in the machine config has an inbox store, and ${root} holds ${urls.length} clones (${urls.join(", ")}): set one inbox.repo`,
    );
  throw new StoreError(
    `no inbox store: no repo in the machine config has an inbox group, and ${root} holds no clone`,
  );
}

// ---- CLI ---------------------------------------------------------------------
//
//   node <tool>/backlog/inbox-store-write.ts <add|edit|move|remove|list> --project <name> …
//   node <tool>/backlog/inbox-store-write.ts projects [--no-fetch]
//
// `projects` prints storeProjectList's, one a line: the name `--project` takes, its
// config's name and its main checkout, tab-separated (the last two empty for a store
// file with no repo on this machine): the inbox session's prompt lists them, and
// `prd inbox` opens the session from home.ts's inbox keeper's checkout. `--no-fetch` reads the
// clone's last copy.
// The inbox commands (backlog/inbox-commands.ts) on the store file `<name>.md`, from
// any folder, inside a repo or not: it needs no project config. The store is
// findStoreRepo's. When a machine config repo's inbox file is that one, its config is
// the one read (the ids' form) and its backlog (backlog-home.ts: the store's copy
// with inbox.planning, else its main checkout's) joins the look-alikes;
// else the tool's own config is read and only the store's lines are compared.
// Arguments after the verb are `backlog inbox`'s; exit 3 on a look-alike, 1 on a refusal.
//
// backlog-home.ts imports this module, so its `main` runs unawaited at the last line: an
// awaited top-level call would wait on this module's own loading. backlog-home.ts is loaded
// by import() once the command runs (a static import here would close a cycle).

async function cli(argv: string[]): Promise<void> {
  // Loaded first, as the static import was: before RISA_CONFIG names a project's config.
  const { archiveText, backlogText } = await import("./backlog-home.ts");
  const [verb, ...rest] = argv;
  if (verb === "projects") {
    const bad = rest.find((a) => a !== "--no-fetch");
    if (bad) throw new StoreError(`${bad}: unknown option (projects [--no-fetch])`);
    for (const p of storeProjectList(findStoreRepo(), { fetch: !rest.includes("--no-fetch") }))
      console.log([p.project, p.name ?? "", p.main ?? ""].join("\t"));
    return;
  }
  const pos: string[] = [];
  const opts: Record<string, string | boolean | undefined> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const key = a.slice(2);
    if (key === "anyway") opts.anyway = true;
    else if (["project", "details", "to"].includes(key) && rest[i + 1] !== undefined) opts[key] = rest[++i];
    else
      throw new StoreError(
        `${a}: ${["project", "details", "to"].includes(key) ? "needs a value" : "unknown option"}`,
      );
  }
  const verbs = ["add", "edit", "move", "remove", "list"];
  if (!verbs.includes(verb) || typeof opts.project !== "string")
    throw new StoreError(
      `usage: inbox-store-write.ts <${verbs.join("|")}> --project <name> [arguments…] | projects [--no-fetch]`,
    );
  const file = `${opts.project}.md`;
  if (!NAME.test(file)) throw new StoreError(`${file}: not an inbox file (a name like risa.md)`);
  const repo = findStoreRepo();
  const project = storeProjects().find((p) => p.repo === repo && p.file === file) ?? null;
  // format.ts reads a project config as it loads: the project's own when it is here.
  if (project) process.env.RISA_CONFIG = project.configPath;
  const fmt = await import("./format.ts");
  const { storeInbox } = await import("./inbox-commands.ts");
  const { LookAlikeStop, lookAlikeLine } = await import("./inbox-edit.ts");
  /** The project's backlog and archive items, from where its backlog lives (backlog-home.ts). */
  const pool = () => {
    if (!project) return [];
    const items = (text: string | null) => (text === null ? [] : fmt.parse(text, { lenient: true }).items);
    return [
      ...items(backlogText(project.config, project.main)),
      ...items(archiveText(project.config, project.main)).map((i) => ({ ...i, archived: true })),
    ];
  };
  const by = process.env.BACKLOG_BY || userInfo().username || "unknown";
  try {
    for (const line of storeInbox(
      { store: storeFor(repo), file, by, pool },
      verb === "list" ? undefined : verb,
      pos,
      opts,
    ))
      console.log(line);
  } catch (e) {
    if (e instanceof LookAlikeStop) {
      console.error("inbox-store: this looks like what's already filed or in the inbox; nothing was added:");
      for (const m of e.matches) console.error(`  ${lookAlikeLine(m)}`);
      console.error("Rerun with --anyway to add it all the same.");
      process.exit(3);
    }
    if (e instanceof fmt.BacklogError) {
      console.error(`inbox-store: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

/** The store CLI on ARGV (run directly): a store or machine config fault prints and exits 1. */
export async function main(argv: string[]): Promise<void> {
  try {
    await cli(argv);
  } catch (e) {
    if (!(e instanceof StoreError || e instanceof MachineConfigError)) throw e;
    console.error(`inbox-store: ${e.message.replace(/\n/g, "; ")}`);
    process.exit(1);
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
