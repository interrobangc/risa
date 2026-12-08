// The lander's wake (fix-lander, PRD _The wake_ and the hand-back of _The steps_): the seam
// loops/lander.mjs runs. It decides nothing (loops/dispatch/lander-plan.ts `nextSteps` does); it
// starts what a step says, and its commands build the `resolve` and `hand-back` steps.
//
//   steps.wake                 one `risa job agent --model opus` in the topic's worktree, under
//                              the machine's current account's folder, this release's bin first
//                              on its PATH, with wakePrompt's prompt; reports { agent }
//   jobSteps["hand-back"]      parts: status (the wave's rows in the plan's _Status_), save
//                              (`risa backlog plans save`, or a commit for a repo topic), report
//   facts                      the answers of the asks an open exception waits on
//   commands.resolve           risa lander resolve <topic> <exception> --by pass|retry|drop
//                              | --by send-back --reason "<text>" | --by ask --ask <id>
//   commands.back              risa lander back <topic> --why "<text>" [--by <who>]
//   wakePrompt(topic, exception)   the wake's prompt: the case's brief, the one read, the endings
//
// Both commands wait a minute for the topic's lock and exit 75 when a live process keeps it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { currentAccountOf } from "./account.mjs";
import { configPath, loadConfig } from "./config.mjs";
import { EXCEPTIONS } from "./dispatch/lander-exceptions.ts";
import { applyResult, writeStatusRows } from "./dispatch/lander-plan.ts";
import {
  LockBusy,
  OtherMachine,
  askBack,
  ownWave,
  readBack,
  readWave,
  withLock,
  writeWave,
} from "./dispatch/lander-store.ts";
import { loadMachineConfig } from "./machine.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** This release's own bin folder and command: a wake runs the same code as the tick. */
export const BIN = join(HERE, "..", "bin");
/** `job` is a front command: prd.sh refuses it, so the wake starts bin/risa itself. */
export const RISA = join(BIN, "risa");
/** A command's wait for the topic's lock. */
export const LOCK_MS = 60_000;
const FINAL = ["landed", "back"];
const WAYS = ["pass", "retry", "send-back", "drop", "ask"];

/**
 * The wake's prompt: the case's brief, the one read, what it may do and the five endings.
 * @param {string} topic
 * @param {{ id: string, case: string, slice?: number | null, answered?: string | null, answer?: string | null }} exception
 */
export function wakePrompt(topic, exception) {
  const { id, slice } = exception;
  const brief = EXCEPTIONS[exception.case]?.brief ?? EXCEPTIONS.unrecognised.brief;
  const resolve = `risa lander resolve ${topic} ${id}`;
  return [
    `You are a wake of the ${topic} lander: one short look at exception ${id} (${exception.case}${slice != null ? `, slice ${slice}` : ""}).`,
    "",
    brief,
    "",
    `First run \`risa lander state ${topic}\`: it is the only read you need.`,
    ...(exception.answered
      ? ["", `The user answered ask ${exception.answered}: ${exception.answer ?? "(see the state)"}`]
      : []),
    "",
    `You may do what the topic's orchestrator may do today in this worktree (prd/${topic})${slice != null ? ` and in slice ${slice}'s` : ""}: read, fix and commit, merge by hand, run \`risa check\`, file a question with \`risa ask\`. Never land, never edit the wave's record, and start or stop no session but by an ending below.`,
    "",
    "End by running exactly one:",
    `- \`${resolve} --by pass\`: the step is taken as passed for this head.`,
    `- \`${resolve} --by retry\`: the step runs again (after you fixed something).`,
    `- \`${resolve} --by send-back --reason "<text>"\`: the reason becomes the slice's brief and the slice restarts.`,
    `- \`${resolve} --by drop\`: the slice leaves the wave, its item released; the wave lands without it (a slice already merged into the topic branch: the wave is handed back instead, its merge to be undone by hand).`,
    `- \`${resolve} --by ask --ask <id>\`: a question you filed for the user; a wake starts again when it is answered.`,
    "",
    "Once that resolve has run, or was refused because the wave is final (landed or back) or asked back, end at once: your final message opens with your job result line (`Job result: <id>`, as the note below says), with nothing more run.",
  ].join("\n");
}

/**
 * The wake's environment: CLAUDE_CONFIG_DIR the machine's current account's folder (none
 * listed: the default, never the caller's), this release's bin first on PATH.
 * @param {any} deps
 */
export function wakeEnv(deps) {
  const env = { ...deps.env };
  const account = deps.account ? deps.account() : currentAccountOf(loadMachineConfig({ env }), env);
  if (account?.dir) env.CLAUDE_CONFIG_DIR = account.dir;
  else delete env.CLAUDE_CONFIG_DIR;
  env.PATH = env.PATH ? `${BIN}${delimiter}${env.PATH}` : BIN;
  return env;
}

