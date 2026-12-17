// ci-blame.mjs: part of `ci` (ci.mjs has the map). `ci blame`: a flake verdict's
// flaky tests placed by the branch's files, and a file or brake verdict split against a run on the trunk's tip (the config's
// branches.trunk; "dev" in names and JSON fields), the trunk's failures filed and
// their brake notices posted or withdrawn (the pure rules are blame.mjs). The gate
// shares splitAgainstDev.
import {
  blameExit,
  blameSlices,
  brakeNotice,
  clearsBrakeNotice,
  devFindings,
  devResultUsable,
  devRunPlan,
  devVerdictCovers,
  messageLine,
  missingModule,
  namedPaths,
  noticeKey,
  parseBrakeNotice,
  setupLine,
  splitFailures,
  starvedFailures,
  starvedLine,
  starvedRerunLine,
  verdictFailures,
} from "./blame.mjs";
import { keepsVerdict } from "../loops/check-plan.mjs";
import { backlogIds, branchKinds } from "../loops/config/config.ts";
import { narrowedCommit } from "./ci-commits.mjs";
import { DEFAULT_WAIT_MIN, EXIT } from "./ci-io.mjs";
import { checkLines } from "./filing.mjs";
import { jobCauses } from "./job-causes.mjs";
import {
  findLandedVerdict,
  findTrunkVerdict,
  findVerdict,
  listRuns,
  readVerdict,
  requestRun,
  unknown,
} from "./ci-runs.mjs";
import { ciTiers } from "./tier-data.mjs";

/**
 * @typedef {import("./ci-io.mjs").Io} Io
 * @typedef {import("./ci-io.mjs").Run} Run
 */

/** The config's trunk (branches.trunk), read when a command runs, never at import. */
export const trunkBranch = () => branchKinds().trunk;

/**
 * The files a diff (`git diff -U0`) added, and the lines it added.
 * @param {string} patch
 */
function addedInPatch(patch) {
  /** @type {string[]} */ const added = [];
  /** @type {string[]} */ const lines = [];
  let file = "";
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (header) file = header[1] ?? "";
    else if (line.startsWith("new file mode") && file) added.push(file);
    else if (line.startsWith("+") && !line.startsWith("+++")) lines.push(line.slice(1));
  }
  return { added, lines };
}

/**
 * The merges on a branch since the trunk, with the files each changed; with
 * `patches`, also the files each added and the lines it added (blameSlices reads
 * them for a missing module and for a path a failure names).
 */
function branchMerges(
  /** @type {Io} */ io,
  /** @type {string} */ devSha,
  /** @type {string} */ sha,
  patches = false,
) {
  const log = io.git(["log", "--merges", "--format=%H%x09%s", `${devSha}..${sha}`]);
  if (!log.ok || !log.out) return [];
  return log.out.split("\n").map((line) => {
    const [hash = "", subject = ""] = line.split("\t");
    const diff = io.git(["diff", "--name-only", `${hash}^1`, hash]);
    const files = diff.ok && diff.out ? diff.out.split("\n") : [];
    if (!patches) return { subject, files };
    const patch = io.git(["diff", "-U0", "--no-color", `${hash}^1`, hash]);
    return { subject, files, ...addedInPatch(patch.ok ? patch.out : "") };
  });
}

export const failureLabel = (/** @type {import("./blame.mjs").Failure} */ f) =>
  f.file ? `${f.file}${f.name ? `: ${f.name}` : ""}` : `${f.job} job`;

/** A failure's line, then its message indented beneath when the verdict kept one. */
export function logFailure(
  /** @type {Io} */ io,
  /** @type {string} */ line,
  /** @type {import("./blame.mjs").Failure} */ f,
) {
  io.log(line);
  const message = messageLine(f);
  if (message) io.log(`      ${message}`);
}

