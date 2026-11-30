// Moving a project's PRDs, plans and histories off its trunk into its planning store
// (config.mjs's planningStore): the second half of `backlog to-store`, on the backlog
// move's model (backlog/backlog-move.mjs).
//
//   1. refuse (checkPlans) without an `inbox` group, when gh doesn't say the store repo
//      is private, when origin's trunk can't be fetched, or when the main checkout has
//      uncommitted changes to a file the move would take, or trunk commits not on
//      origin touching one;
//   2. the topics: every `<paths.plans>/<topic>-<kind>.md` (prd, plan, history) in
//      origin's trunk tree, all of a topic's kinds together; a busy topic (busyTopics:
//      running or being planned) stays, named with its reason;
//   3. one store commit over every other topic's store paths (`<folder>/<topic>-<kind>.md`):
//      a topic whose every kind's store copy is missing, equal to the trunk's or what
//      this move wrote moves (only the missing ones are written); any other is
//      skipped, both copies kept, named with the copy the plan's home reads;
//   4. one trunk commit, built on origin's tip from a temporary index and pushed
//      without force, removes the moved topics' files. A refused push is fetched and
//      rebuilt, TRIES times, the store write again over only what this move wrote.
//
// The preferences doc (`paths.preferences`, prefs-home.mjs) goes with them when origin's
// trunk tracks it and no topic is busy (pre-move branches still track it): to the store's
// `<folder>/preferences.md` in the same store commit, out of the trunk in the same trunk
// commit, equal and different store copies as for a topic's kinds. A busy topic leaves
// it on the trunk, named with how to finish; the refusals of step 1 cover it too.
//
// Nothing is written over: a store copy is written only where the store holds none.
// It touches no working tree, index or HEAD: the pickup (dev-sync) is the caller's.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as amend from "./amend.mjs";
import { checkPrivate, TRIES } from "./backlog-move.mjs";
import * as fmt from "./format.mjs";
import { storeFor } from "./inbox-store.mjs";
import { PLAN_KINDS } from "./plan-home.mjs";
import { PREFS_FILE } from "./prefs-home.mjs";

const GIT_TIMEOUT_MS = 120_000;
const TOPIC_FILE = new RegExp(`^(.+)-(${PLAN_KINDS.join("|")})\\.md$`);

/**
 * @typedef {import("../loops/fleet-claims.mjs").Claims} Claims
 * @typedef {import("./registry.mjs").Row} Row
 * @typedef {import("./plan-home.mjs").PlanKind} PlanKind
 * @typedef {{
 *   main: string,              the main checkout
 *   gitDir: string,            its git dir, for the temporary index
 *   store: { repo: string, folder: string } | null,   the planning store, null: no inbox group
 *   plansRel: string,          paths.plans, relative to the main checkout
 *   prefsRel?: string | null,  paths.preferences, relative to the main checkout; none: no doc moves
 *   configRel?: string,        the config file, for the no-group refusal (risa.json)
 *   remote: string, trunk: string,
 *   busy: Map<string, string>, the busy topics: topic → reason (busyTopics)
 *   name: string,              the project's name
 *   by: string,
 *   env?: Record<string, string | undefined>,
 *   log?: (line: string) => void,
 * }} Move
 */

/**
 * The topics running or being planned, each with its reason: a worktree on the topic's
 * PRD or plan branch, a running fleet claim of this project's (any machine), a row
 * flagged `replan`. A landed claim, another project's claim and a branch with no
 * worktree name none. Pure: reads no git.
 * @param {{
 *   worktreeBranches: string[],                 the worktrees' branches (`prd/x` or `refs/heads/prd/x`)
 *   prefixes: { prd: string, plan: string },    the config's branches.prefixes
 *   claims: Claims | null,                      the store's fleet claims
 *   project: string,
 *   rows: Row[],                                the PRD registry's rows
 * }} o
 * @returns {Map<string, string>}
 */