/**
 * The command that starts a wake's side session: this release's `bin/risa job agent`. Pure.
 * @param {{ label: string, model: string, prompt: string }} a
 * @returns {[string, string[]]}
 */
export function agentCommand(a) {
  return [RISA, ["job", "agent", "--label", a.label, "--model", a.model, "--", a.prompt]];
}

/** Start a side session with this release's `risa job agent`; returns its job id. */
function startAgent(
  /** @type {{ label: string, model: string, cwd: string, env: NodeJS.ProcessEnv, prompt: string }} */ a,
) {
  const [cmd, args] = agentCommand(a);
  const r = spawnSync(cmd, args, {
    cwd: a.cwd,
    env: a.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status !== 0) throw new Error(`risa job agent exited ${r.status}: ${String(r.stderr ?? "").trim()}`);
  return String(r.stdout).trim().split(/\s+/).pop();
}

export const steps = {
  /** @param {any} step @param {{ topic: string, deps: any }} ctx */
  wake(step, { topic, deps }) {
    const prompt = wakePrompt(topic, { id: step.exception, ...step });
    const agent = (deps.agent ?? startAgent)({
      label: `wake-${topic}-${step.exception}`,
      model: "opus",
      cwd: deps.topicDir(topic),
      env: wakeEnv(deps),
      prompt,
    });
    return { agent };
  },
};

// ---- the hand-back's job ------------------------------------------------------------------

/** The topic's plan file in its worktree (the project config's paths.plans). */
function planFile(/** @type {string} */ topic, /** @type {any} */ deps) {
  const dir = deps.topicDir(topic);
  const { config } = loadConfig({ path: configPath(deps.env, dir), env: deps.env });
  const plans = config.paths?.plans ?? "plans";
  return join(dir, plans, `${topic}-plan.md`);
}

const idsOf = (/** @type {any} */ wave) => wave.slices.map((/** @type {any} */ s) => s.id).filter(Boolean);

/** The hand-back's report text. */
function backReport(/** @type {any} */ wave) {
  const slices = wave.slices
    .map(
      (/** @type {any} */ s) =>
        `${s.n}${s.id ? ` ${s.id}` : ""} ${s.state}${s.mergeSha ? ` ${String(s.mergeSha).slice(0, 7)}` : ""}`,
    )
    .join("; ");
  const open = wave.exceptions
    .filter((/** @type {any} */ e) => e.state === "open")
    .map((/** @type {any} */ e) => `${e.id} ${e.case}${e.slice != null ? ` (slice ${e.slice})` : ""}`);
  return [
    `${wave.topic} wave ${wave.wave} handed back by the lander: ${wave.backAsked?.why ?? "asked for"}.`,
    `Slices: ${slices}.`,
    `Open exceptions: ${open.length ? open.join(", ") : "none"}; wakes: ${wave.wakes}.`,
    "A standing orchestrator finishes the wave as today (risa lander state for the record).",
  ].join(" ");
}

export const jobSteps = {
  "hand-back": [
    {
      name: "status",
      /** @param {{ wave: any, topic: string, deps: any }} a */
      run({ wave, topic, deps }) {
        const file = planFile(topic, deps);
        if (!existsSync(file)) return { said: `no plan at ${file}: Status not written` };
        const text = readFileSync(file, "utf8");
        const next = writeStatusRows(text, { ...wave, state: "back" });
        if (next !== text) writeFileSync(file, next);
        return { said: "Status rows written" };
      },
    },
    {
      name: "save",
      /** @param {{ wave: any, topic: string, deps: any }} a */
      run({ wave, topic, deps }) {
        const dir = deps.topicDir(topic);
        const file = planFile(topic, deps);
        if (!existsSync(file)) return { said: "nothing to save" };
        const ids = idsOf(wave);
        const message = `docs(${topic}): wave ${wave.wave} handed back${ids.length ? ` (${ids.join(", ")})` : ""}`;
        const st = deps.run(["backlog", "plans", "status", topic, "--dir", dir], { cwd: dir });
        if (!/in the repo/.test(`${st.stdout}`)) {
          const r = deps.run(["backlog", "plans", "save", topic, "-m", message, "--dir", dir], { cwd: dir });
          if (r.status !== 0) throw new Error(`risa backlog plans save ${topic} exited ${r.status}`);
          return { said: "plan saved to the store" };
        }
        const rel = relative(dir, file);
        // A save already made (a job killed before its line) leaves nothing changed: no commit.
        if (!String(deps.git(["status", "--porcelain", "--", rel], dir).stdout).trim())
          return { said: "nothing to save" };
        if (deps.git(["add", "--", rel], dir).status !== 0) throw new Error(`git add ${rel} failed`);
        const c = deps.git(["commit", "-q", "-m", message, "--", rel], dir);
        if (c.status !== 0) throw new Error(`git commit failed: ${String(c.stderr).trim()}`);
        return { said: "plan committed" };
      },
    },
    {
      name: "report",
      /** @param {{ wave: any, topic: string, deps: any }} a */
      run({ wave, topic, deps }) {
        const r = deps.run(["ask", "--topic", topic, "--report", backReport(wave)]);
        if (r.status !== 0) throw new Error(`risa ask --report exited ${r.status}`);
        return { said: "report filed" };
      },
    },
  ],
};

// ---- the facts ------------------------------------------------------------------------------

/**
 * The asks an open exception waits on, read from the asks store, for those the caller's
 * facts don't hold: `{ open, answer }`; one that can't be read is left out (it waits).
 * @param {any} wave @param {any} facts @param {any} deps
 */
export async function facts(wave, facts, deps) {
  const want = wave.exceptions
    .filter((/** @type {any} */ e) => e.state === "open" && e.ask && !(e.ask in (facts.asks ?? {})))
    .map((/** @type {any} */ e) => e.ask);
  if (!want.length) return {};
  const { getAsk } = await import("./asks.mjs");
  const dir = deps.env.RISA_ASKS_DIR || join(deps.mainDir, ".loops", ".asks");
  /** @type {Record<string, any>} */
  const asks = { ...facts.asks };
  for (const id of want)
    try {
      const a = /** @type {any} */ (getAsk(dir, id));
      if (a) asks[id] = a.answeredAt ? { open: false, answer: a.answer ?? null } : { open: true };
    } catch {
      /* unread: it waits */
    }
  return { asks };
}

// ---- the commands ---------------------------------------------------------------------------

/** --name value pairs and positionals of ARGS. */
function parse(/** @type {string[]} */ args) {
  /** @type {Record<string, string>} */
  const opts = {};
  /** @type {string[]} */
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) opts[a.slice(2)] = args[++i] ?? "";
    else pos.push(a);
  }
  return { opts, pos };
}

