// Moving a project's backlog and archive off its trunk into its inbox store, the
// planning store (config.mjs's planningStore): `backlog to-store`, the user's one
// command for it, on the inbox move's model (backlog/inbox-move.mjs).
//
//   1. refuse without an `inbox` group, with `inbox.planning` already set (here or on
//      origin's trunk), when gh doesn't say the store repo is private, or when the
//      store already holds `<store>/backlog.md` or `<store>/backlog-archive.md`;
//   2. fetch the remote's trunk and push trunk's backlog-only commits first (the trunk
//      writer's rule), so origin's copies are the latest;
//   3. write origin's trunk copies of the backlog and archive into the store, one
//      commit (a missing archive stays missing);
//   4. one trunk commit, built on origin's tip and pushed without force, sets
//      `inbox.planning: true` in the config and removes both files. A refused push is
//      fetched and rebuilt, TRIES times (the store write again from the new tip's
//      copies, over what this move wrote there, never over anyone else's).
//
// It touches no working tree, index or HEAD: the pickup (dev-sync) is the caller's.
// Earlier trunk history stays as it is: the files' history is the trunk's log.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as amend from "./amend.mjs";
import * as fmt from "./format.mjs";
import { ghTarget } from "./inbox-move.mjs";
import { storeFor } from "./inbox-store.mjs";
import { pushBacklogAhead } from "./origin.mjs";
import { planningStore } from "../loops/config.mjs";
import { gh } from "../loops/host.mjs";

/** Pushes tried before the move gives up. */
export const TRIES = 5;
const GIT_TIMEOUT_MS = 120_000;

/**
 * @typedef {{
 *   main: string,              the main checkout
 *   gitDir: string,            its git dir, for the temporary index
 *   store: { repo: string, file: string } | null,   the inbox store (inboxStore), null: no group
 *   planning: boolean,         the loaded config sets inbox.planning
 *   name: string,              the project's name, which the temporary index carries
 *   remote: string, trunk: string,
 *   configRel: string,         the config file, relative to the main checkout (risa.json)
 *   backlogRel: string, archiveRel: string,
 *   by: string,
 *   backlogFiles: string[],
 *   withLock: <T>(fn: () => T) => T,
 *   env?: Record<string, string | undefined>,
 *   log?: (line: string) => void,
 * }} Move
 */

/**
 * The store files the backlog and archive go to: planningStore's, with the key set.
 * @param {{ repo: string, file: string }} store
 */
export const movedTo = (store) =>
  /** @type {{ repo: string, folder: string, backlog: string, archive: string }} */ (
    planningStore({ inbox: { repo: store.repo, file: store.file, planning: true } })
  );

/**
 * Move the project's trunk backlog and archive to its inbox store. Returns the lines
 * to print; a refusal throws a BacklogError, having written nothing.
 * @param {Move} o
 * @returns {string[]}
 */
