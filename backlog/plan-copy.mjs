// The pulled copy: a store topic's plan files (plan-home.mjs) as files in a worktree, so a
// session edits them as it edits a repo plan, and saves them back in one store commit.
//
// `pull` writes the store's copies into `<dir>/<paths.plans>/<topic>-<kind>.md`, adds those
// paths to the repo's `info/exclude` (once), and records the base: one line per kind,
// `<kind> <store blob or ->`, in the worktree's git dir (`risa-plans/<topic>.base`). A line may
// add a third field, the blob of the same text as Prettier formats it (`reformat`, which
// the check runs: loops/check-plan-format.mjs, RISA-1343): a copy that is either is
// saved. A local copy that differs from its base is unsaved: `pull` refuses over it, `status` names it,
// `save` writes it (one store commit, through the plan's home), refusing a file whose
// store copy is no longer its base, and records the new bases. A blob is git's id of the
// text (sha1 of `blob <length>\0<text>`), so no git runs in the store here.
//
// `pull --new` (`fresh`) starts a new store topic: one the store, the trunk and the
// worktree's HEAD all lack gets an all-"-" base and the excludes. A recorded base makes the
// worktree a store copy whatever the plan's home says, so `save` writes from it (the first
// save creates the store's files) and `status` reads it before the store holds anything.
// A store the plan's home can't read throws (a StoreError naming it): no "nothing to pull",
// and no new store topic started for one the store may already hold. A new standing fixes
// topic (`fixes-*`, no planning phase) gets its plan seeded with fixesPlan's skeleton, an
// unsaved copy that `save` writes (new.sh saves a prd worktree's at once; RISA-1233).
//
// `pull --keep` adopts the worktree's copies as edits over the store's: it records the
// store's blobs as the base, as a pull does, but leaves a local copy that differs from
// the store's in place (an unsaved edit, which `save` then writes) and writes the store's
// copy only where the worktree has none. It is how a worktree holding newer copies than
// the store's (a branch that tracked them before they moved; prd.sh's sync) saves them.
//
// The fallback for a copy reformatted outside the check (a hand-run Prettier, an older
// release's check), so with no formatted blob recorded: one that differs from its base or
// the store's copy only in formatting (the same through the worktree's Prettier) is no edit
// (RISA-1348): `status` says saved, `save` has nothing to write, `rm` goes on.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { planningStore } from "../loops/config.mjs";
import { BacklogError } from "./format.mjs";
import { PLAN_KINDS, planHome, planPath, planText, writePlans } from "./plan-home.mjs";
import { storeFor } from "./inbox-store.mjs";

/** @typedef {import("./plan-home.mjs").PlanKind} PlanKind */
/** @typedef {{ env?: Record<string, string | undefined>, log?: (line: string) => void }} Opts */
/** @typedef {Opts & { fresh?: boolean, keep?: boolean }} PullOpts */
/** What a command prints, and its exit code. @typedef {{ code: number, lines: string[] }} Result */

/** git's blob id of TEXT. @param {string} text */
const blob = (text) => {
  const body = Buffer.from(text, "utf8");
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body]))
    .digest("hex");
};
const git = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fileName = (/** @type {string} */ topic, /** @type {PlanKind} */ kind) => `${topic}-${kind}.md`;
/** The worktree's copy of the KIND file. */
const localPath = (config, dir, topic, kind) => join(dir, config.paths.plans, fileName(topic, kind));
const readLocal = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const basePath = (dir, topic) =>
  resolve(dir, git(dir, ["rev-parse", "--git-path", `risa-plans/${topic}.base`]));

/** The recorded base, kind to blob ("-": none), and `<kind>+` to the formatted copy's blob; null when the worktree never pulled the topic. */
function readBase(dir, topic) {
  const path = basePath(dir, topic);
  if (!existsSync(path)) return null;
  /** @type {Record<string, string>} */
  const base = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const [kind, id, formatted] = line.trim().split(/\s+/);
    if (kind && id) base[kind] = id;
    if (kind && formatted) base[`${kind}+`] = formatted;
  }
  return base;
}
function writeBase(dir, topic, /** @type {Record<string, string>} */ base) {
  const path = basePath(dir, topic);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    PLAN_KINDS.map(
      (kind) => `${kind} ${base[kind] ?? "-"}${base[`${kind}+`] ? ` ${base[`${kind}+`]}` : ""}\n`,
    ).join(""),
  );
}

/**
 * Adds the topic's paths to the repo's info/exclude, each once (no store read).
 * @param {Record<string, any>} config a valid config
 * @param {string} dir the worktree
 * @param {string} topic
 */