/** FN under TOPIC's lock with a minute's wait; 75 and one line when a live process keeps it. */
async function locked(/** @type {string} */ topic, /** @type {any} */ deps, /** @type {() => any} */ fn) {
  try {
    return await withLock(topic, fn, {
      waitMs: deps.lockMs ?? LOCK_MS,
      env: deps.env,
      cwd: deps.mainDir,
    });
  } catch (e) {
    if (e instanceof LockBusy) {
      deps.log(`${e.message}; nothing changed`);
      return 75;
    }
    throw e;
  }
}

/** Why WAVE takes no resolve (final, asked back, or a request naming it), or null. */
function closedWhy(/** @type {any} */ wave, /** @type {any} */ deps) {
  if (FINAL.includes(wave.state)) return `the ${wave.topic} wave is ${wave.state}`;
  if (wave.backAsked) return `the ${wave.topic} wave is asked back (${wave.backAsked.why})`;
  const req = readBack(wave.project, wave.topic, deps.hub);
  if (req && req.wave === wave.wave && req.startedAt === wave.startedAt)
    return `the ${wave.topic} wave is asked back (${req.why})`;
  return null;
}

const RESOLVE_USAGE =
  'usage: risa lander resolve <topic> <exception> --by pass|retry|drop | --by send-back --reason "<text>" | --by ask --ask <id>';

/**
 * `resolve <topic> <exception> --by <way> [--reason <text>] [--ask <id>]`: a wake's ending.
 * @param {string[]} args @param {any} deps @returns {Promise<number>}
 */
