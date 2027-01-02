// A ship's phases as they run: a hook's run, the built-in record phase, and the wait for a commit's CI.
//
//   recordPhase(version, opts)   the built-in record phase (chore-automation): with a
//                                v<version> tag, the release's hub record (releases.ts
//                                putRelease: the ids in the commit subjects since the
//                                previous tag; none: the whole history), then one message
//                                (SEND, handed in) to each project an item's `notify`
//                                names. Facts: release=<project>@<version> (<n> items),
//                                told=<project> (RISA-n, …). No such tag: it records
//                                nothing (release=none). A throw (a down hub, a refused
//                                send) fails the phase with its line.
import { execFileSync } from "node:child_process";
import { readBacklog } from "../../backlog/door.ts";
import { backlogIds } from "../config/config.ts";
import { startHook } from "../config/hooks.ts";
import { seatLost } from "../fleet/door.ts";
import { MAX_TEXT } from "../messaging/door.ts";
import type { HubKindOpts } from "../store/hub-kinds.ts";
import { itemsCarried, notices, putRelease, workBetween } from "./releases.ts";
import { ciPending, waitForCi } from "./ship-ci-wait.ts";
import { type PhaseResult, TAIL_LINES, mainCheckout, nowIso, say, setLockHook, warn } from "./ship-record.ts";
import { noticeText, previousTag } from "./ship-report.ts";
import type { carriedItem } from "./tag-rules.ts";

/** Sends one message to another project's session. */
export type Send = (args: {
  main: string;
  project: string;
  text: string;
  session?: string | null;
}) => unknown;

/** The default git: ARGS run in the current folder, stdout returned. */
export const runGit = (args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] });

/** The project's backlog items, the archive's too (a release may carry an item already archived). */
export async function backlogItems(
  config: Record<string, any>,
  main: string,
): Promise<
  {
    id: string;
    title: string;
    prd?: string;
    status?: string;
    notes?: string;
    notify?: string;
    commit?: string;
    archived?: boolean;
  }[]
> {
  const read = readBacklog(config, main, { archived: true });
  return [...read.items(), ...read.archivedItems().map((i) => ({ ...i, archived: true }))];
}

/** A hook's facts: its key=value lines, in order (a key may repeat). */
const factLines = (out: string) => out.split("\n").filter((l) => /^[A-Za-z][\w.-]*=/.test(l));

/** A backlog item as the record phase reads it. */
type RecordItem = Parameters<typeof carriedItem>[0] & { id: string; title?: string; notify?: string };

/**
 * The built-in record phase: the release's hub record, then each waiting project told.
 * Every fact is printed as it is made. GIT, ITEMS, SEND, IDS and HUB (putRelease's hub
 * options) are injected in tests.
 */
export async function recordPhase(
  version: string,
  {
    project,
    main,
    git = runGit,
    items,
    send,
    ids,
    hub = {},
    print = say,
  }: {
    project: string;
    main: string;
    git?: (args: string[]) => string;
    items: () => Promise<RecordItem[]> | RecordItem[];
    send: Send;
    ids?: any;
    hub?: HubKindOpts;
    print?: (line: string) => void;
  },
): Promise<PhaseResult> {
  const facts: string[] = [];
  const fact = (f: string) => (facts.push(f), print(f));
  const result = (ok = true, tail: string[] = []) => ({
    name: "record",
    ok,
    at: nowIso(),
    facts,
    tail,
  });
  try {
    const tag = `v${version}`;
    const tags = git(["tag", "--list", "v*"]).split("\n").filter(Boolean);
    if (!tags.includes(tag)) {
      fact(`release=none (no tag ${tag})`);
      return result();
    }
    const commit = git(["rev-parse", `${tag}^{commit}`]).trim();
    const all = await items();
    const ofProject = ids ?? backlogIds();
    const work = workBetween(previousTag(tags, version), tag, { git, ids: ofProject, items: () => all });
    const carried = itemsCarried(work, all, ofProject).map(({ id }) => id);
    const release = { project, version, commit, items: carried };
    putRelease({ ...release, ...hub });
    fact(`release=${project}@${version} (${carried.length} ${carried.length === 1 ? "item" : "items"})`);
    const tell = notices(release, all);
    if (!tell.length) return result();
    for (const n of tell) {
      const named = n.ids.map((id) => all.find((i) => i.id === id) ?? { id });
      await send({
        main,
        project: n.project,
        text: noticeText(project, version, named, MAX_TEXT),
        session: "ship",
      });
      fact(`told=${n.project} (${n.ids.join(", ")})`);
    }
    return result();
  } catch (e) {
    const why = `record: ${(e as Error).message}`;
    warn(why);
    return result(false, [...facts, why]);
  }
}

