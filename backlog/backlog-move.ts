// Moving a project's backlog and archive off its trunk into its inbox store, the
// planning store (config.ts's planningStore): `backlog to-store`, the user's one
// command for it, on the inbox move's model (backlog/inbox-move.ts).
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
import * as amend from "./amend.ts";
import * as fmt from "./format.ts";
import { ghTarget } from "./inbox-move.ts";
import { storeFor } from "../loops/store/private-store-write.ts";
import { pushBacklogAhead } from "./origin.ts";
import { planningStore } from "../loops/config/config.ts";
import { gh } from "../loops/config/host.ts";

/** Pushes tried before the move gives up. */
export const TRIES = 5;
const GIT_TIMEOUT_MS = 120_000;

interface Move {
  /** The main checkout. */
  main: string;
  /** Its git dir, for the temporary index. */
  gitDir: string;
  /** The inbox store (inboxStore), null: no group. */
  store: { repo: string; file: string } | null;
  /** The loaded config sets inbox.planning. */
  planning: boolean;
  /** The project's name, which the temporary index carries. */
  name: string;
  remote: string;
  trunk: string;
  /** The config file, relative to the main checkout (risa.json). */
  configRel: string;
  backlogRel: string;
  archiveRel: string;
  by: string;
  backlogFiles: string[];
  withLock: <T>(fn: () => T) => T;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

/** The store files the backlog and archive go to: planningStore's, with the key set. */
export const movedTo = (store: { repo: string; file: string }) =>
  planningStore({ inbox: { repo: store.repo, file: store.file, planning: true } }) as {
    repo: string;
    folder: string;
    backlog: string;
    archive: string;
  };

/**
 * Move the project's trunk backlog and archive to its inbox store. Returns the lines
 * to print; a refusal throws a BacklogError, having written nothing.
 */
export function moveBacklog(o: Move): string[] {
  const log = o.log ?? ((line: string) => console.error(line));
  if (!o.store)
    throw new fmt.BacklogError(
      `${o.configRel} has no inbox group: move the inbox to a store first (inbox to-repo <git url>); nothing was written`,
    );
  if (o.planning)
    throw new fmt.BacklogError(`${o.configRel} already sets inbox.planning: the backlog is in the store`);
  const { repo } = o.store;
  const to = movedTo(o.store);

  const git = (args: string[], x: { input?: string; env?: Record<string, string> } = {}): string =>
    execFileSync("git", ["-C", o.main, ...args], {
      encoding: "utf8",
      input: x.input,
      env: x.env ? { ...process.env, ...x.env } : process.env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    });
  const tryGit = (args: string[]) => {
    try {
      return git(args).trim();
    } catch {
      return null;
    }
  };
  const show = (rev: string, rel: string) => {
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
  const originConfig = (tip: string) => {
    const where = `${o.remote}/${o.trunk}'s ${o.configRel}`;
    const text = show(tip, o.configRel);
    if (text === null)
      throw new fmt.BacklogError(`${o.remote}/${o.trunk} has no ${o.configRel}; nothing was written`);
    let parsed: Record<string, any>;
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
  const holds = (files: string[]) =>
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
  let wrote: Record<string, string | null> | null = null;
  let storeSha: string | null = null;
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

/** Refuses unless gh says REPO is private. */
export function checkPrivate(repo: string) {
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

/** The index just past the JSON string that opens at I, or -1 when it never closes. */
function stringEnd(text: string, i: number) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === '"') return j + 1;
  }
  return -1;
}

/**
 * A group's members (the text inside its braces), split at each comma outside strings
 * and nested groups, as [from, to] ranges; null when it doesn't nest.
 */
function members(text: string): Array<[number, number]> | null {
  const out: Array<[number, number]> = [];
  let at = 0;
  let depth = 0;
  for (let j = 0; j < text.length; j++) {
    const c = text[j];
    if (c === '"') {
      j = stringEnd(text, j) - 1;
      if (j < 0) return null;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      if (--depth < 0) return null;
    } else if (c === "," && depth === 0) {
      out.push([at, j]);
      at = j + 1;
    }
  }
  if (depth !== 0) return null;
  out.push([at, text.length]);
  return out;
}

/**
 * The inside of the config's top-level `inbox` group (between its braces), found
 * outside strings and other groups: a `roles.inbox` before it is someone else's.
 */
function inboxGroup(text: string): { start: number; end: number } | null {
  const open = text.indexOf("{");
  if (open < 0) return null;
  let depth = 1;
  for (let j = open + 1; j < text.length; j++) {
    const c = text[j];
    if (c === '"') {
      const after = stringEnd(text, j);
      if (after < 0) return null;
      if (depth === 1 && text.slice(j, after) === '"inbox"') {
        const brace = /^\s*:\s*\{/.exec(text.slice(after));
        if (brace) {
          const start = after + brace[0].length;
          let inner = 1;
          for (let k = start; k < text.length; k++) {
            const d = text[k];
            if (d === '"') {
              k = stringEnd(text, k) - 1;
              if (k < 0) return null;
            } else if (d === "{" || d === "[") inner++;
            else if ((d === "}" || d === "]") && --inner === 0) return d === "}" ? { start, end: k } : null;
          }
          return null;
        }
      }
      j = after - 1;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return null;
}

/**
 * The config's text with `"planning": true` in its top-level `inbox` group (after the
 * group's last member, in its style; a `"planning": false` becomes true), the rest as
 * written, so a prettier-clean file stays clean. A text this can't edit cleanly is
 * written again whole. TEXT is a config's JSON, with an `inbox` group.
 */
export function withPlanning(text: string) {
  const want = JSON.parse(text);
  want.inbox = { ...want.inbox, planning: true };
  const at = inboxGroup(text);
  if (at) {
    const { start, end } = at;
    const group = text.slice(start, end);
    const off = members(group)?.find(([a, b]) => /^\s*"planning"\s*:\s*false\s*$/.test(group.slice(a, b)));
    let out;
    if (off) {
      const member = group.slice(off[0], off[1]).replace(/false(\s*)$/, "true$1");
      out = group.slice(0, off[0]) + member + group.slice(off[1]);
    } else {
      const body = group.replace(/\s*$/, "");
      const tail = group.slice(body.length);
      const indent = /\n([ \t]*)[^\n]*$/.exec(body)?.[1];
      out =
        indent === undefined
          ? `${body}${body.trim() ? "," : ""} "planning": true${tail || " "}`
          : `${body},\n${indent}"planning": true${tail}`;
    }
    const edited = text.slice(0, start) + out + text.slice(end);
    try {
      if (JSON.stringify(JSON.parse(edited)) === JSON.stringify(want)) return edited;
    } catch {
      // written again whole, below
    }
  }
  return `${JSON.stringify(want, null, 2)}\n`;
}
