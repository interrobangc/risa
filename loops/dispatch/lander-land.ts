// The lander's land seam (fix-lander slice 6, PRD _The steps_ 7 to 10): the wave's PR, Codex's
// verdict, the landing and the work after it. It decides nothing: loops/dispatch/lander-plan.ts chooses
// each step and reads each job's end; these handlers start the jobs and do the parts.
//
//   steps.codex       a job of `risa review <topic> --wait` (its exit is the verdict)
//   steps.land        a job of `risa land <topic> -m <subject>` (+ --no-review after Codex's exit 4)
//   jobSteps.pr       `risa pr <topic> -m <subject>`, one part
//   jobSteps["after-land"]   the parts after a landing: report, worktrees, status, save (`risa
//                            backlog plans save`, or a commit for a repo topic), event, measure
//                            (loops/dispatch/lander-measure.ts, at the tenth lander event)
//   facts             a refused landing's cause and why, from the run log's newest land-end
//                     event of the branch; Codex's findings for an exit 1; while a retry's
//                     push check is due, the topic branch's head against origin's (topicHead)
//
// Each after-land part is skipped by loops/dispatch/lander.ts doJob when its step line is there. The
// report's part also writes a line before it files, so a rerun after a crash between the filing
// and its line looks for the report among the topic's asks and files no second; the event is
// appended `once` on topic and wave. Effects come from DEPS (loops/dispatch/lander.ts Deps): `run` is
// this release's own bin/risa; `appendEvent` may be replaced (tests inject a crash there).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, configPath, loadConfig } from "../config/config.ts";
import { lastLanding } from "../landing/landed.ts";
import { LINES_KEPT, writeStatusRows } from "./lander-plan.ts";
import { writeWave } from "./lander-store.ts";
import { fileMeasure, measureDue } from "./lander-measure.ts";
import { readRunLog } from "../asks/report.ts";
import { appendEvent, runLogPath } from "../landing/run-log.ts";
import { frontDoor } from "../commands/launch.ts";
import "../config/config-or-exit.ts";
import { planAnswer } from "../planning/plan-copy.ts";

/** This release's front door (loops/commands/launch.ts). */
const FRONT = frontDoor(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));

/** The project's config (loops/config/config.ts: RISA_CONFIG, `.risa/config.json` or risa.json, from
 * the main checkout), read once per deps; DEPS.config when given (as loops/dispatch/lander.ts configOf). */
const configs = new WeakMap();
function configOf(deps: any) {
  if (deps.config) return deps.config;
  let c = configs.get(deps);
  if (!c) {
    c = loadConfig({ path: configPath(deps.env, deps.mainDir), env: deps.env }).config;
    configs.set(deps, c);
  }
  return c;
}

/** The trunk (DEPS.trunk, else the config's `branches.trunk`). */
const trunkOf = (deps: any) => deps.trunk ?? branchKinds(configOf(deps)).trunk;
/** The topic's PRD branch, by the config's prefix. */
const prdOf = (deps: any, topic: string) => branchKinds(configOf(deps)).branch("prd", topic);

/** The run log's events, oldest first ([] with none). */
function events(deps: any) {
  let text;
  try {
    text = readFileSync(runLogPath(deps.env, deps.mainDir), "utf8");
  } catch (e) {
    // fallback: no run log yet, no events
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      deps.log(`lander-land: the run log unreadable: ${(e as Error).message}`);
    return [];
  }
  const list: any[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      list.push(JSON.parse(line));
    } catch {
      // fallback: a torn line
    }
  }
  return list;
}

/** When the step line naming job ID was written (its start), or null. */
const startOf = (wave: any, id: string) => wave.lines.find((l: any) => l.job === id)?.at ?? null;

/**
 * The newest `land-end` event of BRANCH at or after SINCE (an ISO time; null: any), or null.
 */
export function landEndOf(list: any[], branch: string, since: string | null) {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e?.kind !== "land-end" || e.branch !== branch) continue;
    if (since && String(e.time ?? "") < since) return null;
    return e;
  }
  return null;
}