async function resolveCmd(args, deps) {
  const { opts, pos } = parse(args);
  const [topic, exId] = pos;
  const by = opts.by;
  if (!topic || !exId || !WAYS.includes(by)) return refuse(deps, RESOLVE_USAGE, 2);
  if (by === "send-back" && !opts.reason) return refuse(deps, "resolve --by send-back takes --reason", 2);
  if (by === "ask" && !opts.ask) return refuse(deps, "resolve --by ask takes --ask <id>", 2);
  return locked(topic, deps, () => {
    const wave = readWave(deps.project, topic, deps.hub);
    if (!wave) return refuse(deps, `no ${topic} wave on the hub; nothing changed`);
    try {
      ownWave(wave, deps.machine);
    } catch (e) {
      if (e instanceof OtherMachine) return refuse(deps, `${e.message}; nothing changed`);
      throw e;
    }
    const closed = closedWhy(wave, deps);
    if (closed) return refuse(deps, `${closed}: resolve is refused; nothing changed`);
    const ex = wave.exceptions.find((/** @type {any} */ e) => e.id === exId);
    if (!ex || ex.state !== "open")
      return refuse(deps, `no open exception ${exId} in the ${topic} wave; nothing changed`);
    // A pass on Codex's findings stands only on the head Codex reviewed: a fix after it is
    // reviewed again through retry (RISA-2234).
    if (by === "pass" && ex.case === "review-finding") {
      const r = deps.git(["rev-parse", "--verify", "--quiet", "HEAD"], deps.topicDir(topic));
      const now = r.status === 0 ? String(r.stdout).trim() : null;
      if (!ex.head || ex.head !== now)
        return refuse(
          deps,
          `the topic branch moved past ${ex.head ? ex.head.slice(0, 7) : "the head"} Codex reviewed: \`--by retry\` so Codex reviews the fix; nothing changed`,
        );
    }
    const slice = ex.slice == null ? null : wave.slices.find((/** @type {any} */ s) => s.n === ex.slice);
    // A drop with no slice would leave the wave as it was (RISA-2556).
    if (by === "drop" && !slice)
      return refuse(deps, `${exId} names no slice: nothing to drop; nothing changed`);
    if (by === "send-back" && slice) {
      const briefs = join(deps.mainDir, ".loops", ".briefs");
      mkdirSync(briefs, { recursive: true });
      writeFileSync(
        join(briefs, `slice-${topic}-${slice.n}.md`),
        `# Sent back by the ${topic} lander (${ex.id}, ${ex.case})\n\n${opts.reason}\n`,
      );
      const r = deps.run(["slice", topic, String(slice.n), "--restart"]);
      if (r.status !== 0)
        return refuse(deps, `risa slice ${topic} ${slice.n} --restart exited ${r.status}; nothing changed`);
    }
    if (by === "drop" && slice?.id) {
      const r = deps.run(["backlog", "release", slice.id]);
      if (r.status !== 0)
        return refuse(deps, `risa backlog release ${slice.id} exited ${r.status}; nothing changed`);
    }
    const step = {
      kind: "resolve",
      slice: ex.slice,
      exception: ex.id,
      by,
      ...(opts.reason ? { reason: opts.reason } : {}),
      ...(opts.ask ? { ask: opts.ask } : {}),
    };
    const next = applyResult(wave, step, {}, deps.now());
    writeWave(next, { ...deps.hub, now: deps.now() });
    deps.log(`lander ${topic}: ${next.lines[next.lines.length - 1].result}`);
    return 0;
  });
}

/**
 * `back <topic> --why "<text>" [--by <who>]`: ask for the wave's hand-back. On the wave's
 * machine it is set under the lock (the next tick stops and hands back); on another the
 * request is written for the wave's machine to apply.
 * @param {string[]} args @param {any} deps @returns {Promise<number>}
 */
async function backCmd(args, deps) {
  const { opts, pos } = parse(args);
  const [topic] = pos;
  if (!topic || !opts.why) return refuse(deps, 'usage: risa lander back <topic> --why "<text>"', 2);
  const by = opts.by || deps.env.RISA_SESSION_NAME || "user";
  const first = readWave(deps.project, topic, deps.hub);
  if (!first) return refuse(deps, `no ${topic} wave on the hub; nothing changed`);
  if (FINAL.includes(first.state))
    return refuse(deps, `the ${topic} wave is ${first.state}: there is nothing to hand back`);
  if (first.machine !== deps.machine) {
    askBack({
      project: first.project,
      topic,
      wave: first.wave,
      startedAt: first.startedAt,
      why: opts.why,
      by,
      now: deps.now(),
      ...deps.hub,
    });
    deps.log(`lander ${topic}: the hand-back is asked for; ${first.machine} applies it on its next tick`);
    return 0;
  }
  return locked(topic, deps, () => {
    const wave = readWave(deps.project, topic, deps.hub);
    if (!wave) return refuse(deps, `no ${topic} wave on the hub; nothing changed`);
    if (FINAL.includes(wave.state))
      return refuse(deps, `the ${topic} wave is ${wave.state}: there is nothing to hand back`);
    if (wave.backAsked) {
      deps.log(`lander ${topic}: already asked back (${wave.backAsked.why})`);
      return 0;
    }
    const next = applyResult(wave, { kind: "hand-back", record: true, ask: opts.why, by }, {}, deps.now());
    writeWave(next, { ...deps.hub, now: deps.now() });
    deps.log(
      `lander ${topic}: the hand-back is asked for; the next tick stops the wave's work and hands it back`,
    );
    return 0;
  });
}

/** One line, the exit. */
function refuse(/** @type {any} */ deps, /** @type {string} */ line, code = 1) {
  deps.log(line);
  return code;
}

export const commands = { resolve: resolveCmd, back: backCmd };
