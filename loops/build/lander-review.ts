// The lander's diff review record (fix-lander, PRD _The diff review record_): with the Codex
// mark set, each slice that passed its check gets one Sonnet side session that reads its diff
// and ends with `risa lander review`; the verdict is kept in the wave record with the head it
// read, and a new commit on the slice voids it (loops/build/lander-plan.ts `reviewFor` decides).
//
//   steps.review                 starts the review agent (`risa job agent --model sonnet`), and
//                                stops the slice's review agent of an older head
//   commands.review              risa lander review <topic> <n> --head <sha> --verdict pass|send-back --why "<text>"
//   facts(wave, facts, deps)     each slice's newest verdict, as `facts.slices[n].review`; with
//                                `--no-review` set and not landed, the code skeptic's go for the
//                                topic branch's tip as `facts.codeGo` { ok, line, tip } (RISA-2525)
//   reviewPrompt({ topic, n, head, item, criteria, orders, diff })   the agent's prompt
//   sliceCriteria(planText, n)   slice N's acceptance criteria in a plan, or null
//   agentEnv(env, bin)           the agent's env: this release's bin first, the current account's folder
//
// A verdict is one step line `{ step: "verdict", slice, head, verdict, why }` (the record's
// content is applyResult's; a line is the runner's, as lander.ts writes its own). The agent
// names the head it read (`--head`, from its prompt); a verdict for any head but the one the
// lander now waits on is refused, so a stale agent's verdict never counts for a newer head.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, configPath, loadConfig } from "../config/config.ts";
import { skepticDir } from "../review/door.ts";
import { codeGo } from "../landing/door.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { describe } from "../roles/door.ts";
import { programFor } from "../sessions/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { HubDown } from "../store/hub-db.ts";
import { LINES_KEPT } from "./lander-plan.ts";
import { LockBusy, OtherMachine, ownWave, readBack, readWave, withLock, writeWave } from "./lander-store.ts";
import { planFile } from "../planning/door.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** This release's own `risa` folder: first on the agent's PATH. */
export const BIN = join(HERE, "..", "..", "bin");
/** `job` is a front command: prd.sh refuses it, so a review agent starts bin/risa itself. */
export const RISA = join(BIN, "risa");
/** The longest --why a verdict takes. */
export const WHY_MAX = 600;
/** The command's wait for the topic's lock. */
export const VERDICT_LOCK_MS = 60_000;
const FINAL = ["landed", "back"];
const USAGE = 'usage: risa lander review <topic> <n> --head <sha> --verdict pass|send-back --why "<text>"';

/** The project's config (loops/config/config.ts: RISA_CONFIG, `.risa/config.json` or risa.json, from
 * the main checkout), read once per deps; DEPS.config when given (as loops/build/lander.ts configOf). */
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

// ---- the prompt ------------------------------------------------------------------------

/**
 * Slice N's acceptance criteria in PLANTEXT: the `**Acceptance criteria:**` field of its
 * `## Slice N` section, to the next field or heading; null when there is none.
 */