/** File the trunk's failures, post one notice per trunk brake, and withdraw the ones a pass cleared. */
function fileDevFailures(
  /** @type {Io} */ io,
  /** @type {import("./blame.mjs").Split} */ split,
  /** @type {{ branch: string, trunk: string, url?: string }} */ from,
) {
  /** @type {Map<string, string>} */ const ids = new Map();
  if (split.dev.length) {
    let findings = null;
    try {
      findings = devFindings(split.dev, from);
    } catch (e) {
      io.log(`warning: ${from.trunk}'s failures are not filed: ${e instanceof Error ? e.message : e}`);
    }
    const out = findings && (io.fileFindings?.(findings, false) ?? null);
    if (findings && !out) io.log(`warning: could not file ${from.trunk}'s failures in the backlog`);
    for (const f of out?.filed ?? []) ids.set(f.key, f.id);
    for (const line of checkLines(out)) io.log(line);
  }
  const board = io.board?.();
  if (!board) return ids;
  try {
    const live = board.list();
    const posted = new Set(live.map((n) => noticeKey(n.text, from.trunk)).filter(Boolean));
    for (const f of split.dev) {
      const id = ids.get(f.key);
      if (!f.brake || !id || posted.has(f.key)) continue;
      board.post(brakeNotice(id, f, from.trunk));
      posted.add(f.key);
    }
    const passed = new Set(split.branch.filter((f) => !f.absent).map((f) => f.key));
    for (const n of live) {
      const key = noticeKey(n.text, from.trunk);
      if (key && passed.has(key)) board.withdraw(n.id);
    }
  } catch (e) {
    io.log(`warning: the notice board: ${/** @type {Error} */ (e).message}`);
  }
  return ids;
}

/**
 * Withdraw the live trunk-brake notices a trunk run's verdict cleared (RISA-1113):
 * the notice's item has a commit (the backlog's `commit`) on the tip the verdict ran,
 * and the verdict ran the notice's job or file and passed it (blame.mjs's
 * clearsBrakeNotice). A failing board or backlog read warns and withdraws nothing.
 * `ci blame`, `ci gate`, `ci run` and `ci status` call it on each trunk verdict they read.
 * @param {Io} io
 * @param {any} verdict a run on the trunk's tip (a narrowed run's target is that tip)
 * @param {string} [trunk] the config's when not given
 * @returns {string[]} the notices withdrawn
 */
export const clearFixedNotices = (/** @type {Io} */ io, /** @type {any} */ verdict, trunk = trunkBranch()) =>
  sweepFixedNotices(io, verdict, trunk).gone;

/**
 * clearFixedNotices, saying too whether the sweep read what it needed (RISA-1157):
 * `swept` is true when the board was read and, with a live trunk-brake notice, the
 * backlog too, so the sweep is done for that verdict; false leaves it to retry.
 * @param {Io} io
 * @param {any} verdict
 * @param {string} [trunk]
 * @returns {{ gone: string[], swept: boolean }}
 */
export function sweepFixedNotices(io, verdict, trunk = trunkBranch()) {
  /** @type {string[]} */ const gone = [];
  const board = verdict && io.backlogItems ? io.board?.() : undefined;
  if (!board || !io.backlogItems) return { gone, swept: false };
  try {
    const live = board.list().filter((n) => parseBrakeNotice(n.text, trunk));
    if (!live.length) return { gone, swept: true };
    const items = io.backlogItems();
    if (!items) {
      io.log(`warning: could not read the backlog, so no ${trunk} brake notice is cleared`);
      return { gone, swept: false };
    }
    const commits = new Map(items.map((i) => [backlogIds().normalize(i.id), i.commit]));
    const onTip = (/** @type {string} */ commit, /** @type {string} */ tip) =>
      io.git(["merge-base", "--is-ancestor", `${commit}^{commit}`, `${tip}^{commit}`]).ok;
    for (const n of live) {
      const commit = commits.get(/** @type {{ id: string }} */ (parseBrakeNotice(n.text, trunk)).id);
      if (!clearsBrakeNotice(n, { commit, verdict, onTip, trunk })) continue;
      board.withdraw(n.id);
      gone.push(n.id);
      io.log(`withdrew "${n.text}": its fix is on ${trunk} and passes there`);
    }
  } catch (e) {
    io.log(`warning: the notice board: ${/** @type {Error} */ (e).message}`);
    return { gone, swept: false };
  }
  return { gone, swept: true };
}

/**
 * Split a found file or brake verdict against a run on the trunk's tip, and file
 * the trunk's failures. A string is why it couldn't. TRUNK is the config's, read
 * once by the command (default: trunkBranch()). `onTrunk` hears the trunk's tip
 * once it is read, before any run (blame prints its header there). It says what
 * it runs on the trunk and how long it may wait before the wait, and when the run
 * ends (RISA-1365); a verdict the trunk already has for its tip that covers the
 * planned run (devVerdictCovers) is read instead of starting one, or, with none
 * there, a finished narrowed run of the tip's that ran the planned files (the gate's,
 * RISA-3358), or one behind the tip past only commits that keep a verdict
 * (trunkVerdict, RISA-1438). `onRun` hears the failures just before a run is requested, so they
 * can be named before the wait.
 * @param {{ branch: string, verdict: any, run: Run | null, waitMin: number | null, trunk?: string, onTrunk?: (devSha: string) => void, onRun?: (failures: ReturnType<typeof verdictFailures>) => void }} request
 * @param {Io} io
 */
