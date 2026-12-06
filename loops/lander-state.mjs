// The lander's state seam (fix-lander, PRD _The state_): `risa lander state <topic> [--json]`,
// the one read a wake or a closing orchestrator needs. It takes no lock and writes nothing.
//
//   digest(wave, facts, { fromUser, head })   the lines, at most STATE_LINES (the oldest
//                                             closed exceptions go first when over)
//   digestJson(wave, facts, { fromUser, head })   the same as data
//   fromUserLines(planText)                   the _From the user_ lines of the plan's _Status_
//   commands.state                            the command (node lander.mjs state <topic> [--json])
//
// FACTS are loops/lander.mjs `gatherFacts`'s, plus `digests` ({ [slice]: the check's digest
// lines }) and the landing's queue place and tier (`landing`), when known. HEAD: the first lines
// (no dispatcher here, another machine's wave, a hand-back asked for), made by the command.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { digest as checkDigest } from "./check-digest.mjs";
import { configPath, loadConfig } from "./config.mjs";
import { readBack, readWave } from "./dispatch/lander-store.ts";
import { dispatcherRunning, gatherFacts } from "./lander.mjs";

/** The most lines the state prints. */
export const STATE_LINES = 60;
/** A check digest's lines kept in the state (its first line is the failing step). */
const DIGEST_LINES = 8;
/** A line's width. */
const WIDTH = 240;
const FINAL = ["landed", "back"];

/** The five endings a wake may run, TOPIC and EX filled in. */
export function endings(/** @type {string} */ topic, /** @type {string} */ ex = "<exception>") {
  const r = `risa lander resolve ${topic} ${ex}`;
  return [
    `${r} --by pass`,
    `${r} --by retry`,
    `${r} --by send-back --reason "<text>"`,
    `${r} --by drop`,
    `${r} --by ask --ask <id>`,
  ];
}

const clip = (/** @type {string} */ s) => (s.length > WIDTH ? `${s.slice(0, WIDTH - 1)}…` : s);
const short = (/** @type {any} */ sha) => (sha ? String(sha).slice(0, 7) : "—");
const text = (/** @type {any} */ v) =>
  v == null ? "" : typeof v === "string" ? v : Array.isArray(v) ? v.map(text).join("; ") : JSON.stringify(v);

/** Whether job or agent ID reads live in FACTS (an id not there is live, as nextSteps reads it). */
const live = (/** @type {any} */ facts, /** @type {string | null | undefined} */ id) =>
  id != null && (facts.jobs?.[id]?.state ?? facts.agents?.[id]?.state ?? "live") === "live";

// ---- the parts ------------------------------------------------------------------------

/** What slice S waits on, in a few words. */
function waitsOn(/** @type {any} */ wave, /** @type {any} */ s, /** @type {any} */ facts) {
  if (s.state === "dropped") return "nothing (dropped)";
  if (s.state === "done") return "nothing (done)";
  if (s.state === "merged") return "its item marked done";
  const ex = wave.exceptions.find((/** @type {any} */ e) => e.state === "open" && e.slice === s.n);
  if (ex) return `exception ${ex.id} (${ex.case})`;
  if (s.limited) return "the usage limit's reset, then a restart";
  const check = wave.jobs?.[`check:${s.n}`];
  if (check) return `its check (job ${check.id})`;
  if (s.reviewAgent && live(facts, s.reviewAgent.id) && s.passed?.review !== s.reviewAgent.head)
    return `its diff review (agent ${s.reviewAgent.id})`;
  const f = facts.slices?.[s.n];
  if (!f) return "its hand-off";
  if (!f.handoff?.final) return "its final hand-off";
  return "its next step (a tick)";
}

/** Slice S's line. */
function sliceLine(/** @type {any} */ wave, /** @type {any} */ s, /** @type {any} */ facts) {
  const item = [s.id, s.title ? `"${s.title}"` : null].filter(Boolean).join(" ") || "no item";
  const head = s.head ?? facts.slices?.[s.n]?.handoff?.head ?? facts.slices?.[s.n]?.tip ?? null;
  const limited = s.limited ? ", limited" : "";
  const v = lastVerdict(wave, s.n);
  const review = v ? `, review ${v.verdict} at ${short(v.head)}${v.why ? ` (${text(v.why)})` : ""}` : "";
  return clip(
    `slice ${s.n} ${item}: ${s.state}${limited}, head ${short(head)}, merge ${short(s.mergeSha)}, waits on ${waitsOn(wave, s, facts)}${review}`,
  );
}