export function sliceCriteria(planText: string, n: number): string | null {
  const lines = planText.split("\n");
  const start = lines.findIndex((l) => new RegExp(`^#{2,4}\\s+Slice\\s+${n}\\b`).test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^#{1,4}\s/.test(l));
  if (end < 0) end = lines.length;
  const from = lines.findIndex((l, i) => i > start && i < end && /^\*\*Acceptance criteria\b/i.test(l));
  if (from < 0) return null;
  let to = lines.findIndex((l, i) => i > from && i < end && /^\*\*[^*]+:\*\*/.test(l));
  if (to < 0) to = end;
  return lines.slice(from, to).join("\n").trim() || null;
}

/**
 * The review agent's prompt: the item, the slice's criteria, the diff command, the user's standing
 * orders, the three questions and the one ending.
 */
export function reviewPrompt({
  topic,
  n,
  head,
  item,
  criteria,
  orders,
  diff,
}: {
  topic: string;
  n: number;
  head: string;
  item: { id?: string | null; title?: string | null; notes?: string[] };
  criteria?: string | null;
  /** The user's standing orders, as review's ordersText gives them. */
  orders: string;
  diff: string;
}) {
  const notes = (item.notes ?? []).filter(Boolean);
  const values = new Map([
    ["topic", topic],
    ["n", String(n)],
    ["head", head],
    ["diff", diff],
    ["orders", orders],
    ["why_max", String(WHY_MAX)],
  ]);
  const on = new Set<string>();
  if (item.id != null) {
    values.set("id", item.id);
    on.add("id");
  }
  if (item.title != null) {
    values.set("title", item.title);
    on.add("title");
  }
  if (notes.length) {
    values.set("notes", notes.map((l) => (l.startsWith("- ") ? l : `- ${l}`)).join("\n"));
    on.add("notes");
  }
  if (criteria) {
    values.set("criteria", criteria);
    on.add("criteria");
  }
  return fragmentText("review", wordsAt(new URL("./words.md", import.meta.url)), { values, on });
}

/** The user's standing orders, as the front's `orders` reads them. None handed in throws. */
function ordersOf(deps: any): string {
  if (typeof deps.orders !== "function")
    throw new Error("the lander was handed no orders (deps.orders): its front hands them in");
  return deps.orders(deps);
}

/** The item's note lines from `risa backlog show <id>` (its `- ` lines), at most 20. */
function itemNotes(deps: any, id: string | null) {
  if (!id) return [];
  const r = deps.run(["backlog", "show", id]);
  if (r.status !== 0) return [];
  return String(r.stdout)
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .slice(0, 20);
}

/** F's text; null when it isn't there, and LOG names any other read error (RISA-3441). */
const readText = (f: string, log: (line: string) => void) => {
  try {
    return readFileSync(f, "utf8");
  } catch (e) {
    // fallback: no plan, no criteria
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      log(`lander review: ${f} unreadable: ${(e as Error).message}`);
    return null;
  }
};

// ---- the agent -------------------------------------------------------------------------

/**
 * ENV for a review agent: BIN first on its PATH, and the machine's current account's folder
 * (never the dispatcher's own); with no account listed, ENV's folder stands.
 */
export async function agentEnv(env: NodeJS.ProcessEnv, bin: string = BIN, account?: { dir: string } | null) {
  const out = { ...env, PATH: [bin, env.PATH].filter(Boolean).join(":") };
  let acct = account;
  if (acct === undefined)
    try {
      const { accountsOf, loadMachineConfig } = await import("../config/machine.ts");
      const machine = loadMachineConfig({ env });
      acct = accountsOf(machine).length
        ? (await import("../providers/door.ts")).currentAccountOf(machine, env)
        : null;
    } catch (e) {
      console.error(`lander-review: the account lookup failed: ${(e as Error).message}`);
      acct = null;
    }
  if (acct?.dir) {
    const { CONFIG_DIR_VAR, accountEnv } = await import("../providers/door.ts");
    return { ...accountEnv(out, acct.dir), [CONFIG_DIR_VAR]: acct.dir };
  }
  return out;
}

/**
 * The model a slice's review is asked to run on: the machine's `agents` entry for the review role
 * when it names one (so the review runs on that entry's program, as before a job's `--model` won
 * over an entry), else the role's own for the program that runs it. A machine config that doesn't
 * load names no entry, said in the log, or on stderr with none handed in.
 */
export function reviewModel(deps: any): string {
  let machine = null;
  try {
    machine = loadMachineConfig({ env: deps.env });
  } catch (e) {
    (deps.log ?? console.error)(
      `lander-review: the machine config doesn't load (${(e as Error).message.split("\n")[0]}): the review runs on the role's own model`,
    );
  }
  const choice = programFor({ role: "review", machine });
  return choice.model ?? describe("review", { when: "request" }).model[choice.cli] ?? "";
}

/**
 * The command that starts a review agent: this release's `bin/risa job agent`. Pure.
 */
export function agentCommand(a: { label: string; model: string; prompt: string }): [string, string[]] {
  return [RISA, ["job", "agent", "--role", "review", "--model", a.model, "--label", a.label, "--", a.prompt]];
}

/**
 * Start a side session: DEPS.agent when given (tests), else this release's
 * `risa job agent --role review --model M --label L -- <prompt>` in CWD under ENV. Returns the job's id.
 */
export function startAgent(
  deps: any,
  a: { label: string; model: string; prompt: string; cwd: string; env: NodeJS.ProcessEnv },
) {
  if (deps.agent) return deps.agent(a);
  const [cmd, args] = agentCommand(a);
  const r = spawnSync(cmd, args, {
    cwd: a.cwd,
    env: a.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status !== 0) throw new Error(`risa job agent failed: ${String(r.stderr ?? "").trim()}`);
  return String(r.stdout).trim().split(/\s+/).pop();
}

// ---- the seam ----------------------------------------------------------------------------

export const steps = {
  /**
   * One review agent for STEP's slice at its head: the slice against the topic's PRD branch (by
   * the config's prefix), or a merged
   * slice's merge against its first parent. Reports `{ agent }`.
   */
  async review(step: any, { wave, topic, deps }: { wave: any; topic: string; deps: any }) {
    const slice = wave.slices.find((s: any) => s.n === step.slice);
    const merged = (slice.state === "done" || slice.state === "merged") && slice.mergeSha;
    const config = configOf(deps);
    const diff = merged
      ? `git diff ${slice.mergeSha}^1 ${slice.mergeSha}`
      : `git diff ${branchKinds(config).branch("prd", topic)}...${step.head}`;
    const plan = readText(join(deps.topicDir(topic), planFile(config, topic, "plan")), deps.log);
    const prompt = reviewPrompt({
      topic,
      n: slice.n,
      head: step.head,
      item: { id: slice.id, title: slice.title, notes: itemNotes(deps, slice.id) },
      orders: ordersOf(deps),
      criteria: plan ? sliceCriteria(plan, slice.n) : null,
      diff,
    });
    // A review of an older head is stale: its verdict would be refused, so it is stopped.
    const old = slice.reviewAgent;
    if (old?.id && old.head !== step.head)
      try {
        deps.job.stop(old.id);
      } catch {
        // fallback: ended already, or gone: its verdict is refused either way
      }
    const dir = deps.sliceDir(topic, slice.n);
    const agent = await startAgent(deps, {
      label: `review-${topic}-${slice.n}`,
      model: reviewModel(deps),
      prompt,
      cwd: existsSync(dir) ? dir : deps.topicDir(topic),
      env: await agentEnv(deps.env),
    });
    return { agent };
  },
};

export const jobSteps = {};

/**
 * Each slice's newest verdict line, as nextSteps reads it: `slices[n].review`
 * `{ head, verdict, at, findings }` (the why as findings). With `--no-review` set (Codex out of
 * credits) and the wave not landed, `codeGo` too (codeGoFact), when it reads.
 */
export function facts(wave: any, facts: Record<string, any>, deps?: any) {
  const slices: Record<number, any> = { ...(facts.slices ?? {}) };
  for (const l of wave.lines ?? []) {
    if (l.step !== "verdict" || l.slice == null) continue;
    slices[l.slice] = {
      ...(slices[l.slice] ?? {}),
      review: { head: l.head, verdict: l.verdict, at: l.at, findings: l.why },
    };
  }
  const go = deps && wave.landing?.noReview && !wave.landing.landed ? codeGoFact(wave.topic, deps) : null;
  return go ? { slices, codeGo: go } : { slices };
}

/**
 * The code skeptic's go for the topic branch's tip, as the landing's creditsGate reads it
 * (land-skeptic.ts codeGo: the records in skeptic_dir, the trunk (DEPS.trunk, else the config's) as
 * origin's when there is one,
 * the main checkout): `{ ok, line, tip }`. Null when it can't be read: the land job then
 * starts, and land's own gate decides (RISA-2525).
 */
export function codeGoFact(topic: string, deps: any): { ok: boolean; line: string; tip: string } | null {
  try {
    const config = configOf(deps);
    const kinds = branchKinds(config);
    const dir = deps.topicDir(topic);
    const sha = (ref: string) => {
      const r = deps.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], dir);
      return r.status === 0 ? r.stdout.trim() || null : null;
    };
    const tip = sha(`refs/heads/${kinds.branch("prd", topic)}`);
    if (!tip) return null;
    const own = deps.trunk ?? kinds.trunk;
    const trunk = sha(`refs/remotes/origin/${own}`) ? `origin/${own}` : own;
    const r = codeGo(skepticDir(deps.mainDir, deps.env), topic, tip, trunk, deps.mainDir, config);
    return { ok: r.ok, line: r.line, tip };
  } catch (e) {
    deps.log(`lander review: the code review for ${topic} couldn't be read: ${(e as Error).message}`);
    return null;
  }
}