export async function splitAgainstDev(
  { branch, verdict, run, waitMin, trunk = trunkBranch(), onTrunk, onRun },
  io,
) {
  if (!io.git(["fetch", "--quiet", "origin", trunk]).ok) return `could not fetch ${trunk}`;
  const devSha = io.git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${trunk}^{commit}`]).out;
  if (!devSha) return `no origin/${trunk}`;
  onTrunk?.(devSha);

  const causes = causesOf(io, verdict, run?.databaseId);
  const failures = verdictFailures(verdict, causes);
  const { run: plan, absent } = devRunPlan(
    failures,
    (file) => io.git(["cat-file", "-e", `${devSha}:${file}`]).ok,
  );
  const at = `${trunk} ${devSha.slice(0, 8)}`;
  /** @type {any} */ let dev = null;
  /** @type {any} */ let ran = null;
  /** @type {import("./job-causes.mjs").JobCause[]} */ let devCauses = [];
  let readAt = devSha;
  if (!plan && absent.length) io.log(`  no run on ${at}: no failing test file is there`);
  if (plan) {
    const onVerdict = (/** @type {any} */ v) => {
      dev = v;
      ran = v;
    };
    const own = trunkVerdict(io, { devSha, trunk, plan });
    if (own?.verdict) {
      onVerdict(own.verdict);
      readAt = own.sha;
      const what = own.verdict.narrowed
        ? `narrowed ${own.verdict.kind} ${own.verdict.tier} verdict (run ${own.run?.databaseId})`
        : `${own.verdict.kind} ${own.verdict.ranTier ?? own.verdict.tier} verdict`;
      io.log(
        own.sha === devSha
          ? `  ${at} already has a ${what}: no run`
          : `  ${at} has none; reading ${trunk} ${own.sha.slice(0, 8)}'s ${what} (${own.landed ? "a landing merge's branch tip, same tree" : "only docs, tooling or CI lists since"}): no run`,
      );
    } else {
      onRun?.(failures);
      const what = plan.whole
        ? `the whole ${plan.tier} tier`
        : `${plan.files.length} failing test ${plan.files.length === 1 ? "file" : "files"} (${plan.tier})`;
      const wait = waitMin === null ? "not waiting for it" : `waiting up to ${waitMin} min`;
      io.log(`  running ${what} on ${at} to compare, ${wait}`);
      const started = io.now();
      if (plan.whole)
        await requestRun({ tier: plan.tier, branch: trunk, sha: devSha, waitMin, onVerdict }, io);
      else {
        const narrowed = narrowedCommit({ tier: plan.tier, sha: devSha, files: plan.files }, io);
        await requestRun(
          {
            tier: plan.tier,
            branch: `${trunk}-narrowed-${narrowed.slice(0, 8)}`,
            sha: narrowed,
            waitMin,
            onVerdict,
          },
          io,
        );
      }
      const took = Math.round((io.now() - started) / 1000);
      io.log(
        `  ${trunk}'s run ended after ${Math.floor(took / 60)}m${String(took % 60).padStart(2, "0")}s: ${dev ? dev.kind : "no verdict"}`,
      );
    }
    devCauses = causesOf(io, dev, dev?.runId);
    if (!devResultUsable(dev, readAt, plan, devCauses)) dev = null;
  }

  // What the branch changed: a test passing on the trunk's one run in a file outside
  // it is unknown, not the branch's (RISA-1851). A failed read places as before.
  const diff = dev ? io.git(["diff", "--name-only", `${devSha}...${verdict.commit}`]) : null;
  const touched = diff?.ok ? new Set(diff.out ? diff.out.split("\n") : []) : undefined;
  const split = splitFailures(failures, dev, absent, devCauses, touched);
  const from = { branch, trunk, ...(run?.url ? { url: run.url } : {}) };
  const ids = fileDevFailures(io, split, from);
  if (ran) clearFixedNotices(io, ran, trunk);
  return {
    devSha,
    failures,
    split,
    ids,
    code: blameExit(split, failures.partial, failures.setup),
    runId: run?.databaseId ?? verdict.runId,
    // The trunk comparison split against, when one was usable (RISA-3845).
    trunkRunId: dev ? (dev.runId ?? null) : null,
  };
}