export function busyTopics({ worktreeBranches, prefixes, claims, project, rows }) {
  /** @type {Map<string, string[]>} */
  const why = new Map();
  const add = (/** @type {string} */ topic, /** @type {string} */ reason) =>
    why.set(topic, [...(why.get(topic) ?? []), reason]);
  for (const ref of worktreeBranches) {
    const branch = ref.replace(/^refs\/heads\//, "");
    for (const prefix of [prefixes.prd, prefixes.plan]) {
      if (!prefix || !branch.startsWith(prefix)) continue;
      const topic = branch.slice(prefix.length);
      if (topic && !topic.includes("/")) add(topic, `a worktree on ${branch}`);
    }
  }
  for (const c of claims?.claims ?? [])
    if (c.project === project && c.state === "running") add(c.topic, `running on ${c.machine}`);
  for (const row of rows) if (row.flags.includes("replan")) add(row.topic, "flagged replan");
  return new Map([...why].map(([topic, reasons]) => [topic, [...new Set(reasons)].join(" and ")]));
}

/** A list in words: "a", "a and b", "a, b and c". @param {string[]} xs */
const words = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** @param {Move} o */
function mover(o) {
  const log = o.log ?? ((line) => console.error(line));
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
  const tracking = `refs/remotes/${o.remote}/${o.trunk}`;
  const fetch = () => {
    if (tryGit(["fetch", "--quiet", o.remote, o.trunk]) === null)
      throw new fmt.BacklogError(`couldn't fetch ${o.remote}/${o.trunk}; nothing was written`);
    const tip = tryGit(["rev-parse", "--verify", "--quiet", tracking]);
    if (!tip) throw new fmt.BacklogError(`${o.remote} has no ${o.trunk}; nothing was written`);
    return tip;
  };
  const dir = o.plansRel.replace(/\/+$/, "");
  /**
   * The plans folder at TIP: its topics (topic → kind → the trunk's text) and its
   * other entries' names.
   * @param {string} tip
   */
  const plansAt = (tip) => {
    const names = (tryGit(["ls-tree", "--name-only", tip, "--", `${dir}/`]) ?? "")
      .split("\n")
      .filter(Boolean)
      .map((p) => p.slice(dir.length + 1))
      .sort();
    /** @type {Map<string, Map<PlanKind, string>>} */
    const topics = new Map();
    /** @type {string[]} */
    const others = [];
    for (const name of names) {
      const m = TOPIC_FILE.exec(name);
      const text = m ? show(tip, `${dir}/${name}`) : null;
      if (!m || text === null) {
        others.push(name);
        continue;
      }
      const kinds = topics.get(m[1]) ?? new Map();
      kinds.set(/** @type {PlanKind} */ (m[2]), text);
      topics.set(m[1], kinds);
    }
    return { topics, others };
  };
  const trunkPath = (/** @type {string} */ topic, /** @type {PlanKind} */ kind) =>
    `${dir}/${topic}-${kind}.md`;
  const prefsRel = o.prefsRel ? o.prefsRel.replace(/^\.?\/+/, "") : null;
  /**
   * The preferences doc's text on TIP when the move takes it (origin's trunk tracks
   * it), else null.
   * @param {string} tip
   */
  const prefsAt = (tip) => (prefsRel ? show(tip, prefsRel) : null);
  return { log, git, tryGit, fetch, plansAt, prefsAt, prefsRel, trunkPath, tracking, dir };
}

/**
 * The move's refusals, writing nothing. Returns origin's trunk tip it fetched.
 * @param {Move} o
 * @returns {{ tip: string }}
 */
export function checkPlans(o) {
  if (!o.store)
    throw new fmt.BacklogError(
      `${o.configRel ?? "the config"} has no inbox group: move the inbox to a store first (inbox to-repo <git url>); nothing was written`,
    );
  checkPrivate(o.store.repo);
  const m = mover(o);
  const tip = m.fetch();
  const { topics } = m.plansAt(tip);
  const files = [...topics]
    .filter(([topic]) => !o.busy.has(topic))
    .flatMap(([topic, kinds]) => [...kinds.keys()].map((kind) => m.trunkPath(topic, kind)));
  const takesPrefs = !!m.prefsRel && !o.busy.size && m.prefsAt(tip) !== null;
  if (takesPrefs) files.push(/** @type {string} */ (m.prefsRel));
  if (!files.length) return { tip };
  let status = "";
  try {
    status = m.git(["status", "--porcelain", "--", ...files]);
  } catch {
    // no status to read: the commits' check below still runs
  }
  const dirty = dirtyFiles(status);
  if (dirty.length)
    throw new fmt.BacklogError(
      `${words(dirty)} ${dirty.length > 1 ? "have" : "has"} uncommitted changes in ${o.main}: commit and push them, or drop them, first; nothing was written`,
    );
  const local = `refs/heads/${o.trunk}`;
  if (m.tryGit(["rev-parse", "--verify", "--quiet", local])) {
    const ahead = m.tryGit(["rev-list", local, "--not", m.tracking, "--", ...files]);
    if (ahead)
      throw new fmt.BacklogError(
        `${o.trunk} has commits not on ${o.remote}/${o.trunk} touching the ${takesPrefs ? "plans or preferences doc" : "plans"} the move would take (${ahead
          .split("\n")
          .map((s) => s.slice(0, 7))
          .join(", ")}): push them first; nothing was written`,
      );
  }
  return { tip };
}

/** The paths in `git status --porcelain` output. @param {string} out */
const dirtyFiles = (out) =>
  out
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^.* -> /, ""));