/** Parse the command's args: { topic, n, head, verdict, why } or { error }. */
export function parseReview(args: string[]) {
  const [topic, nText, ...rest] = args;
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if ((a === "--verdict" || a === "--why" || a === "--head") && i + 1 < rest.length)
      opts[a.slice(2)] = rest[++i];
    else return { error: `unknown argument ${a}` };
  }
  const n = Number(nText);
  if (!topic || !Number.isInteger(n) || n < 1) return { error: USAGE };
  const head = (opts.head ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(head)) return { error: "--head is the reviewed commit's SHA (7 to 40 hex)" };
  if (opts.verdict !== "pass" && opts.verdict !== "send-back")
    return { error: `--verdict is pass or send-back, not ${opts.verdict ?? "missing"}` };
  const why = (opts.why ?? "").trim();
  if (!why) return { error: "--why is needed" };
  if (why.length > WHY_MAX) return { error: `--why is ${why.length} characters; at most ${WHY_MAX}` };
  return { topic, n, head, verdict: opts.verdict, why };
}

export const commands = {
  /**
   * risa lander review <topic> <n> --head <sha> --verdict pass|send-back --why "<text>": the
   * verdict, with the head the review read, kept in the wave record under the topic's lock (a
   * minute's wait); refused when --head isn't the head the lander's review waits on (a stale
   * agent's). Exit 0 recorded, 1 refused, 2 usage, 75 the lock busy.
   */
  review(args: string[], deps: any) {
    const p = parseReview(args);
    const say = (l: string) => deps.log(`lander review: ${l}`);
    if ("error" in p) {
      say(p.error ?? USAGE);
      return 2;
    }
    const { topic, n, head: read, verdict, why } = p;
    try {
      return withLock(
        topic,
        () => {
          const wave = readWave(deps.project, topic, deps.hub);
          if (!wave) return refuse(say, `no ${topic} wave on the hub`);
          ownWave(wave, deps.machine);
          if (FINAL.includes(wave.state)) return refuse(say, `the ${topic} wave is ${wave.state}`);
          const req = readBack(wave.project, topic, deps.hub);
          if (wave.backAsked || (req && req.wave === wave.wave && req.startedAt === wave.startedAt))
            return refuse(say, `the ${topic} wave is asked back`);
          const slice = wave.slices.find((s: any) => s.n === n);
          if (!slice) return refuse(say, `slice ${n} is not in the ${topic} wave`);
          const head = verdictHead(wave, slice, deps);
          if (!head) return refuse(say, `slice ${n} has no head to bind the verdict to`);
          if (!head.startsWith(read))
            return refuse(
              say,
              `the verdict is for ${read.slice(0, 7)}, but slice ${n}'s review is at ${head.slice(0, 7)}: a stale review, not recorded; stop here`,
            );
          const now = deps.now();
          const w = structuredClone(wave);
          w.lines.push({
            at: new Date(now).toISOString(),
            slice: n,
            step: "verdict",
            job: null,
            head,
            verdict,
            why,
            result: `${verdict} at ${head.slice(0, 7)}: ${why}`,
          });
          if (w.lines.length > LINES_KEPT) w.lines = w.lines.slice(-LINES_KEPT);
          writeWave(w, { ...deps.hub, now });
          say(`slice ${n} ${verdict} at ${head.slice(0, 7)}`);
          return 0;
        },
        { waitMs: deps.lockWaitMs ?? VERDICT_LOCK_MS, env: deps.env, cwd: deps.mainDir },
      );
    } catch (e) {
      if (e instanceof LockBusy) {
        say(e.message);
        return 75;
      }
      if (e instanceof OtherMachine) return refuse(say, e.message);
      if (e instanceof HubDown) return refuse(say, "the hub is down; the verdict is not recorded");
      throw e;
    }
  },
};

function refuse(say: (l: string) => void, why: string) {
  say(`refused: ${why}`);
  return 1;
}

/** The head a verdict binds to: the review agent's, else a merged slice's, else the branch tip. */
function verdictHead(wave: any, slice: any, deps: any) {
  if (slice.reviewAgent?.head) return slice.reviewAgent.head;
  if ((slice.state === "done" || slice.state === "merged") && slice.head) return slice.head;
  const r = deps.git(
    [
      "rev-parse",
      "--verify",
      "--quiet",
      `${branchKinds(configOf(deps)).branch("slice", wave.topic, slice.n)}^{commit}`,
    ],
    deps.topicDir(wave.topic),
  );
  return r.status === 0 ? r.stdout.trim() || null : null;
}