/**
 * Why a verdict's unnamed jobs failed (job-causes.mjs), read from its run only when
 * it has any (RISA-1624).
 * @param {Io} io
 * @param {any} v
 * @param {number | string | undefined} runId
 * @returns {import("./job-causes.mjs").JobCause[]}
 */
function causesOf(io, v, runId) {
  /** @type {string[]} */ const jobs = v?.failed?.unnamedJobs ?? [];
  return jobs.length && runId !== undefined && runId !== null ? jobCauses(io, runId, jobs) : [];
}

/** How many first-parent commits blame looks back for a verdict behind the tip. */
const BLAME_WALK = 20;

/**
 * The trunk's verdict that covers a planned run (devVerdictCovers): its tip's own
 * (a landing merge with none reads its landed branch tip's, findLandedVerdict,
 * RISA-3627), else a finished narrowed run of the tip's that ran the plan's files (narrowedOnTip:
 * the one the gate just ran, RISA-3358), else the newest behind it past only commits
 * that keep a verdict (verdictBehind, RISA-1438), with the commit it is for. Null
 * when GitHub can't be read; a null verdict when none covers the run.
 * @param {Io} io
 * @param {{ devSha: string, trunk: string, plan: { tier?: string, files: string[], whole: boolean } }} at
 * @returns {{ sha: string, verdict: any, run: Run | null, landed?: boolean } | null}
 */
function trunkVerdict(io, { devSha, trunk, plan }) {
  /** @returns {{ verdict: any, run: Run | null, sha?: string, landed?: boolean } | null} */
  const find = (/** @type {string} */ sha) => {
    const own = findTrunkVerdict({ sha, trunk, accept: (v) => devVerdictCovers(v, sha, plan) }, io);
    if (!own || own.verdict) return own;
    const found = findLandedVerdict({ sha, accept: (v, landed) => devVerdictCovers(v, landed, plan) }, io);
    return found && { ...found, landed: !!found.verdict };
  };
  const own = find(devSha);
  if (!own || own.verdict) return own && { sha: devSha, ...own };
  const narrowed = narrowedOnTip(io, { devSha, trunk, plan });
  if (narrowed) return { sha: devSha, ...narrowed };
  return verdictBehind(io, devSha, find);
}

/**
 * The newest finished narrowed run on the trunk's tip that covers a planned run
 * (devResultUsable: its target is the tip and it ran every planned file), and its
 * run, or null (RISA-3358). Such a run sits on its own ref (`<trunk>-narrowed-<sha8>`
 * of the plan's tier) on a throwaway commit, so it is found among the repo's recent
 * runs, never by the tip's sha. A run still going is not waited on here.
 * @param {Io} io
 * @param {{ devSha: string, trunk: string, plan: { tier?: string, files: string[], whole: boolean } }} at
 * @returns {{ verdict: any, run: Run } | null}
 */
