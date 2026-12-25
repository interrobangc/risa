// The lander's own step handlers (lander.ts): what a step says is done here and reported; the seams add theirs.
import { mergeCaseClashes } from "./case-clash.ts";
import { LINES_KEPT, openMerge } from "./lander-plan.ts";
import { FRONT } from "./lander-deps.ts";
import type { Deps } from "./lander-deps.ts";
import { out } from "./lander-facts.ts";

// ---- the handlers ---------------------------------------------------------------------

/**
 * The handlers slice 2 owns, by step kind: (step, ctx) → the result applyResult reads.
 * ctx: { wave, topic, deps, record(result), line(line) } (record applies and writes a result at
 * once; line writes one step line as it is).
 */
export const HANDLERS: Record<string, (step: any, ctx: any) => any> = {
  check(step, { topic, deps }) {
    const job = deps.job.start({
      label: `lander-${topic}-check-${step.slice}`,
      cmd: [...FRONT, "check", "--quick", `lander: slice ${step.slice}`],
      cwd: deps.sliceDir(topic, step.slice),
    });
    return { job };
  },
  restart(step, { topic, deps }) {
    const r = deps.run(["slice", topic, String(step.slice), "--restart"]);
    if (r.status !== 0) throw new Error(`risa slice ${topic} ${step.slice} --restart exited ${r.status}`);
    return {};
  },
  merge(step, { topic, deps, record, line, wave }) {
    const dir = deps.topicDir(topic);
    const git = (args: string[]) => deps.git(args, dir);
    if (step.abort) {
      git(["merge", "--abort"]);
      return { id: step.id, aborted: true };
    }
    // A begun line a kill left open (no merge stands half done, or the abort step would have
    // come first) is closed before its replacement begins, so only one merge is ever open.
    const stale = openMerge(wave);
    if (stale) line({ step: "merge", slice: stale.slice, merge: stale.id, result: "interrupted" });
    const id = `m${wave.lines.length + 1}-${deps.now().toString(36)}`;
    record({ begun: id });
    // Paths equal but for case merge cleanly and clobber one another on a case-insensitive
    // file system (RISA-2364): refused as a conflict before the worktree is touched.
    const clashes = mergeCaseClashes(git, "HEAD", step.head);
    if (clashes.length) return { id, conflict: clashes.map((g) => g.join(" vs ")) };
    const r = git(["merge", "--no-ff", "-m", step.subject, step.head]);
    if (r.status !== 0) {
      const files = (out(git(["diff", "--name-only", "--diff-filter=U"])) ?? "").split("\n").filter(Boolean);
      git(["merge", "--abort"]);
      return { id, conflict: files.length ? files : [r.stderr.trim() || r.stdout.trim()] };
    }
    return { id, sha: out(git(["rev-parse", "HEAD"])) };
  },
  done(step, { deps }) {
    if (step.id) {
      const r = deps.run(["backlog", "done", step.id, "--commit", step.sha]);
      if (r.status !== 0) throw new Error(`risa backlog done ${step.id} exited ${r.status}`);
    }
    return {};
  },
  // A held raise tells the coordinator loudly (RISA-2556, RISA-2230): no model is woken for it.
  raise(step, { topic, deps, wave }) {
    if (!step.tell) return {};
    const id = `e${wave.nextException}`;
    const text = `${step.tell}. Held: no model is woken for it until a person acts: \`risa lander resolve ${topic} ${id} --by drop\`${step.slice != null ? "" : " (on a slice's exception)"}, --by pass or --by retry, or \`risa lander back ${topic} --why "<text>"\`.`;
    const r = deps.run(["message", deps.project, text, "--to", "coordinator"]);
    if (r.status !== 0)
      throw new Error(
        `risa message --to coordinator exited ${r.status}: ${String(r.stderr).trim().split("\n")[0]}`,
      );
    return {};
  },
  "force-back": () => ({}),
  stop(step, { deps }) {
    for (const id of step.ids ?? [])
      try {
        deps.job.stop(id);
      } catch {
        // fallback: already ended
      }
    return {};
  },
};

/** WAVE with one step line added outside applyResult (a step with no handler, a job's part). */
export function withLine(wave: any, line: Record<string, any>, now: number) {
  const w = structuredClone(wave);
  w.lines.push({ at: new Date(now).toISOString(), slice: null, job: null, ...line });
  if (w.lines.length > LINES_KEPT) w.lines = w.lines.slice(-LINES_KEPT);
  return w;
}

export const jobKindsOf = (deps: Deps) => Object.assign({}, ...deps.seams.map((s) => s.jobSteps ?? {}));
export const handlerOf = (deps: Deps, kind: string) =>
  deps.handlers?.[kind] ?? Object.assign({}, ...deps.seams.map((s) => s.steps ?? {}))[kind] ?? HANDLERS[kind];