/** Slice N's last verdict as data, or null. */
function verdictOf(/** @type {any} */ wave, /** @type {number} */ n) {
  const v = lastVerdict(wave, n);
  return v ? { verdict: v.verdict, head: v.head ?? null, why: v.why ?? null } : null;
}

/** Slice N's last diff review verdict, from the step lines (slice 5's `verdict` line), or null. */
function lastVerdict(/** @type {any} */ wave, /** @type {number} */ n) {
  for (let i = (wave.lines?.length ?? 0) - 1; i >= 0; i--) {
    const l = wave.lines[i];
    if (l.step === "verdict" && l.slice === n && l.verdict) return l;
  }
  return null;
}

/** An open exception's evidence, as lines (the first indented once). */
function evidenceLines(/** @type {any} */ ex, /** @type {any} */ facts) {
  const e = ex.evidence;
  /** @type {string[]} */
  const out = [];
  const o = e && typeof e === "object" && !Array.isArray(e) ? e : null;
  switch (ex.case) {
    case "red-check":
    case "time-gate": {
      out.push(`the check exited ${o?.exit ?? "?"} at ${short(o?.head ?? ex.head)}`);
      const d = o?.digest ?? facts.digests?.[ex.slice] ?? null;
      const lines = Array.isArray(d) ? d : d ? String(d).split("\n") : [];
      if (lines.length) {
        const kept =
          lines.length > DIGEST_LINES ? [...lines.slice(0, DIGEST_LINES - 1), lines.at(-1)] : lines;
        out.push(...kept.map((l) => `  ${l}`));
      } else out.push("  its digest: none kept (the slice's .loops/.check-last.log)");
      break;
    }
    case "conflict":
      out.push(`the conflicting files: ${text(o?.files ?? e)}`);
      break;
    case "send-back":
      out.push(`the review's why: ${text(o?.findings ?? e) || "(none given)"}`);
      break;
    case "judgment-path":
      out.push(`the paths touched: ${text(o?.paths ?? e)}`);
      break;
    case "review-finding":
      out.push(`Codex's findings: ${text(o?.why ?? e) || "(none given)"}`);
      break;
    case "land-refused":
      out.push(
        `the refusal: cause ${o?.cause ?? "none"} (exit ${o?.exit ?? "?"})${o?.why ? `: ${text(o.why)}` : ""}`,
      );
      break;
    default:
      out.push(`the evidence: ${text(e) || "(none)"}`);
  }
  if (ex.ask) {
    const a = facts.asks?.[ex.ask];
    out.push(
      a && a.open === false
        ? `ask ${ex.ask}: answered: ${text(a.answer) || "(no answer text)"}`
        : `ask ${ex.ask}: open, no answer yet`,
    );
  }
  return out.map((l) => clip(`    ${l}`));
}

/** The exception's head line. */
function exceptionLine(/** @type {any} */ ex) {
  const where = ex.slice == null ? "the wave" : `slice ${ex.slice}`;
  const tail =
    ex.state === "open"
      ? `open since ${ex.at}, wakes ${ex.wakes?.length ?? 0} (tries ${ex.tries ?? 0})`
      : `closed: ${ex.by ?? "?"}${ex.closedAt ? ` at ${ex.closedAt}` : ""}`;
  return clip(`  ${ex.id} ${ex.case} on ${where}: ${tail}`);
}

/** The landing's progress line, or null before the PR. */
function landingLine(/** @type {any} */ wave, /** @type {any} */ facts) {
  const L = wave.landing ?? {};
  const more = facts.landing ?? {};
  if (!L.pr && !wave.jobs?.pr && wave.state === "running") return null;
  const pr =
    L.pr === true ? "opened" : L.pr ? String(L.pr) : wave.jobs?.pr ? `job ${wave.jobs.pr.id}` : "none";
  const verdict = L.codex ?? (L.noReview ? "out of credits: the diff review, --no-review" : "none yet");
  const landed = L.landed ? `, landed ${L.landed === true ? "" : short(L.landed)}`.trimEnd() : "";
  const job = wave.jobs?.land ? `, landing job ${wave.jobs.land.id}` : "";
  return clip(
    `landing: PR ${pr}, Codex ${verdict}, queue place ${more.queue ?? "—"}, tier ${more.tier ?? "—"}${job}${landed}`,
  );
}