function narrowedOnTip(io, { devSha, trunk, plan }) {
  if (plan.whole || !plan.tier) return null;
  const prefix = ciTiers().ciRefName(plan.tier, `${trunk}-narrowed-`);
  const ours = (listRuns(io, []) ?? [])
    .filter((r) => {
      const ref = r.headBranch ?? "";
      return (
        r.status === "completed" && ref.startsWith(prefix) && /^[0-9a-f]{8}$/.test(ref.slice(prefix.length))
      );
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const r of ours) {
    const verdict = readVerdict(io, r.databaseId, undefined);
    if (verdict?.narrowed && devResultUsable(verdict, devSha, plan)) return { verdict, run: r };
  }
  return null;
}

/**
 * The newest verdict behind a tip that has none (RISA-1378): back along the first
 * parent, past only commits whose own files keep a verdict (keepsVerdict: docs,
 * tooling or CI's lists), as the gate's walk does without its syncs. Null when
 * GitHub can't be read; a null verdict when none is found. `find` reads a
 * commit's verdict (default: findVerdict's, a branch's run).
 * @param {Io} io
 * @param {string} tip
 * @param {(sha: string) => { verdict: any, run: Run | null, sha?: string } | null} [find]
 * @returns {{ sha: string, verdict: any, run: Run | null } | null}
 */
function verdictBehind(io, tip, find = (sha) => findVerdict({ sha }, io)) {
  const none = { sha: tip, verdict: null, run: null };
  const log = io.git(["rev-list", "--first-parent", `--max-count=${BLAME_WALK}`, tip]);
  if (!log.ok || !log.out) return none;
  const commits = log.out.split("\n");
  for (let i = 1; i < commits.length; i++) {
    const after = /** @type {string} */ (commits[i - 1]);
    const diff = io.git(["diff", "--name-only", "--no-renames", `${after}^1`, after]);
    if (!diff.ok || !keepsVerdict(diff.out ? diff.out.split("\n") : [])) return none;
    const sha = /** @type {string} */ (commits[i]);
    const found = find(sha);
    if (found === null) return null;
    if (found.verdict) return { sha, ...found };
  }
  return none;
}

/** The slices blameSlices names, as a failure line's note. */
const slicesNote = (/** @type {{ slices: number[], why: string | null }} */ { slices: near, why }) =>
  why
    ? ` (${near.length > 1 ? "slices" : "slice"} ${near.join(", ")}: ${why})`
    : near.length
      ? ` (slices ${near.join(", ")})`
      : "";

/**
 * A flake verdict's blame (RISA-1566): each flaky test, which passed on its rerun,
 * is the branch's when the branch changed its file against the trunk (named with
 * the slices whose merges changed that file), else the trunk's. Nothing runs on the
 * trunk and nothing is filed (`ci file` files flakes). Exit 2 when some flake is the
 * branch's (the gate refuses those), 0 when all are the trunk's, 5 when it can't tell.
 * @param {{ branch: string, sha: string, verdict: any, json: boolean }} request
 * @param {Io} io
 * @param {Io} realLog
 */
function blameFlakes({ branch, sha, verdict, json }, io, realLog) {
  const trunk = trunkBranch();
  /** @type {import("./blame.mjs").Failure[]} */ const flaky = verdict.flaky ?? [];
  if (!flaky.length) return unknown(realLog, "the flake verdict names no flaky test");
  if (!io.git(["fetch", "--quiet", "origin", trunk]).ok) return unknown(realLog, `could not fetch ${trunk}`);
  const devSha = io.git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${trunk}^{commit}`]).out;
  if (!devSha) return unknown(realLog, `no origin/${trunk}`);
  const diff = io.git(["diff", "--name-only", `${devSha}...${sha}`]);
  if (!diff.ok) return unknown(realLog, `could not read what ${branch} changed against ${trunk}`);
  const touched = new Set(diff.out ? diff.out.split("\n") : []);
  const ownsAny = flaky.some((f) => f.file && touched.has(f.file));
  const merges = ownsAny ? branchMerges(io, devSha, sha) : [];
  const flakes = flaky.map((f) => {
    const owner = f.file && touched.has(f.file) ? "branch" : "trunk";
    /** @type {Set<number>} */ const near = new Set();
    for (const m of owner === "branch" ? merges : []) {
      const n = /\(slice (\d+)/.exec(m.subject)?.[1];
      if (n && m.files.includes(/** @type {string} */ (f.file))) near.add(Number(n));
    }
    return { ...f, owner, slices: [...near].sort((a, b) => a - b) };
  });
  if (json) realLog.log(JSON.stringify({ branch, commit: sha, dev: devSha, kind: "flake", flakes }));
  else {
    io.log(`blame: ${branch} at ${sha.slice(0, 8)} against ${trunk} ${devSha.slice(0, 8)}: a flake verdict`);
    for (const f of flakes)
      logFailure(
        io,
        `  ${f.owner === "branch" ? "the branch's" : `${trunk}'s`} flake (passed on rerun): ${failureLabel(f)}${slicesNote({ slices: f.slices, why: null })}`,
        f,
      );
  }
  return ownsAny ? 2 : 0;
}

/**
 * `ci blame`: split the latest file or brake verdict against the trunk's tip, or,
 * with none on the tip, the verdict behind only docs, tooling or CI lists. A flake
 * verdict's flaky tests go to the branch or the trunk by its files (blameFlakes).
 * @param {{ branch: string, sha: string, json?: boolean, waitMin?: number }} request
 * @param {Io} realLog
 */
export async function blame({ branch, sha: tip, json = false, waitMin = DEFAULT_WAIT_MIN }, realLog) {
  const io = json ? { ...realLog, log: () => {} } : realLog;
  let found = findVerdict({ sha: tip }, io);
  let sha = tip;
  if (found && !found.verdict) {
    const behind = verdictBehind(io, tip);
    if (behind?.verdict) {
      sha = behind.sha;
      io.log(
        `blame: no verdict on ${tip.slice(0, 8)}; reading ${sha.slice(0, 8)}'s (only docs, tooling or CI lists since)`,
      );
    }
    found = behind && { verdict: behind.verdict, run: behind.run };
  }
  if (found === null) return unknown(realLog, "GitHub can't be reached");
  const { verdict, run } = found;
  if (!verdict) return unknown(realLog, `no verdict for ${tip.slice(0, 8)}`);
  if (verdict.kind === "flake") return blameFlakes({ branch, sha, verdict, json }, io, realLog);
  if (verdict.kind !== "file" && verdict.kind !== "brake")
    return unknown(realLog, `blame reads a file, brake or flake verdict; this one is ${verdict.kind}`);
  const trunk = trunkBranch();
  /** The branch's merges since the trunk, read once (with patches when any read needs them). */
  /** @type {{ patches: boolean, merges: ReturnType<typeof branchMerges> } | null} */ let read = null;
  const mergesSince = (/** @type {string} */ devSha, /** @type {boolean} */ patches) => {
    if (!read || (patches && !read.patches))
      read = { patches, merges: branchMerges(io, devSha, sha, patches) };
    return read.merges;
  };
  let trunkSha = "";
  const onTrunk = (/** @type {string} */ devSha) => {
    trunkSha = devSha;
    io.log(`blame: ${branch} at ${sha.slice(0, 8)} against ${trunk} ${devSha.slice(0, 8)}`);
  };
  // Before a trunk run's wait, name each failure and the slices it points at (RISA-1438).
  const onRun = (/** @type {ReturnType<typeof verdictFailures>} */ failures) => {
    const pending = splitFailures(failures, null, []).unknown;
    const merges = mergesSince(
      trunkSha,
      pending.some((f) => missingModule(f) || namedPaths(f).length),
    );
    for (const f of pending)
      logFailure(
        io,
        `  not yet compared with ${trunk}: ${failureLabel(f)}${slicesNote(blameSlices(merges, f))}`,
        f,
      );
  };
  const result = await splitAgainstDev(
    { branch, verdict, run, waitMin, trunk, onTrunk, ...(json ? {} : { onRun }) },
    io,
  );
  if (typeof result === "string") return unknown(realLog, result);
  const { devSha, failures, split, ids, code } = result;
  const merges = split.branch.length
    ? mergesSince(
        devSha,
        split.branch.some((f) => missingModule(f) || namedPaths(f).length),
      )
    : [];
  const slices = (/** @type {import("./blame.mjs").Placed} */ f) => blameSlices(merges, f);
  // A timeout in a shard that ran starved is the runner's, not unknown (RISA-4240); with
  // nothing else unplaced, the run is infra: rerun its failed jobs.
  const { starved, rest } = starvedFailures(verdict, split.unknown);
  const exit =
    starved.length && !split.branch.length && !rest.length && !failures.partial ? EXIT.infra : code;

  if (json)
    realLog.log(
      JSON.stringify({
        branch,
        commit: sha,
        dev: devSha,
        partial: failures.partial,
        setup: failures.setup,
        devFailures: split.dev.map((f) => ({ ...f, item: ids.get(f.key) ?? null })),
        branchFailures: split.branch.map((f) => {
          const { slices: near, why } = slices(f);
          return { ...f, slices: near, ...(why ? { slicesWhy: why } : {}) };
        }),
        unknown: rest,
        starved,
      }),
    );
  else {
    for (const f of split.dev)
      logFailure(
        io,
        `  ${trunk}'s${f.brake ? " (brake)" : ""}: ${failureLabel(f)}${ids.get(f.key) ? ` (${ids.get(f.key)})` : ""}`,
        f,
      );
    for (const f of split.branch)
      logFailure(
        io,
        `  the branch's: ${failureLabel(f)}${f.absent ? ` (not on ${trunk})` : ""}${slicesNote(slices(f))}`,
        f,
      );
    for (const f of rest) logFailure(io, `  unknown: ${failureLabel(f)}`, f);
    for (const f of starved) logFailure(io, `  ${starvedLine(failureLabel(f), f.speed)}`, f);
    if (starved.length) io.log(`  ${starvedRerunLine(result.runId)}`);
    for (const { job, step } of failures.setup) io.log(`  ${setupLine(job, step, result.runId)}`);
    if (failures.partial) io.log("  the verdict's list is partial: see the run");
  }
  return exit;
}