/**
 * Move the trunk's PRDs, plans and histories of every topic not busy to the planning
 * store. Returns the lines to print; a refusal throws a BacklogError, having written
 * nothing.
 * @param {Move} o
 * @returns {string[]}
 */
export function movePlans(o) {
  checkPlans(o);
  const store = /** @type {{ repo: string, folder: string }} */ (o.store);
  const m = mover(o);
  const where = `${o.remote}/${o.trunk}`;
  const storePath = (/** @type {string} */ topic, /** @type {PlanKind} */ kind) =>
    `${store.folder}/${topic}-${kind}.md`;
  const prefsStore = `${store.folder}/${PREFS_FILE}`;
  const clone = storeFor(store.repo, { env: o.env ?? process.env });

  const tmpIndex = join(o.gitDir, `${o.name}-plans-move-index-${process.pid}`);
  /** What this move last wrote to the store: a later try may write over it, nothing else. */
  /** @type {Record<string, string>} */
  let wrote = {};
  /** @type {string | null} */
  let storeSha = null;
  /** @type {string[]} */
  let moved = [];
  /** What the last try's trunk commit would have moved, for the refusal. */
  let what = "";
  try {
    for (let tries = 1; tries <= TRIES; tries++) {
      const tip = m.fetch();
      const { topics, others: all } = m.plansAt(tip);
      const prefsRel = /** @type {string} */ (m.prefsRel);
      // The doc in the plans folder is the doc, not a leftover.
      const others = all.filter((name) => `${m.dir}/${name}` !== prefsRel);
      const busy = [...topics.keys()].filter((t) => o.busy.has(t));
      const candidates = [...topics.keys()].filter((t) => !o.busy.has(t));
      /** The trunk's doc, null when it tracks none. */
      const prefs = m.prefsAt(tip);
      /** The doc goes when the trunk tracks it and no topic is busy. */
      const prefsGoes = prefs !== null && !o.busy.size;
      const files = [
        ...candidates.flatMap((t) => PLAN_KINDS.map((k) => storePath(t, k))),
        ...(prefsGoes ? [prefsStore] : []),
      ];

      /** @type {string[]} */
      let movedNow = [];
      /** @type {{ topic: string, differ: PlanKind[], storeRead: boolean }[]} */
      let diverged = [];
      /** The doc's lot: moving (written or already there), skipped (the store's differs), or not taken. */
      /** @type {"moving" | "skipped" | null} */
      let prefsLot = null;
      /** @type {Record<string, string>} */
      let writing = {};
      if (files.length) {
        let sha;
        try {
          sha = clone.writeFiles(
            files,
            (texts) => {
              movedNow = [];
              diverged = [];
              prefsLot = null;
              writing = {};
              /** @type {Record<string, string>} */
              const out = {};
              /** Writes TEXT at F where the store holds none, or this move's older copy. */
              const put = (/** @type {string} */ f, /** @type {string} */ text) => {
                if (texts[f] === null || (texts[f] === wrote[f] && texts[f] !== text)) {
                  out[f] = text;
                  writing[f] = text;
                }
              };
              for (const topic of candidates) {
                const kinds = /** @type {Map<PlanKind, string>} */ (topics.get(topic));
                const differ = PLAN_KINDS.filter((k) => {
                  const there = texts[storePath(topic, k)];
                  const ours = wrote[storePath(topic, k)];
                  return there !== null && there !== (kinds.get(k) ?? null) && there !== ours;
                });
                if (differ.length) {
                  const has = (/** @type {PlanKind} */ k) => texts[storePath(topic, k)] !== null;
                  diverged.push({ topic, differ, storeRead: has("plan") || has("prd") });
                  continue;
                }
                movedNow.push(topic);
                for (const k of PLAN_KINDS) {
                  const text = kinds.get(k);
                  if (text !== undefined) put(storePath(topic, k), text);
                }
              }
              if (prefsGoes) {
                const there = texts[prefsStore];
                if (there !== null && there !== prefs && there !== wrote[prefsStore]) prefsLot = "skipped";
                else {
                  prefsLot = "moving";
                  put(prefsStore, /** @type {string} */ (prefs));
                }
              }
              return out;
            },
            () => {
              const what = [
                ...(movedNow.length ? [`plans of ${words(movedNow)}`] : []),
                ...(prefsLot === "moving" ? ["preferences doc"] : []),
              ];
              return `plans: move ${o.name}'s ${what.join(" and its ")} from ${o.trunk}\n\nBy: ${o.by}\n`;
            },
            { log: m.log },
          );
        } catch (e) {
          if (e instanceof Error && e.name === "StoreError")
            throw new fmt.BacklogError(`${e.message}; ${o.trunk} is unchanged`);
          throw e;
        }
        if (sha) {
          storeSha = sha;
          wrote = { ...wrote, ...writing };
        }
      }
      moved = movedNow;
      const prefsMoves = /** @type {"moving" | "skipped" | null} */ (prefsLot) === "moving";

      const busyLines = busy.map(
        (t) => `left ${t}'s plans on ${o.trunk}: ${o.busy.get(t)}; a rerun moves them once it lands`,
      );
      if (prefs !== null && !prefsGoes)
        busyLines.push(
          `left the preferences doc ${prefsRel} on ${o.trunk}: ${words([...o.busy.keys()].sort())} ${o.busy.size > 1 ? "are" : "is"} busy (their branches still track it); a rerun moves it once nothing is busy`,
        );
      const divergedLines = diverged.map(({ topic, differ, storeRead }) => {
        const pairs = words(differ.map((k) => storePath(topic, k)));
        const trunkFiles = words(differ.map((k) => m.trunkPath(topic, k)));
        return storeRead
          ? `skipped ${topic}: the store's ${pairs} ${differ.length > 1 ? "differ" : "differs"} from ${where}'s, both kept; the store's copy is read (it holds ${topic}'s plan or PRD): remove ${m.dir}/${topic}-*.md from ${o.trunk} to finish`
          : `skipped ${topic}: the store's ${pairs} ${differ.length > 1 ? "differ" : "differs"} from ${where}'s ${trunkFiles}, both kept; ${where}'s copy is read (the store holds no plan or PRD of ${topic}): remove ${pairs} from the store (${store.repo}) and rerun to finish`;
      });
      if (/** @type {"moving" | "skipped" | null} */ (prefsLot) === "skipped")
        divergedLines.push(
          `skipped the preferences doc: the store's ${prefsStore} differs from ${where}'s ${prefsRel}, both kept; the store's copy is read: remove ${prefsRel} from ${o.trunk} to finish, or remove ${prefsStore} from the store (${store.repo}) and rerun to move ${where}'s`,
        );
      const leftLines = others.length
        ? [`left in ${m.dir}/: ${words(others)} (no topic's prd, plan or history)`]
        : [];
      if (!moved.length && !prefsMoves)
        return [
          candidates.length || busy.length || prefs !== null
            ? `nothing moved from ${where}'s ${m.dir}/`
            : `nothing to move: ${where}'s ${m.dir}/ holds no topic's plans`,
          ...busyLines,
          ...divergedLines,
          ...leftLines,
        ];

      const env = { GIT_INDEX_FILE: tmpIndex };
      rmSync(tmpIndex, { force: true });
      m.git(["read-tree", tip], { env });
      const removed = [
        ...moved.flatMap((t) =>
          [.../** @type {Map<PlanKind, string>} */ (topics.get(t)).keys()].map((k) => m.trunkPath(t, k)),
        ),
        ...(prefsMoves ? [prefsRel] : []),
      ];
      for (const rel of removed) m.git(["update-index", "--force-remove", rel], { env });
      const tree = m.git(["write-tree"], { env }).trim();
      what = [
        ...(moved.length ? [`the plans of ${words(moved)}`] : []),
        ...(prefsMoves ? ["the preferences doc"] : []),
      ].join(" and ");
      const commit = m
        .git(["commit-tree", tree, "-p", tip, "-F", "-"], {
          input: amend.writeMessage({
            tool: "to-store",
            ids: [],
            text: `plans: move ${what} to the planning store`,
            lines: [`Store: ${store.repo}`, `By: ${o.by}`],
          }),
        })
        .trim();
      if (m.tryGit(["push", "--quiet", o.remote, `${commit}:refs/heads/${o.trunk}`]) !== null) {
        m.tryGit(["update-ref", m.tracking, commit]);
        const topicWrote = moved.some((t) => PLAN_KINDS.some((k) => storePath(t, k) in wrote));
        const plansLine = !moved.length
          ? []
          : [
              topicWrote && storeSha
                ? `moved the plans of ${words(moved)} to ${store.repo} ${store.folder}/ as ${storeSha.slice(0, 7)}`
                : `${store.repo} ${store.folder}/ already holds ${where}'s plans of ${words(moved)}`,
            ];
        const prefsLine = !prefsMoves
          ? []
          : [
              prefsStore in wrote && storeSha
                ? `moved the preferences doc ${prefsRel} to ${store.repo} ${prefsStore} as ${storeSha.slice(0, 7)}`
                : `${store.repo} ${prefsStore} already holds ${where}'s preferences doc ${prefsRel}`,
            ];
        return [
          ...plansLine,
          ...prefsLine,
          `${words(removed)} ${removed.length > 1 ? "are" : "is"} gone, on ${where} as ${commit.slice(0, 7)}`,
          ...busyLines,
          ...divergedLines,
          ...leftLines,
        ];
      }
      if (tries < TRIES) m.log(`${where} moved; building the move on its new tip`);
    }
  } finally {
    rmSync(tmpIndex, { force: true });
  }
  throw new fmt.BacklogError(
    `${where} refused ${TRIES} pushes (it kept moving, or the push fails): ${what} stay on ${o.trunk} and their store copies stay; a rerun finishes them`,
  );
}