export function moveBacklog(o) {
  const log = o.log ?? ((line) => console.error(line));
  if (!o.store)
    throw new fmt.BacklogError(
      `${o.configRel} has no inbox group: move the inbox to a store first (inbox to-repo <git url>); nothing was written`,
    );
  if (o.planning)
    throw new fmt.BacklogError(`${o.configRel} already sets inbox.planning: the backlog is in the store`);
  const { repo } = o.store;
  const to = movedTo(o.store);

  const git = (
    /** @type {string[]} */ args,
    /** @type {{ input?: string, env?: Record<string, string> }} */ x = {},
  ) =>
    execFileSync("git", ["-C", o.main, ...args], {
      encoding: "utf8",
      input: x.input,
      env: x.env ? { ...process.env, ...x.env } : process.env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    });
  const tryGit = (/** @type {string[]} */ args) => {
    try {
      return git(args).trim();
    } catch {
      return null;
    }
  };
  const show = (/** @type {string} */ rev, /** @type {string} */ rel) => {
    try {
      return git(["show", `${rev}:${rel}`]);
    } catch {
      return null;
    }
  };
  const dirty = tryGit(["status", "--porcelain", "--", o.configRel, o.backlogRel, o.archiveRel]);
  if (dirty)
    throw new fmt.BacklogError(
      `${o.configRel}, ${o.backlogRel} or ${o.archiveRel} has uncommitted changes in ${o.main}: commit or drop them first; nothing was written`,
    );

  const tracking = `refs/remotes/${o.remote}/${o.trunk}`;
  const fetch = () => {
    if (tryGit(["fetch", "--quiet", o.remote, o.trunk]) === null)
      throw new fmt.BacklogError(`couldn't fetch ${o.remote}/${o.trunk}; nothing was written`);
    const tip = tryGit(["rev-parse", "--verify", "--quiet", tracking]);
    if (!tip) throw new fmt.BacklogError(`${o.remote} has no ${o.trunk}; nothing was written`);
    return tip;
  };
  /** Origin's config at TIP, refused unless it has the group and not the key. */
  const originConfig = (/** @type {string} */ tip) => {
    const where = `${o.remote}/${o.trunk}'s ${o.configRel}`;
    const text = show(tip, o.configRel);
    if (text === null)
      throw new fmt.BacklogError(`${o.remote}/${o.trunk} has no ${o.configRel}; nothing was written`);
    /** @type {Record<string, any>} */
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new fmt.BacklogError(
        `${where} isn't JSON (${e instanceof Error ? e.message : e}); nothing was written`,
      );
    }
    if (!parsed.inbox)
      throw new fmt.BacklogError(
        `${where} has no inbox group: pull the inbox move first; nothing was written`,
      );
    if (parsed.inbox.planning === true)
      throw new fmt.BacklogError(`${where} already sets inbox.planning: the backlog is in the store`);
    return text;
  };
  originConfig(fetch());

  checkPrivate(repo);

  const store = storeFor(repo, { env: o.env ?? process.env });
  const held = () => [to.backlog, to.archive].filter((f) => store.read(f, { fetch: false }) !== null);
  /** @param {string[]} files */
  const holds = (files) =>
    new fmt.BacklogError(
      `the inbox store (${repo}) already holds ${files.join(" and ")}: nothing was written`,
    );
  // Best effort before anything is pushed; the store write checks its own tip again.
  try {
    store.read(to.backlog);
    const there = held();
    if (there.length) throw holds(there);
  } catch (e) {
    if (!(e instanceof Error && e.name === "StoreError")) throw e;
  }
  pushBacklogAhead({ ...o, log });

  const tmpIndex = join(o.gitDir, `${o.name}-backlog-move-index-${process.pid}`);
  /** What this move last wrote to the store: a later try may write over it, nothing else. */
  /** @type {Record<string, string | null> | null} */
  let wrote = null;
  /** @type {string | null} */
  let storeSha = null;
  try {
    for (let tries = 1; tries <= TRIES; tries++) {
      const tip = fetch();
      const configText = originConfig(tip);
      const backlogText = show(tip, o.backlogRel);
      if (backlogText === null)
        throw new fmt.BacklogError(`${o.remote}/${o.trunk} has no ${o.backlogRel}; nothing was written`);
      const archiveText = show(tip, o.archiveRel);

      let sha;
      try {
        sha = store.writeFiles(
          [to.backlog, to.archive],
          (texts) => {
            const there = [to.backlog, to.archive].filter(
              (f) => texts[f] !== null && texts[f] !== wrote?.[f],
            );
            if (there.length) throw holds(there);
            return { [to.backlog]: backlogText, [to.archive]: archiveText };
          },
          `backlog: move ${o.name}'s backlog and archive from ${o.trunk}\n\nBy: ${o.by}\n`,
          { log },
        );
      } catch (e) {
        if (e instanceof Error && e.name === "StoreError")
          throw new fmt.BacklogError(`${e.message}; ${o.configRel} is unchanged`);
        throw e;
      }
      if (sha) storeSha = sha;
      wrote = { [to.backlog]: backlogText, [to.archive]: archiveText };
      const archived = archiveText !== null;

      const env = { GIT_INDEX_FILE: tmpIndex };
      rmSync(tmpIndex, { force: true });
      git(["read-tree", tip], { env });
      const blob = git(["hash-object", "-w", "--stdin"], { input: withPlanning(configText) }).trim();
      git(["update-index", "--add", "--cacheinfo", `100644,${blob},${o.configRel}`], { env });
      git(["update-index", "--force-remove", o.backlogRel], { env });
      if (archived) git(["update-index", "--force-remove", o.archiveRel], { env });
      const tree = git(["write-tree"], { env }).trim();
      const commit = git(["commit-tree", tree, "-p", tip, "-F", "-"], {
        input: amend.writeMessage({
          tool: "to-store",
          ids: [],
          text: "backlog: move the backlog to the inbox store",
          lines: [`Store: ${repo}`, `By: ${o.by}`],
        }),
      }).trim();
      if (tryGit(["push", "--quiet", o.remote, `${commit}:refs/heads/${o.trunk}`]) !== null) {
        tryGit(["update-ref", tracking, commit]);
        const files = archived ? `${o.backlogRel} and ${o.archiveRel}` : o.backlogRel;
        const into = archived ? `${to.backlog} and ${to.archive}` : `${to.backlog} (no archive yet)`;
        return [
          storeSha
            ? `moved ${files} to ${repo} ${into} as ${storeSha.slice(0, 7)}`
            : `${repo} ${into} already ${archived ? "hold" : "holds"} origin's copies`,
          `${o.configRel} sets inbox.planning and ${files} ${archived ? "are" : "is"} gone, on ${o.remote}/${o.trunk} as ${commit.slice(0, 7)}`,
        ];
      }
      if (tries < TRIES) log(`${o.remote}/${o.trunk} moved; building the move on its new tip`);
    }
  } finally {
    rmSync(tmpIndex, { force: true });
  }
  throw new fmt.BacklogError(
    `${o.remote}/${o.trunk} refused ${TRIES} pushes (it kept moving, or the push fails): ${o.configRel} is unchanged and the backlog stays on ${o.trunk}; the store's copy stays (a rerun writes over it)`,
  );
}