/**
 * Runs one phase's hook, its stdout printed as it comes (a long step's notice is no use after it,
 * RISA-5410); its result. The lock in DIR names the hook
 * while it runs. LINE: the ship's entry in the landing line, when it holds one. LOST: why the one who ships was
 * replaced in its seat (fleet's seatLost), which fails the phase before its hook starts.
 */
export async function runPhase(
  phase: { name: string; hook: string },
  version: string,
  config: Record<string, any>,
  dir: string,
  at: string | null = null,
  line: number | null = null,
  lost: () => { why: string } | null = seatLost,
): Promise<PhaseResult> {
  say(`ship ${version}: ${phase.name} (hooks.${phase.hook})`);
  if (!config.hooks?.[phase.hook]) {
    say(`${phase.name}: skipped`);
    return { name: phase.name, ok: true, skipped: true, at: nowIso(), facts: [], tail: [] };
  }
  // What a hook pushes the hub can't refuse, so it is asked right before each.
  const gone = lost();
  if (gone) {
    warn(`ship ${version}: ${gone.why}`);
    return { name: phase.name, ok: false, at: nowIso(), facts: [], tail: [gone.why] };
  }
  let last = "\n";
  const r = await startHook(phase.hook, [version], {
    env: {
      ...process.env,
      RISA_SHIP_VERSION: version,
      ...(at ? { RISA_SHIP_AT: at } : {}),
      ...(line ? { RISA_SHIP_LINE_ID: String(line) } : {}),
    },
    onStart: (pid) => setLockHook(dir, pid),
    onOut: (text) => {
      process.stdout.write(text);
      last = text.at(-1) ?? last;
    },
  });
  setLockHook(dir, 0);
  if (last !== "\n") say("");
  if (r.err) warn(r.err);
  const all = [r.out, r.err].filter(Boolean).join("\n");
  return {
    name: phase.name,
    ok: r.ok,
    at: nowIso(),
    facts: factLines(r.out),
    tail: r.ok ? [] : all.split("\n").filter(Boolean).slice(-TAIL_LINES),
  };
}

/** The record phase as the command runs it: its line, then recordPhase over this project. */
export async function runRecord(version: string, config: Record<string, any>, send: Send) {
  say(`ship ${version}: record (built in)`);
  const main = mainCheckout();
  return recordPhase(version, { project: config.name, main, send, items: () => backlogItems(config, main) });
}

/**
 * RUN (one phase's run) until it passes or fails for a reason other than CI pending on
 * a commit: each pending sha is waited for once (waitForCi), then RUN runs again. The
 * last result, with a ci-wait= fact per wait; a wait past LIMITMIN fails it.
 */
export async function withCiWait(
  run: () => Promise<PhaseResult>,
  { limitMin, ci = {} }: { limitMin: number; ci?: Partial<Parameters<typeof waitForCi>[1]> },
): Promise<PhaseResult> {
  const waits: string[] = [];
  const waited = new Set();
  for (;;) {
    const result = await run();
    const sha = result.ok || !limitMin ? null : ciPending(result.tail.join("\n"));
    if (!sha || waited.has(sha)) return { ...result, facts: [...waits, ...result.facts] };
    waited.add(sha);
    const w = await waitForCi(sha, { ...ci, limitMin });
    waits.push(`ci-wait=${sha} (${w.minutes} min)`);
    if (w.step === "give-up") {
      const why = `CI on ${sha} didn't finish within ${limitMin} min`;
      warn(why);
      return {
        ...result,
        facts: [...waits, ...result.facts],
        tail: [...result.tail, why].slice(-TAIL_LINES),
      };
    }
  }
}