/**
 * The facts this seam adds: a landing job ended non-zero gets its `cause` and `why` from the
 * run log; a Codex job ended 1 gets its findings as `why`.
 */
export function facts(wave: any, f: any, deps: any) {
  const head = wave.landing?.pushCheck && !wave.jobs?.pr ? { topicHead: topicHead(wave.topic, deps) } : {};
  return { ...head, ...jobFacts(wave, f, deps) };
}

/**
 * The topic branch's head and origin's, after a fetch of origin's: `relation` is level, ahead
 * (origin's is an ancestor of the local one), behind, diverged, or null with `why`.
 */
export function topicHead(
  topic: string,
  deps: any,
): { local: string | null; origin: string | null; relation: string | null; why: string | null } {
  const dir = deps.topicDir(topic);
  const branch = prdOf(deps, topic);
  const git = (args: string[]) => deps.git(args, dir);
  const sha = (ref: string) => {
    const r = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const fetched = git(["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  const local = sha(`refs/heads/${branch}`);
  const origin = sha(`refs/remotes/origin/${branch}`);
  if (fetched.status !== 0)
    return { local, origin, relation: null, why: `git fetch origin ${branch}: ${fetched.stderr.trim()}` };
  if (!local || !origin)
    return { local, origin, relation: null, why: `no ${local ? "origin" : "local"} ${branch}` };
  if (local === origin) return { local, origin, relation: "level", why: null };
  const under = (a: string, b: string) => git(["merge-base", "--is-ancestor", a, b]).status === 0;
  const relation = under(origin, local) ? "ahead" : under(local, origin) ? "behind" : "diverged";
  return { local, origin, relation, why: null };
}

/**
 * An earlier codex event (newest first in MINE) on the wave's PR and the topic branch's current
 * head: landing/review.sh writes one `--once` per PR and head, so a second job on them writes none
 * (RISA-2264). A moved branch matches none, and its finding keeps no head.
 */
function onHead(wave: any, f: any, deps: any, mine: any[]) {
  const pr = /PR #(\d+)/.exec(prOf(wave) ?? "")?.[1] ?? null;
  let head = f.topicHead?.local ?? null;
  if (!head) {
    const r = deps.git(
      ["rev-parse", "--verify", "--quiet", `refs/heads/${prdOf(deps, wave.topic)}^{commit}`],
      deps.topicDir(wave.topic),
    );
    head = r.status === 0 ? r.stdout.trim() : null;
  }
  if (!head) return undefined;
  return mine.find((x) => x.head === head && (pr === null || String(x.pr) === pr));
}

/** The job facts: a refused landing's cause and why, Codex's findings. */
function jobFacts(wave: any, f: any, deps: any) {
  const land = wave.jobs?.land?.id;
  const codex = wave.jobs?.codex?.id;
  const ended = (id: string | undefined, test: (exit: number) => boolean) =>
    id && f.jobs?.[id]?.state === "ended" && test(Number(f.jobs[id].exit));
  const wantLand = ended(land, (x) => x !== 0);
  const wantCodex = ended(codex, (x) => x === 1);
  if (!wantLand && !wantCodex) return {};
  const list = events(deps);
  const jobs = { ...f.jobs };
  if (wantLand && land) {
    const e = landEndOf(list, prdOf(deps, wave.topic), startOf(wave, land));
    jobs[land] = {
      ...jobs[land],
      cause: e?.cause ?? null,
      why: e?.why ?? (e ? null : `exit ${jobs[land].exit} with no land-end event in the run log`),
    };
  }
  if (wantCodex && codex) {
    const since = startOf(wave, codex);
    const mine = [...list].reverse().filter((x) => x?.kind === "codex" && x.topic === wave.topic);
    const e =
      mine.find((x) => !since || String(x.time) >= since) ??
      (since ? onHead(wave, f, deps, mine) : undefined);
    jobs[codex] = {
      ...jobs[codex],
      why: e ? `${e.findings ?? "?"} findings on ${e.head ?? "the head"} (PR ${e.pr ?? "?"})` : null,
      head: e?.head ?? null,
    };
  }
  return { jobs };
}

/** The handlers run in the tick: each starts a job and reports `{ job }`. */
export const steps = {
  codex(_step: any, { topic, deps }: any) {
    const job = deps.job.start({
      label: `lander-${topic}-codex`,
      cmd: [...FRONT, "review", topic, "--wait"],
      cwd: deps.topicDir(topic),
    });
    return { job };
  },
  land(step: any, { topic, deps }: any) {
    const job = deps.job.start({
      label: `lander-${topic}-land`,
      cmd: [...FRONT, "land", topic, "-m", step.subject, ...(step.noReview ? ["--no-review"] : [])],
      cwd: deps.topicDir(topic),
    });
    return { job };
  },
};

// ---- the after-land parts ----------------------------------------------------------------

/** The first line of the landing report: the rerun finds the report among the asks by it. */
export const reportHead = (topic: string, wave: number) => `Lander: ${topic} wave ${wave} landed`;

/** The PR as the `pr` part's line says it ("PR #n <url>"), or null. */
function prOf(wave: any) {
  for (let i = wave.lines.length - 1; i >= 0; i--) {
    const l = wave.lines[i];
    if (l.part === "pr" && /PR #\d+/.test(l.result ?? "")) return String(l.result).replace(/^opened /, "");
  }
  return null;
}

/** The wave's landing SHA on the trunk (its merge of the PRD branch), or null. */
function landedSha(deps: any, topic: string) {
  if (deps.landedSha) return deps.landedSha(topic);
  const trunk = trunkOf(deps);
  for (const ref of [trunk, `origin/${trunk}`]) {
    const l = lastLanding(deps.mainDir, prdOf(deps, topic), ref);
    if (l?.sha) return l.sha;
  }
  return null;
}

/** The exceptions of the wave by case: { [case]: count }. */
function byCase(wave: any) {
  const n: Record<string, number> = {};
  for (const e of wave.exceptions) n[e.case] = (n[e.case] ?? 0) + 1;
  return n;
}

/**
 * The landing report's text: the items and their titles, the PR, the SHA, the wakes and the
 * exceptions by kind.
 */
export function reportText(wave: any, { pr, sha }: { pr: string | null; sha: string | null }) {
  const merged = wave.slices.filter((s: any) => s.state === "done" || s.state === "merged");
  const dropped = wave.slices.filter((s: any) => s.state === "dropped");
  const item = (s: any) => `${s.id ?? `slice ${s.n}`} ${s.title ?? ""}`.trim() + ` (slice ${s.n})`;
  const cases = Object.entries(byCase(wave)).map(([k, v]) => `${k} ${v}`);
  return [
    `${reportHead(wave.topic, wave.wave)} as ${sha ?? "an unknown SHA"} (${pr ?? "PR unknown"}).`,
    `Items: ${merged.map(item).join("; ") || "none"}.`,
    ...(dropped.length ? [`Dropped: ${dropped.map(item).join("; ")}.`] : []),
    `Wakes: ${wave.wakes}; exceptions: ${cases.join(", ") || "none"}.`,
  ].join("\n");
}

/** The plan file of TOPIC in its worktree (paths.plans, else plans/). */
function planFile(deps: any, topic: string) {
  const plans = configOf(deps).paths?.plans ?? "plans";
  return join(deps.topicDir(topic), plans, `${topic}-plan.md`);
}

/**
 * PLANTEXT with LINE as the wave's "Wave n" paragraph of _Status_: replaced when one stands,
 * else put before the slice table (or at the section's end).
 */
export function writeWaveLine(planText: string, n: number, line: string) {
  const lines = planText.split("\n");
  const start = lines.findIndex((l) => /^##\s+Status\s*$/.test(l));
  if (start < 0) return planText;
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const tag = `**Wave ${n}:**`;
  const at = lines.findIndex((l, i) => i > start && i < end && l.startsWith(tag));
  if (at >= 0) lines[at] = line;
  else {
    let table = lines.findIndex((l, i) => i > start && i < end && /^\s*\|/.test(l));
    if (table < 0) {
      table = end;
      while (table > start + 1 && lines[table - 1].trim() === "") table--;
      lines.splice(table, 0, "", line);
    } else lines.splice(table, 0, line, "");
  }
  return lines.join("\n");
}

/** WAVE with one line added (the report's "filing" line), as loops/dispatch/lander.ts withLine does. */
function plusLine(wave: any, line: Record<string, any>, now: number) {
  const w = structuredClone(wave);
  w.lines.push({ at: new Date(now).toISOString(), slice: null, job: null, ...line });
  if (w.lines.length > LINES_KEPT) w.lines = w.lines.slice(-LINES_KEPT);
  return w;
}

/** The id of the topic's report starting with HEAD among the open asks, or null. */
function findReport(deps: any, topic: string, head: string) {
  const r = deps.run(["asks", "--json"]);
  if (r.status !== 0) throw new Error(`risa asks --json exited ${r.status}`);
  let list;
  try {
    list = JSON.parse(r.stdout || "[]");
  } catch {
    throw new Error("risa asks --json printed no JSON");
  }
  const hit = (Array.isArray(list) ? list : []).find(
    (a: any) => a?.kind === "report" && a.topic === topic && String(a.text ?? "").startsWith(head),
  );
  return hit?.id ?? null;
}

export type PartCtx = { wave: any; topic: string; deps: any };

/** The parts after a landing, in order (each followed by its step line in loops/dispatch/lander.ts doJob). */
const AFTER_LAND = [
  {
    name: "report",
    run({ wave, topic, deps }: PartCtx) {
      const head = reportHead(topic, wave.wave);
      // A report filed by an earlier run (its line, or its filing line and the ask): none again.
      const filed = wave.lines.find((l: any) => l.key === "after-land" && l.part === "report");
      if (filed) return { said: `${filed.result} (already)` };
      if (wave.lines.some((l: any) => l.key === "after-land" && l.filing === "report")) {
        const id = findReport(deps, topic, head);
        if (id) return { said: `report ${id} (found among the asks)` };
      }
      writeWave(
        plusLine(
          wave,
          { step: "after-land", key: "after-land", filing: "report", result: "filing the landing report" },
          deps.now(),
        ),
        { ...deps.hub, now: deps.now() },
      );
      const text = reportText(wave, { pr: prOf(wave), sha: landedSha(deps, topic) });
      const r = deps.run(["ask", "--topic", topic, "--report", text]);
      if (r.status !== 0) throw new Error(`risa ask --report exited ${r.status}: ${r.stderr.trim()}`);
      const id = r.stdout.trim().split("\n")[0]?.trim() || "?";
      return { said: `report ${id}` };
    },
  },
  {
    name: "worktrees",
    run({ wave, topic, deps }: PartCtx) {
      const gone: string[] = [];
      for (const s of wave.slices) {
        if (!existsSync(deps.sliceDir(topic, s.n))) continue;
        const r = deps.run(["rm", `${topic}-${s.n}`]);
        if (r.status !== 0) throw new Error(`risa rm ${topic}-${s.n} exited ${r.status}: ${r.stderr.trim()}`);
        gone.push(`${topic}-${s.n}`);
      }
      return { said: gone.length ? `removed ${gone.join(", ")}` : "no slice worktree left" };
    },
  },
  {
    name: "status",
    run({ wave, topic, deps }: PartCtx) {
      const file = planFile(deps, topic);
      if (!existsSync(file)) return { said: "no plan to write" };
      const sha = landedSha(deps, topic);
      const report = wave.lines.find((l: any) => l.key === "after-land" && l.part === "report");
      const id = /report (\S+)/.exec(report?.result ?? "")?.[1] ?? null;
      const pr = prOf(wave);
      const line = `**Wave ${wave.wave}:** landed in ${trunkOf(deps)} as \`${sha ? sha.slice(0, 7) : "?"}\`${
        pr || id ? ` (${[pr, id ? `report ${id}` : null].filter(Boolean).join(", ")})` : ""
      }, by the lander.`;
      const text = readFileSync(file, "utf8");
      const next = writeWaveLine(writeStatusRows(text, { ...wave, state: "landed" }), wave.wave, line);
      if (next !== text) writeFileSync(file, next);
      return { said: next !== text ? `Status: wave ${wave.wave} landed` : "Status already written" };
    },
  },
  {
    name: "save",
    run({ wave, topic, deps }: PartCtx) {
      const file = planFile(deps, topic);
      if (!existsSync(file)) return { said: "no plan to save" };
      const dir = deps.topicDir(topic);
      const ids = wave.slices.filter((s: any) => s.state === "done" && s.id).map((s: any) => s.id);
      const subject = `docs(${topic}): wave ${wave.wave} landed${ids.length ? ` (${ids.join(", ")})` : ""}`;
      // A store topic's plan is saved to the store (as the hand-back's save, dispatch/lander-wake.ts);
      // a repo answer (in the repo, or no plan yet committed: RISA-3911) is committed; any other
      // answer (a failed status) throws, never a "nothing to save" over an unsaved store plan.
      const where = deps.run(["backlog", "plans", "status", topic, "--dir", dir], { cwd: dir });
      const home = planAnswer(`${where.stdout}`);
      if (!home)
        throw new Error(
          `risa backlog plans status ${topic} exited ${where.status}: ${String(where.stderr ?? "").trim()}`,
        );
      if (home === "store") {
        const r = deps.run(["backlog", "plans", "save", topic, "-m", subject, "--dir", dir], { cwd: dir });
        if (r.status !== 0)
          throw new Error(
            `risa backlog plans save ${topic} exited ${r.status}: ${String(r.stderr ?? "").trim()}`,
          );
        return { said: `saved to the store: ${subject}` };
      }
      const git = (args: string[]) => deps.git(args, dir);
      const st = git(["status", "--porcelain", "--", file]);
      if (st.status !== 0) throw new Error(`git status exited ${st.status}: ${st.stderr.trim()}`);
      if (!st.stdout.trim()) return { said: "nothing to save" };
      for (const args of [
        ["add", "--", file],
        ["commit", "-q", "-m", subject, "--", file],
      ]) {
        const r = git(args);
        if (r.status !== 0) throw new Error(`git ${args[0]} exited ${r.status}: ${r.stderr.trim()}`);
      }
      return { said: `saved: ${subject}` };
    },
  },
  {
    name: "event",
    run({ wave, deps }: PartCtx) {
      const append = deps.appendEvent ?? appendEvent;
      const seconds = Math.max(0, Math.round((deps.now() - Date.parse(wave.startedAt)) / 1000));
      const wrote = append(
        runLogPath(deps.env, deps.mainDir),
        "lander",
        {
          topic: wave.topic,
          wave: wave.wave,
          startedAt: wave.startedAt,
          slices: wave.slices.filter((s: any) => s.state === "done").length,
          wakes: wave.wakes,
          exceptions: byCase(wave),
          seconds,
        },
        { once: ["topic", "wave"] },
      );
      return { said: wrote ? "lander event" : "lander event already there" };
    },
  },
  {
    name: "measure",
    run({ topic, deps }: PartCtx) {
      if (!measureDue(readRunLog(runLogPath(deps.env, deps.mainDir)))) return { said: "no measure due" };
      return { said: fileMeasure({ ...deps, topic }).said };
    },
  },
];

/** The job steps: a list of parts each. */
export const jobSteps = {
  pr: [
    {
      name: "pr",
      run({ wave, topic, deps }: PartCtx) {
        const r = deps.run(["pr", topic, "-m", wave.subject], { cwd: deps.topicDir(topic) });
        if (r.status !== 0) throw new Error(`risa pr ${topic} exited ${r.status}: ${r.stderr.trim()}`);
        const m = /(https?:\/\/\S+\/pull\/(\d+))/.exec(r.stdout);
        return { said: m ? `opened PR #${m[2]} ${m[1]}` : "PR opened" };
      },
    },
  ],
  "after-land": AFTER_LAND,
};

export const commands = {};