/**
 * Refuses unless gh says REPO is private.
 * @param {string} repo
 */
export function checkPrivate(repo) {
  const view = gh(["repo", "view", ghTarget(repo), "--json", "visibility"]);
  if (!view.ok) throw new fmt.BacklogError(`gh can't find ${repo} (or isn't signed in); nothing was written`);
  let visibility = "";
  try {
    visibility = String(JSON.parse(view.out).visibility ?? "");
  } catch {
    // an answer gh never gives: not private
  }
  if (visibility.toUpperCase() !== "PRIVATE")
    throw new fmt.BacklogError(
      `${repo} is ${visibility.toLowerCase() || "not known to be private"}: the backlog's store must be a private repo; nothing was written`,
    );
}

const STR = String.raw`"(?:[^"\\]|\\.)*"`;

/**
 * The config's text with `"planning": true` in its `inbox` group (after the group's
 * last member, in its style; a `"planning": false` becomes true), the rest as written.
 * A text this can't edit cleanly is written again whole.
 * @param {string} text a config's JSON, with an `inbox` group
 */
export function withPlanning(text) {
  const want = JSON.parse(text);
  want.inbox = { ...want.inbox, planning: true };
  const open = /"inbox"\s*:\s*\{/.exec(text);
  if (open) {
    const start = open.index + open[0].length;
    // The group's closing brace: its members are strings, booleans and numbers.
    const end = new RegExp(String.raw`^(?:${STR}|[^"}])*`).exec(text.slice(start))?.[0].length;
    if (end !== undefined && text[start + end] === "}") {
      const group = text.slice(start, start + end);
      const set = group.replace(/("planning"\s*:\s*)false/, "$1true");
      let out = set;
      if (set === group) {
        const body = group.replace(/\s*$/, "");
        const tail = group.slice(body.length);
        const indent = /\n([ \t]*)[^\n]*$/.exec(body)?.[1];
        out =
          indent === undefined
            ? `${body}${body.trim() ? "," : ""} "planning": true${tail || " "}`
            : `${body},\n${indent}"planning": true${tail}`;
      }
      const edited = text.slice(0, start) + out + text.slice(start + end);
      try {
        if (JSON.stringify(JSON.parse(edited)) === JSON.stringify(want)) return edited;
      } catch {
        // written again whole, below
      }
    }
  }
  return `${JSON.stringify(want, null, 2)}\n`;
}