/**
 * What a hand-back asked for waits on: the landing job, the work to stop, the hand-back job,
 * or the next tick.
 */
export function backWaits(/** @type {any} */ wave, /** @type {any} */ facts) {
  const land = wave.jobs?.land;
  if (land && live(facts, land.id)) return `the landing job ${land.id} (it is waited for, not stopped)`;
  /** @type {string[]} */
  const stop = [];
  for (const ex of wave.exceptions) {
    const id = ex.wakes?.at(-1);
    if (id && live(facts, id) && !wave.stopped?.includes(id)) stop.push(`wake ${id}`);
  }
  for (const s of wave.slices) {
    const id = s.reviewAgent?.id;
    if (id && live(facts, id) && !wave.stopped?.includes(id)) stop.push(`review agent ${id}`);
  }
  for (const [key, rec] of Object.entries(wave.jobs ?? {}))
    if (
      (key.startsWith("check:") || key === "codex") &&
      live(facts, rec.id) &&
      !wave.stopped?.includes(rec.id)
    )
      stop.push(`${key === "codex" ? "Codex's wait" : "check"} job ${rec.id}`);
  if (stop.length) return `stopping ${stop.join(", ")}`;
  const hb = wave.jobs?.["hand-back"];
  if (hb) return `the hand-back job ${hb.id}`;
  return "the next tick";
}

// ---- the digest -----------------------------------------------------------------------

/**
 * The state as data: the first lines, the wave, its slices, its exceptions (open with their
 * evidence lines, closed), the landing, the _From the user_ lines and the endings.
 * @param {Record<string, any>} wave @param {Record<string, any>} [facts]
 * @param {{ fromUser?: string[], head?: string[] }} [opts]
 */
export function digestJson(wave, facts = {}, { fromUser = [], head = [] } = {}) {
  const open = wave.exceptions.filter((/** @type {any} */ e) => e.state === "open");
  return {
    first: head,
    topic: wave.topic,
    project: wave.project,
    wave: wave.wave,
    state: wave.backAsked && !FINAL.includes(wave.state) ? `${wave.state}, asked back` : wave.state,
    machine: wave.machine,
    startedAt: wave.startedAt,
    subject: wave.subject,
    wakes: wave.wakes ?? 0,
    backAsked: wave.backAsked ?? null,
    slices: wave.slices.map((/** @type {any} */ s) => ({
      n: s.n,
      id: s.id ?? null,
      title: s.title ?? null,
      state: s.state,
      head: s.head ?? facts.slices?.[s.n]?.handoff?.head ?? null,
      mergeSha: s.mergeSha ?? null,
      limited: Boolean(s.limited),
      reason: s.reason ?? null,
      review: verdictOf(wave, s.n),
      waits: waitsOn(wave, s, facts),
    })),
    exceptions: wave.exceptions.map((/** @type {any} */ e) => ({
      id: e.id,
      case: e.case,
      slice: e.slice ?? null,
      state: e.state,
      at: e.at,
      by: e.by ?? null,
      evidence: e.evidence ?? null,
      ask: e.ask ?? null,
      answer: e.ask && facts.asks?.[e.ask]?.open === false ? (facts.asks[e.ask].answer ?? null) : null,
      digest: e.state === "open" ? evidenceLines(e, facts).map((l) => l.trimStart()) : [],
    })),
    open: open.map((/** @type {any} */ e) => e.id),
    landing: {
      ...(wave.landing ?? {}),
      queue: facts.landing?.queue ?? null,
      tier: facts.landing?.tier ?? null,
    },
    fromUser,
    endings: endings(wave.topic),
  };
}

/**
 * The state's lines, at most STATE_LINES: the first lines, the wave, a line per slice, each open
 * exception with its evidence, the closed ones (the oldest dropped first when over), the
 * landing, the _From the user_ lines and the endings.
 * @param {Record<string, any>} wave @param {Record<string, any>} [facts]
 * @param {{ fromUser?: string[], head?: string[] }} [opts] @returns {string[]}
 */
