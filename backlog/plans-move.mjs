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
// trunk tracks it and no busy branch holds it back (prefsHolds, RISA-1312): to the store's
// `<folder>/preferences.md` in the same store commit, out of the trunk in the same trunk
// commit, equal and different store copies as for a topic's kinds. A busy topic's branch
// (busyBranches) holds it back unless its tip's config pins Risa 0.5.4 or later (whose
// sessions read the store's copy) and its copy of the doc is the trunk's (else its next
// sync conflicts with or undoes the removal); another machine's running claim reads its
// branch from the remote, and holds it back when it isn't there. A replan row with no
// branch holds nothing. A held doc stays on the trunk, each holder named with why; the
// refusals of step 1 cover it too.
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
 * @typedef {import("../loops/fleet/fleet-claims.mjs").Claims} Claims
 * @typedef {import("./registry.mjs").Row} Row
 * @typedef {import("./plan-home.mjs").PlanKind} PlanKind
 * @typedef {{
 *   branch: string,            the branch's name (`prd/x`)
 *   remote: boolean,           read from the remote (another machine's claim), else the local branch
 *   why: string,               why the topic is on it (busyTopics' reason)
 *   optional: boolean,         a missing branch holds nothing (a replan row's)
 * }} BusyBranch
 * @typedef {{
 *   main: string,              the main checkout
 *   gitDir: string,            its git dir, for the temporary index
 *   store: { repo: string, folder: string } | null,   the planning store, null: no inbox group
 *   plansRel: string,          paths.plans, relative to the main checkout
 *   prefsRel?: string | null,  paths.preferences, relative to the main checkout; none: no doc moves
 *   configRel?: string,        the config file, for the no-group refusal (risa.json)
 *   remote: string, trunk: string,
 *   busy: Map<string, string>, the busy topics: topic → reason (busyTopics)
 *   busyBranches?: Map<string, BusyBranch[]>,   their branches (busyBranches), for the
 *                              preferences doc; none: every busy topic holds it back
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

/**
 * The branches the busy topics' sessions work on, for the preferences doc's rule
 * (prefsHolds): each busy topic (busyTopics' keys) → its branches: a worktree's branch
 * (local), another machine's running claim's PRD branch (read from the remote; MACHINE's
 * own claims have their worktrees), a replan row's PRD and plan branches where they exist
 * (local; with neither it tracks no file and holds nothing). Pure: reads no git.
 * @param {Parameters<typeof busyTopics>[0] & { machine?: string }} o
 * @returns {Map<string, BusyBranch[]>}
 */
export function busyBranches({ worktreeBranches, prefixes, claims, project, rows, machine }) {
  /** @type {Map<string, BusyBranch[]>} */
  const out = new Map();
  const add = (/** @type {string} */ topic, /** @type {BusyBranch} */ b) => {
    const list = out.get(topic) ?? [];
    if (!list.some((x) => x.branch === b.branch && x.remote === b.remote)) list.push(b);
    out.set(topic, list);
  };
  for (const ref of worktreeBranches) {
    const branch = ref.replace(/^refs\/heads\//, "");
    for (const prefix of [prefixes.prd, prefixes.plan]) {
      if (!prefix || !branch.startsWith(prefix)) continue;
      const topic = branch.slice(prefix.length);
      if (topic && !topic.includes("/"))
        add(topic, { branch, remote: false, why: `a worktree on ${branch}`, optional: false });
    }
  }
  for (const c of claims?.claims ?? [])
    if (c.project === project && c.state === "running" && c.machine !== machine)
      add(c.topic, {
        branch: `${prefixes.prd}${c.topic}`,
        remote: true,
        why: `running on ${c.machine}`,
        optional: false,
      });
  for (const row of rows)
    if (row.flags.includes("replan")) {
      if (!out.has(row.topic)) out.set(row.topic, []);
      for (const prefix of [prefixes.prd, prefixes.plan])
        if (prefix)
          add(row.topic, {
            branch: `${prefix}${row.topic}`,
            remote: false,
            why: "flagged replan",
            optional: true,
          });
    }
  for (const topic of busyTopics({ worktreeBranches, prefixes, claims, project, rows }).keys())
    if (!out.has(topic)) out.set(topic, []);
  return out;
}

/** The first release whose sessions read the preferences doc from the store. */
export const PREFS_STORE_RELEASE = "0.5.4";

/** V below MIN (x.y.z, a pre-release below its release); a non-version is below. @param {string} v @param {string} min */
const below = (v, min) => {
  const p = (/** @type {string} */ x) =>
    /^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(String(x).trim());
  const [a, b] = [p(v), p(min)];
  if (!a || !b) return true;
  for (let i = 1; i <= 3; i++) if (Number(a[i]) !== Number(b[i])) return Number(a[i]) < Number(b[i]);
  return !!a[4] && !b[4];
};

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
  const configRel = o.configRel ?? "risa.json";
  /**
   * What holds the preferences doc (the trunk's text PREFS) on the trunk: each busy
   * topic whose branch can't take its removal, named with which branch and why. Empty:
   * the doc goes. Fetches a remote claim's branch.
   * @param {string} prefs
   * @returns {string[]}
   */
  const prefsHolds = (prefs) => {
    /** @type {string[]} */
    const holds = [];
    for (const topic of [...o.busy.keys()].sort()) {
      const branches = o.busyBranches?.get(topic);
      if (!branches) {
        holds.push(`${topic} (${o.busy.get(topic)}; its branch still tracks it)`);
        continue;
      }
      /** @type {string[]} */
      const why = [];
      for (const b of branches) {
        let rev;
        if (b.remote) {
          const ref = `refs/remotes/${o.remote}/${b.branch}`;
          const got = tryGit(["fetch", "--quiet", o.remote, `+refs/heads/${b.branch}:${ref}`]);
          rev = got === null ? null : tryGit(["rev-parse", "--verify", "--quiet", ref]);
          if (!rev) {
            why.push(`${b.why}: ${b.branch} isn't on ${o.remote} to read`);
            continue;
          }
        } else {
          rev = tryGit(["rev-parse", "--verify", "--quiet", `refs/heads/${b.branch}`]);
          if (!rev) {
            if (!b.optional) why.push(`${b.why}: no branch ${b.branch} to read`);
            continue;
          }
        }
        const name = b.remote ? `${o.remote}/${b.branch}` : b.branch;
        /** @type {string[]} */
        const fails = [];
        const text = show(rev, configRel);
        // The release the branch runs: its pin, else (Risa's own repo, tool.self) its own
        // package.json's version (RISA-1408).
        let pin = null;
        let self = false;
        try {
          const raw = text === null ? null : JSON.parse(text);
          pin = raw && typeof raw === "object" && raw.risaVersion != null ? String(raw.risaVersion) : null;
          self = !!(raw && typeof raw === "object" && raw.tool?.self);
        } catch {
          // no pin to read: held below
        }
        let ran = pin === null ? null : `pins ${pin}`;
        let release = pin;
        if (release === null && self) {
          try {
            const pkg = JSON.parse(show(rev, "package.json") ?? "null");
            release = pkg && typeof pkg === "object" && pkg.version != null ? String(pkg.version) : null;
          } catch {
            // no version to read: held below
          }
          if (release !== null) ran = `runs ${release} by its package.json`;
        }
        if (release === null) fails.push(`pins no risaVersion in ${configRel}`);
        else if (below(release, PREFS_STORE_RELEASE))
          fails.push(`${ran}, before ${PREFS_STORE_RELEASE}, so its sessions read the trunk's copy`);
        const theirs = show(rev, /** @type {string} */ (prefsRel));
        if (theirs !== null && theirs !== prefs)
          fails.push(
            `its copy of the doc differs from ${o.remote}/${o.trunk}'s, so its next sync would conflict with or undo the removal`,
          );
        if (fails.length) why.push(`${name}: ${fails.join(" and ")}`);
      }
      if (why.length) holds.push(`${topic} (${why.join("; ")})`);
    }
    return holds;
  };
  return { log, git, tryGit, fetch, plansAt, prefsAt, prefsHolds, prefsRel, trunkPath, tracking, dir };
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
  const prefs = m.prefsAt(tip);
  const takesPrefs = prefs !== null && !m.prefsHolds(prefs).length;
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
      /** What holds the doc back (prefsHolds): it goes when the trunk tracks it and nothing does. */
      const holds = prefs === null ? [] : m.prefsHolds(prefs);
      const prefsGoes = prefs !== null && !holds.length;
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
      const moved = movedNow;
      const prefsMoves = /** @type {"moving" | "skipped" | null} */ (prefsLot) === "moving";

      const busyLines = busy.map(
        (t) => `left ${t}'s plans on ${o.trunk}: ${o.busy.get(t)}; a rerun moves them once it lands`,
      );
      if (prefs !== null && !prefsGoes)
        busyLines.push(
          `left the preferences doc ${prefsRel} on ${o.trunk}, held back by ${words(holds)}; a rerun moves it once no busy branch holds it`,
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