export function exclude(config, dir, topic) {
  const path = join(resolve(dir, git(dir, ["rev-parse", "--git-common-dir"])), "info", "exclude");
  const have = new Set((readLocal(path) ?? "").split("\n"));
  const lines = PLAN_KINDS.map((kind) => `/${config.paths.plans}/${fileName(topic, kind)}`).filter(
    (l) => !have.has(l),
  );
  if (!lines.length) return;
  mkdirSync(dirname(path), { recursive: true });
  const text = readLocal(path) ?? "";
  appendFileSync(path, `${text && !text.endsWith("\n") ? "\n" : ""}${lines.join("\n")}\n`);
}

/**
 * Prettier's CLI (the worktree's install, else Risa's own), or null when neither has it.
 * @param {string} dir the worktree
 */
function prettierBin(dir) {
  for (const from of [join(dir, "package.json"), import.meta.url]) {
    try {
      return createRequire(from).resolve("prettier/bin/prettier.cjs");
    } catch {
      /* not there: try the next */
    }
  }
  return null;
}

/** TEXT as Prettier writes it at PATH (its config and ignores), or null when it can't run. */
function formatted(/** @type {string} */ dir, /** @type {string} */ path, /** @type {string} */ text) {
  const bin = prettierBin(dir);
  if (!bin) return null;
  try {
    return execFileSync(process.execPath, [bin, "--stdin-filepath", path], {
      cwd: dir,
      input: text,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/**
 * Whether the local copy at PATH (TEXT) differs from its base, or from the store's copy,
 * only in formatting: the same once both are through Prettier, as a slice's format step
 * leaves a copy it rewrote (RISA-1348). The base's text is its blob in the store's clone;
 * the store's copy is read as STORE gives it (TEXTS when the caller has them). Anything
 * unreadable, or no Prettier, is no match: the copy stays an edit.
 */
function formatOnly(config, dir, topic, kind, path, text, base, { env, fetch, texts }) {
  const planning = planningStore(config);
  if (!planning) return false;
  /** @type {string[]} */
  const others = [];
  try {
    const store = storeFor(/** @type {{ repo: string }} */ (planning).repo, { env });
    const id = base[kind];
    if (id && id !== "-") {
      try {
        others.push(
          execFileSync("git", ["-C", store.dir, "cat-file", "blob", id], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            maxBuffer: 64 * 1024 * 1024,
          }),
        );
      } catch {
        /* not in the clone: the store's copy alone */
      }
    }
    const tip =
      texts && kind in texts
        ? texts[kind]
        : store.read(/** @type {string} */ (planPath(config, topic, kind)), { fetch });
    if (tip != null) others.push(tip);
  } catch {
    return false;
  }
  if (!others.length) return false;
  const mine = formatted(dir, path, text);
  return mine !== null && others.some((other) => formatted(dir, path, other) === mine);
}

/**
 * The kinds whose local copy differs from its base (a missing copy is no change), less
 * those that differ from the base or the store's copy only in formatting (formatOnly).
 * @param {{ env?: Record<string, string | undefined>, fetch?: boolean, texts?: Record<string, string | null> }} [opts]
 */
function unsaved(config, dir, topic, { env = process.env, fetch = true, texts } = {}) {
  const base = readBase(dir, topic) ?? {};
  return PLAN_KINDS.filter((kind) => {
    const path = localPath(config, dir, topic, kind);
    const text = readLocal(path);
    if (text === null) return false;
    const id = blob(text);
    // The check's own reformat records its blob (RISA-1343); Prettier's comparison is the fallback.
    return (
      id !== (base[kind] ?? "-") &&
      id !== base[`${kind}+`] &&
      !formatOnly(config, dir, topic, kind, path, text, base, { env, fetch, texts })
    );
  });
}

/**
 * Writes TEXT, the KIND copy as Prettier formats it, over the worktree's copy; a copy
 * that was saved stays saved (its base records TEXT's blob beside the store's), so the
 * format makes no unsaved edit (RISA-1348). An unsaved copy stays unsaved.
 * @param {Record<string, any>} config a config with paths.plans
 * @param {string} dir the worktree
 * @param {string} topic
 * @param {PlanKind} kind
 * @param {string} text
 */
export function reformat(config, dir, topic, kind, text) {
  const path = localPath(config, dir, topic, kind);
  const before = readLocal(path);
  writeFileSync(path, text);
  const base = readBase(dir, topic);
  if (!base || before === null) return;
  const was = blob(before);
  if (was !== (base[kind] ?? "-") && was !== base[`${kind}+`]) return;
  if (blob(text) === base[kind]) delete base[`${kind}+`];
  else base[`${kind}+`] = blob(text);
  writeBase(dir, topic, base);
}

/** Whether REF in DIR holds the topic's PRD or plan under paths.plans. */
const holds = (config, dir, ref, topic) =>
  ["prd", "plan"].some((kind) => {
    try {
      git(dir, ["cat-file", "-e", `${ref}:${config.paths.plans}/${fileName(topic, kind)}`]);
      return true;
    } catch {
      return false;
    }
  });

/** Whether the trunk (origin/<trunk>, else <trunk>, in the main checkout) or DIR's HEAD holds the topic's PRD or plan. */
function inRepo(config, dir, topic) {
  const main = dirname(resolve(dir, git(dir, ["rev-parse", "--git-common-dir"])));
  const trunk = config.branches.trunk;
  const ref = [`origin/${trunk}`, trunk].find((r) => {
    try {
      git(main, ["rev-parse", "--verify", "--quiet", `${r}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  });
  return (ref !== undefined && holds(config, main, ref, topic)) || holds(config, dir, "HEAD", topic);
}

/** Refuses when a local copy of the topic differs from its base (TEXTS: what the pull writes). */
function refuseUnsaved(config, dir, topic, /** @type {Record<string, string | null>} */ texts, env) {
  // A copy the same as the store's is no edit, pulled or not.
  const local = unsaved(config, dir, topic, { env, texts }).filter(
    (kind) => readLocal(localPath(config, dir, topic, kind)) !== texts[kind],
  );
  if (local.length)
    throw new BacklogError(
      `${topic}'s ${local.map((k) => fileName(topic, k)).join(", ")} ${local.length === 1 ? "differs" : "differ"} from the pull: save it (plans save ${topic}) or remove it first`,
    );
}

/** The topic's three store texts, read once (fetching). */
function storeTexts(config, topic, env) {
  const planning = /** @type {{ repo: string }} */ (planningStore(config));
  const store = storeFor(planning.repo, { env });
  /** @type {Record<string, string | null>} */
  const texts = {};
  for (const kind of PLAN_KINDS)
    texts[kind] = store.read(/** @type {string} */ (planPath(config, topic, kind)), { fetch: false });
  return texts;
}

/**
 * A standing fixes topic's plan skeleton (the one place it is written): its title, a
 * _Status_ with _From the user_, the landing mode and an empty slice table (header and
 * separator), and _How to run this plan_.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 */
export function fixesPlan(config, topic) {
  const merge = `Merge into \`${config.branches?.prefixes?.prd ?? "prd/"}${topic}\``;
  const cols = ["Slice", "Wave", "Item", "Model", "State", merge];
  return `# Plan: ${topic}

> A standing fix topic: no PRD, this plan is the whole spec. One slice per backlog item, appended at each wave boundary.

## Status

**From the user:** (none yet)

**Landing mode:** not set yet: ask before the first landing, and record it here.

| ${cols.join(" | ")} |
| ${cols.map((c) => "-".repeat(c.length)).join(" | ")} |

## How to run this plan

- **Slices:** one per triaged backlog item, appended after the last slice at each wave boundary, numbered on from \`status-trim ${topic} --next\`.
- **Gate:** each slice's check before its hand-off; the wave's check on the merged tip at landing.
- **Hot files:** a fix touching a running topic's hot files waits for a later wave.
- **Save the plan before a slice:** a slice reads the saved plan (\`plans save ${topic}\`).
`;
}

/**
 * The store's copies of a store topic's files into DIR's paths.plans, excluded from git,
 * with their bases recorded. Refuses over a local copy that differs from its base. With
 * FRESH and `inbox.planning`, a topic in neither the store nor the repo (the trunk, the
 * worktree's HEAD) becomes a new store topic: an all-"-" base and the excludes. With
 * KEEP, a local copy that differs from the store's stays, as an unsaved edit over it.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {string} dir the worktree
 * @param {PullOpts} [opts]
 * @returns {Result}
 */
export function pull(config, topic, dir, { env = process.env, fresh = false, keep = false } = {}) {
  if (planHome(config, topic, { env }) === "repo") {
    if (!fresh || !planningStore(config) || inRepo(config, dir, topic))
      return { code: 0, lines: [`nothing to pull: ${topic}'s plan is in the repo`] };
    refuseUnsaved(config, dir, topic, { prd: null, plan: null, history: null }, env);
    exclude(config, dir, topic);
    writeBase(dir, topic, {});
    if (!topic.startsWith("fixes-")) return { code: 0, lines: [`new store topic: ${topic}`] };
    const path = localPath(config, dir, topic, "plan");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, fixesPlan(config, topic));
    return {
      code: 0,
      lines: [`new store topic: ${topic} (a fixes plan skeleton, unsaved: plans save ${topic})`],
    };
  }
  const texts = storeTexts(config, topic, env);
  if (!keep) refuseUnsaved(config, dir, topic, texts, env);
  /** @type {Record<string, string>} */
  const base = {};
  const pulled = [];
  const kept = [];
  for (const kind of PLAN_KINDS) {
    const path = localPath(config, dir, topic, kind);
    const text = texts[kind];
    const mine = keep ? readLocal(path) : null;
    if (mine !== null && mine !== text) {
      base[kind] = text === null ? "-" : blob(text);
      kept.push(fileName(topic, kind));
      continue;
    }
    if (text === null) {
      rmSync(path, { force: true });
      base[kind] = "-";
      continue;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    base[kind] = blob(text);
    pulled.push(fileName(topic, kind));
  }
  exclude(config, dir, topic);
  writeBase(dir, topic, base);
  const into = join(dir, config.paths.plans);
  return {
    code: 0,
    lines: [
      `pulled ${pulled.join(", ") || "nothing"} into ${into}`,
      ...(kept.length ? [`kept ${kept.join(", ")} as unsaved edits (plans save ${topic})`] : []),
    ],
  };
}

/**
 * The local files that differ from their base, as one store commit; refuses when the
 * store's copy of one is no longer its base. Records the new bases.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {string} dir the worktree
 * @param {string | undefined} message the commit message
 * @param {Opts} [opts]
 * @returns {Result}
 */
export function save(config, topic, dir, message, { env = process.env, log } = {}) {
  const base = readBase(dir, topic);
  if (!base && planHome(config, topic, { env }) === "repo")
    throw new BacklogError(`${topic}'s plan is in the repo: commit it there`);
  if (!base) throw new BacklogError(`this worktree hasn't pulled ${topic}: plans pull ${topic} first`);
  const changed = unsaved(config, dir, topic, { env });
  if (!changed.length) return { code: 0, lines: [`nothing to save: ${topic}'s plan is saved`] };
  /** @type {Partial<Record<PlanKind, string>>} */
  const texts = {};
  for (const kind of changed)
    texts[kind] = /** @type {string} */ (readLocal(localPath(config, dir, topic, kind)));
  const files = changed.map((k) => fileName(topic, k)).join(", ");
  const sha = writePlans(
    config,
    topic,
    (tip) => {
      for (const kind of changed) {
        const now = tip[kind];
        if ((now === null ? "-" : blob(now)) !== base[kind])
          throw new BacklogError(
            `the store's ${fileName(topic, kind)} changed since the pull: pull again and redo`,
          );
      }
      return texts;
    },
    message || `docs(${topic}): save ${files}`,
    { env, ...(log ? { log } : {}) },
  );
  for (const kind of changed) {
    base[kind] = blob(/** @type {string} */ (texts[kind]));
    delete base[`${kind}+`];
  }
  writeBase(dir, topic, base);
  const planning = /** @type {{ repo: string }} */ (planningStore(config));
  return { code: 0, lines: [`saved ${files} to ${planning.repo}${sha ? ` as ${sha.slice(0, 7)}` : ""}`] };
}

/**
 * `saved`, `unsaved: <kinds>` (exit 1) or `in the repo` (no recorded base, a repo topic).
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {string} dir the worktree
 * @param {Opts & { fetch?: boolean }} [opts]
 * @returns {Result}
 */
export function status(config, topic, dir, { env = process.env, fetch = true } = {}) {
  if (!readBase(dir, topic) && planHome(config, topic, { env, fetch }) === "repo")
    return { code: 0, lines: ["in the repo"] };
  const changed = unsaved(config, dir, topic, { env, fetch });
  return changed.length
    ? { code: 1, lines: [`unsaved: ${changed.join(", ")}`] }
    : { code: 0, lines: ["saved"] };
}

/**
 * The topic's KIND text (planText at REF), exit 1 when missing.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {string} topic
 * @param {string} kind
 * @param {{ ref?: string, env?: Record<string, string | undefined> }} [opts]
 * @returns {Result & { text: string | null }}
 */
export function show(config, main, topic, kind, { ref, env = process.env } = {}) {
  if (!PLAN_KINDS.includes(/** @type {PlanKind} */ (kind)))
    throw new BacklogError(`"${kind ?? ""}" isn't a plan kind (${PLAN_KINDS.join(", ")})`);
  const text = planText(config, main, topic, /** @type {PlanKind} */ (kind), {
    env,
    ...(ref ? { ref } : {}),
  });
  return text === null
    ? { code: 1, lines: [`no ${fileName(topic, /** @type {PlanKind} */ (kind))}`], text }
    : { code: 0, lines: [], text };
}