export function digest(wave, facts = {}, { fromUser = [], head = [] } = {}) {
  const asked = wave.backAsked && !FINAL.includes(wave.state) ? ", asked back" : "";
  const top = [
    ...head.map(clip),
    clip(
      `${wave.topic} wave ${wave.wave}: ${wave.state}${asked}, on ${wave.machine}, started ${wave.startedAt}, wakes ${wave.wakes ?? 0}; subject ${wave.subject}`,
    ),
    ...wave.slices.map((/** @type {any} */ s) => sliceLine(wave, s, facts)),
  ];
  const open = wave.exceptions.filter((/** @type {any} */ e) => e.state === "open");
  const closed = wave.exceptions.filter((/** @type {any} */ e) => e.state !== "open");
  const openLines = open.length
    ? [
        "open exceptions:",
        ...open.flatMap((/** @type {any} */ e) => [exceptionLine(e), ...evidenceLines(e, facts)]),
      ]
    : ["open exceptions: none"];
  const landing = landingLine(wave, facts);
  const tail = [
    ...(landing ? [landing] : []),
    ...fromUser,
    "a wake ends with one of these (<exception>: the open exception's id):",
    ...endings(wave.topic).map((l) => `  ${l}`),
  ];
  const fixed = top.length + openLines.length + tail.length;
  let room = STATE_LINES - fixed;
  /** @type {string[]} */
  let closedLines = [];
  if (closed.length && room > 0) {
    // The header line and, when some don't fit, a line saying how many were left out.
    const fits = closed.length + 1 <= room ? closed.length : Math.max(room - 2, 0);
    const kept = closed.slice(closed.length - fits);
    const dropped = closed.length - kept.length;
    closedLines = [
      "closed exceptions:",
      ...(dropped ? [`  (${dropped} older closed exceptions not shown)`] : []),
      ...kept.map(exceptionLine),
    ];
    if (closedLines.length > room) closedLines = closedLines.slice(0, room);
  }
  const all = [...top, ...openLines, ...closedLines, ...tail];
  room = all.length - STATE_LINES;
  // Still over (many open exceptions, or a long _From the user_): the evidence goes first.
  return room > 0 ? trimEvidence(all, room) : all;
}

/** LINES less N of the deepest-indented evidence lines (a digest's), from the end. */
function trimEvidence(/** @type {string[]} */ lines, /** @type {number} */ n) {
  const out = [...lines];
  for (let i = out.length - 1; i >= 0 && n > 0; i--)
    if (out[i].startsWith("      ")) {
      out.splice(i, 1);
      n--;
    }
  return n > 0 ? out.slice(0, STATE_LINES) : out;
}

// ---- the plan's _From the user_ ---------------------------------------------------------

/**
 * The _From the user_ lines of PLANTEXT's _Status_, word for word: the paragraph that opens
 * with `**From the user:**` (or the part under a `From the user` heading) and the list items
 * that follow it. [] when there are none.
 * @param {string} planText @returns {string[]}
 */
export function fromUserLines(planText) {
  const lines = String(planText ?? "").split("\n");
  const start = lines.findIndex((l) => /^##\s+Status\s*$/.test(l));
  if (start < 0) return [];
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const at = lines.findIndex(
    (l, i) =>
      i > start &&
      i < end &&
      (/^\s*(\*\*|_)From the user:?(\*\*|_)/i.test(l) || /^#{3,}\s+From the user/i.test(l)),
  );
  if (at < 0) return [];
  const heading = /^#{3,}/.test(lines[at]);
  /** @type {string[]} */
  const out = [lines[at]];
  let blank = false;
  for (let i = at + 1; i < end; i++) {
    const l = lines[i];
    if (!l.trim()) {
      blank = true;
      continue;
    }
    if (/^#{1,6}\s/.test(l)) break;
    const item = /^\s*([-*]|\d+\.)\s/.test(l);
    // After a blank line only a list item (or, under a heading, any paragraph but a bold lead) goes on.
    if (blank && !item && !(heading && !/^\s*\*\*[^*]+:\*\*/.test(l))) break;
    if (!blank && !item && !heading && /^\s*\*\*[^*]+:\*\*/.test(l)) break;
    if (blank) out.push("");
    out.push(l);
    blank = false;
  }
  return out;
}

// ---- the command ----------------------------------------------------------------------

/** The plan file of TOPIC in its worktree (the project config's paths.plans, else plans/). */
function planFile(/** @type {any} */ deps, /** @type {string} */ topic) {
  let plans = "plans";
  try {
    const { config } = loadConfig({ path: configPath(deps.env, deps.mainDir), env: deps.env });
    plans = config.paths?.plans ?? plans;
  } catch {
    /* the default */
  }
  return join(deps.topicDir(topic), plans, `${topic}-plan.md`);
}

/** The digest of each open red check's kept log, by slice. */
function checkDigests(/** @type {any} */ wave, /** @type {any} */ deps) {
  /** @type {Record<number, string[]>} */
  const out = {};
  for (const ex of wave.exceptions) {
    if (ex.state !== "open" || ex.case !== "red-check" || ex.slice == null) continue;
    const log = join(deps.sliceDir(wave.topic, ex.slice), ".loops", ".check-last.log");
    if (!existsSync(log)) continue;
    try {
      out[ex.slice] = checkDigest({
        output: readFileSync(log, "utf8"),
        step: "",
        exit: ex.evidence?.exit ?? "?",
        failed: [],
        testFile: "",
        formatCmd: "",
        logPath: log,
      });
    } catch {
      /* none kept */
    }
  }
  return out;
}

/** The answers of the open exceptions' asks that FACTS lack, from the asks store. */
async function askAnswers(/** @type {any} */ wave, /** @type {any} */ facts, /** @type {any} */ deps) {
  const want = wave.exceptions.filter(
    (/** @type {any} */ e) => e.state === "open" && e.ask && !facts.asks?.[e.ask],
  );
  if (!want.length) return {};
  /** @type {Record<string, any>} */
  const out = {};
  try {
    const { getAsk } = await import("./asks.mjs");
    const dir = deps.env.RISA_ASKS_DIR || join(deps.mainDir, ".loops", ".asks");
    for (const e of want) {
      const a = getAsk(dir, e.ask);
      if (a) out[e.ask] = { open: !(a.answeredAt || a.doneAt), answer: a.answer ?? null };
    }
  } catch {
    /* unread: shown as open */
  }
  return out;
}

const USAGE = "usage: risa lander state <topic> [--json]";

/** @type {Record<string, (argv: string[], deps: any) => Promise<number>>} */
export const commands = {
  async state(argv, deps) {
    const json = argv.includes("--json");
    const topic = argv.find((a) => !a.startsWith("-"));
    if (!topic) {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    }
    const wave = readWave(deps.project, topic, deps.hub);
    if (!wave) {
      deps.log(`lander ${topic}: no wave on the hub`);
      return 1;
    }
    /** @type {string[]} */
    const head = [];
    /** @type {Record<string, any>} */
    let facts = {};
    /** @type {string[]} */
    let fromUser = [];
    const final = FINAL.includes(wave.state);
    if (wave.machine !== deps.machine) {
      head.push(
        `this wave runs on ${wave.machine}, not here (${deps.machine}): its record alone, not that machine's git or jobs`,
      );
      if (wave.backAsked && !final)
        head.push(`a hand-back is asked for (${wave.backAsked.why}): it waits on ${wave.machine}'s steps`);
    } else {
      if (!final) {
        const d = deps.dispatcher ? deps.dispatcher() : dispatcherRunning(deps.env, deps.now());
        if (!d.running) head.push(`this wave is not being stepped: ${d.why}`);
      }
      const back = readBack(wave.project, topic, deps.hub);
      facts = await gatherFacts(wave, deps, { back });
      facts.digests = checkDigests(wave, deps);
      facts.asks = { ...(facts.asks ?? {}), ...(await askAnswers(wave, facts, deps)) };
      if (wave.backAsked && !final)
        head.push(
          `a hand-back is asked for (${wave.backAsked.why}${wave.backAsked.by ? `, by ${wave.backAsked.by}` : ""}): it waits for ${backWaits(wave, facts)}`,
        );
      else if (back && !final && back.wave === wave.wave && back.startedAt === wave.startedAt)
        head.push(
          `a hand-back is requested (${back.why}${back.by ? `, by ${back.by}` : ""}): it waits for the next tick here to take it`,
        );
      const plan = planFile(deps, topic);
      if (existsSync(plan)) fromUser = fromUserLines(readFileSync(plan, "utf8"));
    }
    if (json) deps.log(JSON.stringify(digestJson(wave, facts, { fromUser, head }), null, 2));
    else for (const line of digest(wave, facts, { fromUser, head })) deps.log(line);
    return 0;
  },
};

export const steps = {};
export const jobSteps = {};
