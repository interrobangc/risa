// The skeptic's records (the briefs' builders: skeptic-briefs.ts). A skeptic is a fresh subagent a session
// spawns before it asks the user or takes a risky landing; nothing here calls a
// model. The session records what it answered, and the commands that act on it
// (`ask`, `land`) check that record with checkRecord. `asks/skeptic.ts` is the
// command line.
//
// A record: { id, kind: "ask" | "land" | "plan" | "stall" | "hard" | "code", verdict, why, option,
// session, topic, tip, action, questionHash, askerClass, slice, trigger, at } (a plan one adds its
// pass, a code one its round), one JSON file per verdict
// (`.loops/.skeptic/<id>.json` in the main checkout; machine local, untracked).
// Ids are s1, s2, …, taken exclusively by link(2) of a fully written temp file.
// A record never changes: single use is a marker beside it (`<id>.used`, created
// exclusively, so two commands can't both spend one record).
//
// A verdict is bound to what it approved: a land record to its action and tip,
// an ask record to the hash of its question and options and to the asker's class
// (`defaults` or `waits`). A `decide` on a `waits` question is refused when it
// is recorded and again when it is used: the never list is the user's. A stall
// record (the watch's `skeptic` on a slice agent) is bound to its slice and
// class: `waits` is a step on the never list, which only `ask` answers; its
// `ask` lets `ask` file a question naming that slice. A hard record is Fable's
// answer on a HARD fleet call: an ask record (`user` in place of `ask`) plus the
// trigger that sent it there; a filed `decide` lets a fleet write say
// `--source fable` (checkFable). A plan record is the plan's one review pass
// (skeptic-placement): `go`, `findings` (applied, then the plan lands) or `redesign` (the
// approach is wrong), on pass 1, or pass 2 only after a pass-1 redesign since the draft's
// start; `send-back` stays valid (records written before). The design kind is retired
// (DESIGN_RETIRED): old design records stay, unread, and a new one is refused.
// A plan finish (landing/plan-finish.ts) reads planVerdict: the topic's newest plan record
// since its draft's start stamp (markPlanStart), used or not, of any age.
// A code record is a fresh reviewer's verdict on a topic wave's merged tip (skeptic-placement):
// `go`, `blockers` or the coordinator's `override`, bound to its 40-hex tip and its round
// (codeRound: 2 for a tip descending from blockers recorded since the topic's last landing,
// else 1: a tip past a go is a new wave's round 1, or 2 for a fix past it, RISA-3145). It is never spent and has no age limit.
// A go or blockers code record keeps every finding the answer listed (parseFindings: level,
// place, what, and the slice a finding names: `slice <n>:`, required on a blocker when the brief
// listed slices), so each follow-up is countable, never just the first (RISA-2748, RISA-2117).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { configIn, loadConfig, planningStore, toolCmd } from "../config/config.mjs";
import { DocError, roleDoc } from "../prompts/doc.mjs";

/** The hash a design go is bound to (registry.mjs's planHash, without loading the config it reads). @param {string} text */
export const planHash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const ID = /^s(\d+)$/;
const ID_FILE = /^s(\d+)\.json$/;
export const FULL_SHA = /^[0-9a-f]{40}$/;

/** The skeptic records' folder (card-section.mjs holds the one rule, RISA-3128). */
export { skepticDir } from "./card-section.mjs";

/** How long a verdict counts, in minutes (RISA_SKEPTIC_MAX_MIN). */
export const DEFAULT_MAX_MIN = 60;
/** The verdicts each kind of skeptic can give. */
export const VERDICTS = {
  ask: ["decide", "ask"],
  land: ["go", "no"],
  plan: ["go", "findings", "redesign", "send-back"],
  stall: ["restart", "leave", "ask"],
  hard: ["decide", "user"],
  code: ["go", "blockers", "override"],
};
/** A backlog id, as an override's why must hold one (the urgent item it filed). */
export const BACKLOG_ID = /\b[A-Z][A-Z0-9]*-\d+\b/;
/** What sends a fleet call to Fable (the session's judgment, named on its hard record). */
export const TRIGGERS = ["charters", "running", "sent-back"];
/** The line a design record or brief is refused with: the plan pass replaced the design review. */
export const DESIGN_RETIRED = `the design review is retired: a design topic's plan gets the plan pass (${toolCmd.prd} prompt skeptic plan --topic <t>, recorded with --kind plan)`;

/**
 * A refusal: its message for the user, and its code for a caller or a test (a short slug naming
 * what was wrong: "topic", "stale", "never-list", …), so neither reads the wording.
 */
export class SkepticError extends Error {
  /** @param {string} message @param {string | null} [code] */
  constructor(message, code = null) {
    super(message);
    /** @type {string | null} */
    this.code = code;
  }
}

/** @param {string | undefined} value RISA_SKEPTIC_MAX_MIN @returns {number} minutes */
export function maxAgeMin(value) {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_MIN;
}

/** The hash an ask record is bound to. @param {string} text @param {string[]} [options] */
export const questionHash = (text, options = []) =>
  createHash("sha256")
    .update(JSON.stringify([text.trim(), options]))
    .digest("hex");

const isAction = (a) => a === "force" || a === "no-review" || /^decline \S+$/.test(a ?? "");

/** Throws a SkepticError unless the verdict is well formed for its kind. */
function validate({
  kind,
  verdict,
  why,
  option,
  tip,
  action,
  question,
  offers,
  askerClass,
  topic,
  slice,
  trigger,
  round,
  pass,
}) {
  if (kind === "design") throw new SkepticError(DESIGN_RETIRED, "retired");
  if (!VERDICTS[kind])
    throw new SkepticError(`unknown kind ${kind} (ask, land, plan, stall, hard or code)`, "kind");
  if (!VERDICTS[kind].includes(verdict))
    throw new SkepticError(
      `a ${kind} skeptic answers ${VERDICTS[kind].join(", ").replace(/, (?=[^,]*$)/, " or ")}, not ${verdict}`,
      "verdict",
    );
  if (!topic) throw new SkepticError("a verdict needs a topic", "topic");
  if (!why?.trim()) throw new SkepticError("a verdict needs one line of why", "why");
  if (/[\r\n]/.test(why)) throw new SkepticError("the why is one line", "why-lines");
  if (kind === "land") {
    if (!isAction(action))
      throw new SkepticError(
        'a land verdict names its action: force, no-review or "decline <thread>"',
        "action",
      );
    if (!FULL_SHA.test(tip ?? ""))
      throw new SkepticError(
        "a land verdict needs the full tip it judged (--tip $(git rev-parse HEAD))",
        "tip",
      );
  } else if (kind === "code") {
    if (!FULL_SHA.test(tip ?? ""))
      throw new SkepticError("a code verdict needs the full tip it reviewed (--tip <40-hex sha>)", "tip");
    if (action != null) throw new SkepticError("only a land verdict has an action", "stray-action");
    if (round == null ? verdict !== "override" : !CODE_ROUNDS.includes(round)) throw roundError(round);
    if (verdict === "override" && !BACKLOG_ID.test(why))
      throw new SkepticError(
        "an override's why names the urgent item it filed (its backlog id, RISA-<n>)",
        "override-why",
      );
  } else if (tip != null || action != null)
    throw new SkepticError(
      "only a land verdict has a tip and an action (a code verdict, a tip)",
      "stray-tip",
    );
  if (kind === "plan") {
    if (pass !== 1 && pass !== 2)
      throw new SkepticError("a plan verdict's pass is 1 or 2: there is no third pass", "pass");
  } else if (pass != null) throw new SkepticError("only a plan verdict has a pass", "stray-pass");
  if (kind === "hard") {
    if (!TRIGGERS.includes(trigger))
      throw new SkepticError(`a hard verdict names its trigger: --trigger ${TRIGGERS.join("|")}`, "trigger");
  } else if (trigger != null) throw new SkepticError("only a hard verdict has a trigger", "stray-trigger");
  if (kind === "ask" || kind === "hard") {
    const a = `a${kind === "ask" ? "n" : ""} ${kind} verdict`;
    if (!question?.trim()) throw new SkepticError(`${a} needs the question it judged`, "question");
    if (askerClass !== "defaults" && askerClass !== "waits")
      throw new SkepticError(`${a} needs the asker's class: --defaults or --waits`, "class");
    if (new Set(offers).size !== offers.length) throw new SkepticError("options must differ", "offers");
  } else if (kind === "stall") {
    if (!/^\d+$/.test(slice ?? ""))
      throw new SkepticError("a stall verdict names its slice: --slice <n>", "slice");
    if (askerClass !== "defaults" && askerClass !== "waits")
      throw new SkepticError(
        "a stall verdict needs the step's class: --defaults, or --waits for the never list",
        "class",
      );
    if (askerClass === "waits" && verdict !== "ask")
      throw new SkepticError(
        "a step on the never list is the user's: a stall skeptic can only ask",
        "never-list",
      );
    if (question != null || offers.length)
      throw new SkepticError("a stall verdict has no question", "stray-question");
  } else if (question != null || askerClass != null || offers.length)
    throw new SkepticError(
      "only an ask or a hard verdict has a question, its options and a class",
      "stray-question",
    );
  if (kind !== "stall" && slice != null)
    throw new SkepticError("only a stall verdict names a slice", "stray-slice");
  if (verdict === "decide") {
    if (askerClass === "waits")
      throw new SkepticError(
        `a --waits question is the user's: a skeptic can't decide it (answer ${kind === "hard" ? "user" : "ask"})`,
        "never-list",
      );
    if (!offers.includes(option))
      throw new SkepticError("decide names one of the question's options", "option");
  } else if (option != null)
    throw new SkepticError("only a decide verdict chooses an option", "stray-option");
}

const idNumbers = (dir) => {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((n) => {
    const m = ID_FILE.exec(n);
    return m ? [Number(m[1])] : [];
  });
};

/** A code finding's levels, as the brief names them. */
export const FINDING_LEVELS = ["blocker", "follow-up", "test-pruning"];

/** @typedef {{ level: string, where: string, what: string, slice?: number }} Finding */

/** A finding line's shape, as the brief asks for it. */
export const FINDING_LINE = `${FINDING_LEVELS.join("|")} <file:line> [slice <n>:] <what>`;

/**
 * A finding's place, a regex source: a path, so it holds a `/` or a file extension, with an
 * optional `:line` or range and optional backticks (`only:` is no place).
 */
const PLACE = "`?(?:[^\\s`:]*/[^\\s`:]*|[^\\s`:/]*\\.[a-z]\\w*)`?(?::\\d+(?:-\\d+)?)?`?:?";

/**
 * Every finding line of a code skeptic's answer (FINDING_LINE, its place a path, PLACE; a list
 * marker, a number or bold allowed), in order, after its verdict line. Every later line opening
 * with a level word (FINDING_LEVELS by stem, any ending allowed, a hyphen read as a space or hyphen) is a
 * finding line and reads whole or stops, the second non-blank one too: it is the why only when
 * it doesn't open with one, so an answer with no why loses none (RISA-2755). An optional
 * `slice <n>:` after the place is the finding's slice; an old answer with none still parses
 * (RISA-2117). Pure.
 * @param {string} answer @returns {Finding[]}
 */
export function parseFindings(answer) {
  const line = new RegExp(
    `^\\s*(?:(?:[-*]|\\d+[.)])\\s+)?\\**(${FINDING_LEVELS.join("|")})[*:]*\\s+(${PLACE})\\s+(?:slice\\s+(\\d+):\\s*)?(.*\\S)\\s*$`,
    "i",
  );
  // A level word spelled near enough (blockers, follow up, test-prune, test pruned: its stem, the
  // word less an -ing, -er or -e, then any ending) is a finding line too,
  // so a misspelt one fails below instead of dropping out.
  const words = FINDING_LEVELS.map(
    (level) => `${level.replace(/(?:ing|er|e)$/, "").replaceAll("-", "[- ]?")}\\w*`,
  ).join("|");
  const named = new RegExp(`^\\W*(?:\\d+[.)])?\\W*(?:${words})\\b`, "i");
  const rest = answer
    .split("\n")
    .filter((l) => l.trim())
    .slice(1);
  const lines = rest.filter((l) => named.test(l));
  const findings = lines.flatMap((l) => {
    const m = line.exec(l);
    if (!m) return [];
    const where = m[2].replaceAll("`", "").replace(/:$/, "");
    const level = m[1].toLowerCase();
    return [m[3] ? { level, where, slice: Number(m[3]), what: m[4] } : { level, where, what: m[4] }];
  });
  if (findings.length < lines.length) {
    const bad = lines.find((l) => !line.test(l));
    const asWhy = bad === rest[0] ? " (a why line never opens with a level word)" : "";
    throw new SkepticError(
      `${lines.length - findings.length} finding line(s) don't read as \`${FINDING_LINE}\`${asWhy}: ${bad?.trim()}`,
      "finding-line",
    );
  }
  return findings;
}

/**
 * Findings ride only on a code go or blockers, and agree with it: blockers lists one, a go none.
 * When the brief listed slices (SLICES, their numbers), each blocker names one of them
 * (RISA-2117); any other finding keeps whatever slice it names (RISA-2878).
 * @param {string} kind @param {string} verdict @param {Finding[]} findings @param {number[] | null} slices
 */
function checkFindings(kind, verdict, findings, slices) {
  if (kind !== "code" || verdict === "override")
    throw new SkepticError("only a code go or blockers records its findings", "stray-findings");
  if (!Array.isArray(findings) || findings.some((f) => !FINDING_LEVELS.includes(f?.level)))
    throw new SkepticError(`each finding is ${FINDING_LEVELS.join(", ")}`, "finding-level");
  const blockers = findings.filter((f) => f.level === "blocker").length;
  if (verdict === "blockers" && !blockers)
    throw new SkepticError(
      "a blockers verdict lists at least one blocker line in its findings",
      "no-blocker",
    );
  if (verdict === "go" && blockers)
    throw new SkepticError(
      `a go lists no blocker, and its findings list ${blockers}: record blockers`,
      "go-blocker",
    );
  if (!slices?.length) return;
  const bare = findings.find((f) => f.level === "blocker" && f.slice == null);
  if (bare)
    throw new SkepticError(
      `the brief listed slices, so each blocker names its slice (\`blocker <file:line> slice <n>: <what>\`), and this one doesn't: ${bare.where} ${bare.what}`,
      "blocker-slice",
    );
  const stray = findings.find((f) => f.level === "blocker" && !slices.includes(f.slice));
  if (stray)
    throw new SkepticError(
      `${stray.where} names slice ${stray.slice}, and the brief listed slices ${slices.join(", ")}`,
      "finding-slice",
    );
}

/** A code record's findings counted, e.g. "2 blockers, 1 follow-up", or "" with none recorded. */
export function findingCounts(findings) {
  if (!findings) return "";
  if (!findings.length) return "no findings";
  return FINDING_LEVELS.flatMap((level) => {
    const n = findings.filter((f) => f.level === level).length;
    return n ? [`${n} ${level}${n === 1 ? "" : "s"}`] : [];
  }).join(", ");
}

/** A code review's rounds: 3 only for a fix past round-2 blockers (codeRoundRefusal). */
export const CODE_ROUNDS = [1, 2, 3];
const ROUND_USAGE = "a code verdict or brief names its round: --round 1, 2 or 3";
/** The refusal for a round outside CODE_ROUNDS: "round-4" past 3, else "round". */
export const roundError = (round) =>
  round > 3 ? new SkepticError(NO_ROUND_4, "round-4") : new SkepticError(ROUND_USAGE, "round");
/** A fourth code review round is never run: the user decides (RISA-2916). */
export const NO_ROUND_4 =
  "there is no round 4: a fix past round-3 blockers is the user's call. Ask the user: land it with --no-review on their word, or close the topic for a replan";

/** Round 2 is spent and the tip is its blockers' own: a fix comes before round 3 (RISA-3137). */
export const FIX_FIRST =
  "round 2 is spent and this tip is its blockers' own: fix the blockers first, commit the fix on top, then review that commit with --round 3";

/**
 * Record a verdict; returns the stored record.
 * @param {string} dir
 * @param {{ kind: string, verdict: string, why: string, topic: string, session?: string | null,
 *   option?: string | null, tip?: string | null, action?: string | null, question?: string | null,
 *   offers?: string[], askerClass?: "defaults" | "waits" | null, slice?: string | null,
 *   trigger?: string | null, round?: number | null, pass?: number | null,
 *   findings?: Finding[] | null, slices?: number[] | null, repo?: string | null, now?: number }} input
 *   pass: a plan verdict's, 1 by default; findings: a code go's or blockers' (parseFindings);
 *   slices: the slice numbers the code brief listed (codeSlices), each blocker naming one;
 *   repo: a checkout holding the tip, letting a code override follow a round-2 blockers tip's fix commits
 */
export function recordVerdict(dir, input) {
  const {
    kind,
    verdict,
    why,
    topic,
    session = null,
    option = null,
    tip = null,
    action = null,
    question = null,
    offers = [],
    askerClass = null,
    slice = null,
    trigger = null,
    round = null,
    findings = null,
    slices = null,
    repo = null,
    now,
  } = input;
  const pass = kind === "plan" ? (input.pass ?? 1) : (input.pass ?? null);
  validate({
    kind,
    verdict,
    why,
    option,
    tip,
    action,
    question,
    offers,
    askerClass,
    topic,
    slice,
    trigger,
    round: kind === "code" ? round : null,
    pass,
  });
  if (kind === "plan" && pass === 2) {
    const start = planStartOf(dir, topic);
    const redesigned = listRecords(dir, { topic }).some(
      (r) =>
        r.kind === "plan" &&
        r.verdict === "redesign" &&
        (r.pass ?? 1) === 1 &&
        (start == null || Date.parse(r.at) > start),
    );
    if (!redesigned)
      throw new SkepticError(
        `a second plan pass follows only a pass-1 redesign, and ${topic} has none since its draft began`,
        "no-redesign",
      );
  }
  if (findings != null) checkFindings(kind, verdict, findings, slices);
  if (kind === "code" && verdict === "override") {
    const atTip = listRecords(dir, { topic }).some(
      (r) => r.kind === "code" && r.verdict === "blockers" && r.round === 2 && r.tip === tip,
    );
    // A fix commit on the blocked tip: a round-2 blockers since the last landing, its tip
    // an ancestor of this one (RISA-2876).
    const below =
      !atTip &&
      repo != null &&
      codeRecordsSince(dir, topic).some(
        (r) => r.verdict === "blockers" && r.round === 2 && isAncestor(repo, r.tip, tip),
      );
    if (!atTip && !below)
      throw new SkepticError(
        `an override needs a round-2 blockers record for ${topic} at ${tip.slice(0, 7)} or one of its ancestors: none is recorded`,
        "no-blockers",
      );
  }
  mkdirSync(dir, { recursive: true });
  const base = {
    kind,
    verdict,
    why: why.trim(),
    option,
    session,
    topic,
    tip,
    action,
    questionHash: kind === "ask" || kind === "hard" ? questionHash(question, offers) : null,
    askerClass,
    slice,
    trigger,
    ...(kind === "plan" ? { pass } : {}),
    ...(kind === "code" ? { round } : {}),
    ...(findings != null ? { findings } : {}),
    at: new Date(now ?? Date.now()).toISOString(),
  };
  let n = Math.max(0, ...idNumbers(dir)) + 1;
  for (;;) {
    const id = `s${n}`;
    const record = { id, ...base };
    const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
    try {
      linkSync(tmp, join(dir, `${id}.json`));
      return { ...record, usedAt: null };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      n++;
    } finally {
      unlinkSync(tmp);
    }
  }
}

const usedAt = (dir, id) => {
  try {
    return statSync(join(dir, `${id}.used`)).mtime.toISOString();
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};

/** @param {string} dir @param {string} id @returns {object | null} the record, or null when there's none */
export function getRecord(dir, id) {
  if (!ID.test(id ?? "")) return null;
  let text;
  try {
    text = readFileSync(join(dir, `${id}.json`), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    return { ...JSON.parse(text), usedAt: usedAt(dir, id) };
  } catch {
    return null;
  }
}

/** The records, oldest first. @param {string} dir @param {{ topic?: string }} [filter] */
export function listRecords(dir, { topic } = {}) {
  return idNumbers(dir)
    .sort((a, b) => a - b)
    .flatMap((n) => getRecord(dir, `s${n}`) ?? [])
    .filter((r) => !topic || r.topic === topic);
}

/**
 * A checker's refusal: its code (what was wrong, for callers and tests) and its reason (the sentence
 * the user reads). @param {string} code @param {string} reason
 */
const no = (code, reason) => ({ ok: false, code, reason });

function checkLand(record, wanted) {
  if (record.kind !== "land") return no("kind", `${record.id} is a ${record.kind} verdict, not a landing's`);
  if (record.action !== wanted.action)
    return no("action", `${record.id} judged "${record.action}", not "${wanted.action}"`);
  if (record.tip !== wanted.tip)
    return no(
      "tip",
      `${record.id} judged ${record.tip?.slice(0, 7)}, and the tip is ${wanted.tip?.slice(0, 7)}`,
    );
  if (record.verdict !== "go") return no("verdict", `the skeptic said ${record.verdict}: ${record.why}`);
  return { ok: true };
}

/** The "question" refusal: the record binds to the exact text and options it was recorded with (RISA-2228). */
const otherQuestion = (record) =>
  `${record.id} judged another question or other options: a record is bound to the exact --question text and --offer options it was recorded with. Record the skeptic again with the very text and options the ask files (${toolCmd.prd} skeptic record --kind ${record.kind} --question "<that text>" --offer <each option>; for a card, the whole card text, not a label), then file with the new id`;

function checkAsk(record, wanted) {
  if (record.kind === "land")
    return record.verdict === "no"
      ? { ok: true }
      : no("nothing-to-ask", `${record.id} is a land go: nothing to ask the user`);
  if (record.kind === "design") return no("retired", `${record.id} is a design record: ${DESIGN_RETIRED}`);
  if (record.kind === "plan")
    return record.verdict === "go"
      ? no(
          "nothing-to-ask",
          `${record.id} is a plan go: nothing to ask the user (only a findings' or a redesign's "your call" is theirs)`,
        )
      : { ok: true };
  if (record.kind === "stall") {
    if (record.verdict !== "ask")
      return no(
        "nothing-to-ask",
        `${record.id} is a stall ${record.verdict}: act on it (mark the slice), nothing to ask the user`,
      );
    const names = new RegExp(`\\b(slice ${record.slice}|${wanted.topic}-${record.slice})\\b`, "i");
    if (!names.test(wanted.question ?? ""))
      return no(
        "slice",
        `${record.id} judged slice ${record.slice}: name "slice ${record.slice}" in the question`,
      );
    if (record.askerClass === "waits" && wanted.askerClass !== "waits")
      return no("class", `${record.id} judged a step on the never list: the question takes --waits`);
    return { ok: true };
  }
  if (record.verdict === "decide")
    return no(
      "decided",
      `${record.kind === "hard" ? "Fable" : "the skeptic"} decided this one: file it with ${toolCmd.prd} ask --decided --skeptic ${record.id}`,
    );
  if (record.verdict !== (record.kind === "hard" ? "user" : "ask"))
    return no("verdict", `${record.id} has no ${record.kind === "hard" ? "user" : "ask"} verdict`);
  if (record.questionHash !== wanted.questionHash) return no("question", otherQuestion(record));
  if (record.askerClass !== wanted.askerClass)
    return no("class", `${record.id} judged a --${record.askerClass} question, not --${wanted.askerClass}`);
  return { ok: true };
}

function checkDecided(record, wanted) {
  if ((record.kind !== "ask" && record.kind !== "hard") || record.verdict !== "decide")
    return no("verdict", `${record.id} isn't a decide verdict: only a skeptic's decide files a decision`);
  if (record.askerClass !== "defaults" || wanted.askerClass === "waits")
    return no("never-list", "a --waits question is the user's: a skeptic can't decide it");
  if (record.questionHash !== wanted.questionHash) return no("question", otherQuestion(record));
  if (record.option !== wanted.chose)
    return no("option", `${record.id} chose "${record.option}", not "${wanted.chose}"`);
  return { ok: true };
}

/**
 * Does this record allow this action? Pure, given `now` and `maxMin` (their
 * defaults are the clock and RISA_SKEPTIC_MAX_MIN).
 * @param {object | null} record
 * @param {{ use: "land", topic: string, action: string, tip: string }
 *   | { use: "ask", topic: string, questionHash: string, askerClass: "defaults" | "waits",
 *       question?: string }
 *   | { use: "decided", topic: string, questionHash: string, chose: string,
 *       askerClass?: "defaults" | "waits" }} wanted  `ask` files a question, `decided` a settled one
 * @param {{ now?: number, maxMin?: number }} [opts]
 * @returns {{ ok: true } | { ok: false, code: string, reason: string }}
 */
export function checkRecord(
  record,
  wanted,
  { now = Date.now(), maxMin = maxAgeMin(process.env.RISA_SKEPTIC_MAX_MIN) } = {},
) {
  if (!record) return no("missing", "no such skeptic record");
  if (record.topic !== wanted.topic)
    return no("topic", `${record.id} is for ${record.topic}, not ${wanted.topic}`);
  const at = Date.parse(record.at);
  if (!Number.isFinite(at) || at > now) return no("time", `${record.id} has no usable time`);
  if (now - at > maxMin * 60_000)
    return no("stale", `${record.id} is over ${maxMin} minutes old: run the skeptic again`);
  if (record.usedAt) return no("used", `${record.id} was already used: each question gets its own skeptic`);
  if (wanted.use === "land") return checkLand(record, wanted);
  if (wanted.use === "ask") return checkAsk(record, wanted);
  if (wanted.use === "decided") return checkDecided(record, wanted);
  return no("use", `unknown use ${wanted.use}`);
}

/**
 * May a fleet write say `--source fable` on this record? Pure, given `now` and
 * `maxMin`; spends nothing and checks no topic: one filed decision covers every
 * write it needs within its hour.
 * @param {object | null} record
 * @param {{ now?: number, maxMin?: number }} [opts]
 * @returns {{ ok: true } | { ok: false, code: string, reason: string }}
 */
export function checkFable(
  record,
  { now = Date.now(), maxMin = maxAgeMin(process.env.RISA_SKEPTIC_MAX_MIN) } = {},
) {
  if (!record) return no("missing", "no such skeptic record");
  if (record.kind !== "hard")
    return no(
      "kind",
      `${record.id} is a${record.kind === "ask" ? "n" : ""} ${record.kind} record, not Fable's`,
    );
  if (record.verdict !== "decide")
    return no("verdict", `${record.id} is Fable's ${record.verdict}: the call is the user's`);
  const at = Date.parse(record.at);
  if (!Number.isFinite(at) || at > now) return no("time", `${record.id} has no usable time`);
  if (now - at > maxMin * 60_000) return no("stale", `${record.id} is over ${maxMin} minutes old`);
  if (!record.usedAt)
    return no("unfiled", `${record.id} isn't filed yet: ask --decided --skeptic ${record.id} first`);
  return { ok: true };
}

/**
 * Check a record and spend it, for the single-use actions (an ask, a decision).
 * @returns {object} the record; throws a SkepticError with the reason otherwise
 */
export function useRecord(dir, id, wanted, opts) {
  const record = getRecord(dir, id);
  const result = checkRecord(record, wanted, opts);
  if (!result.ok) throw new SkepticError(result.reason, result.code);
  try {
    closeSync(openSync(join(dir, `${id}.used`), "wx"));
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    throw new SkepticError(`${id} was already used: each question gets its own skeptic`, "used");
  }
  return { ...record, usedAt: usedAt(dir, id) };
}

// A plan's draft begins at its start stamp (`plan-start-<topic>` beside the records,
// machine local as they are): markPlanStart writes it when a planner's start newly sets
// the row's `draft`, so a replan's draft never counts the first plan's verdicts.
const planStartFile = (dir, topic) => join(dir, `plan-start-${topic}`);

/** Stamp the time TOPIC's draft began. @param {string} dir @param {string} topic @param {number} [now] */
export function markPlanStart(dir, topic, now = Date.now()) {
  if (!/^[\w.-]+$/.test(topic ?? "")) throw new SkepticError(`not a topic: ${topic}`, "topic");
  mkdirSync(dir, { recursive: true });
  writeFileSync(planStartFile(dir, topic), new Date(now).toISOString() + "\n");
}

/** When TOPIC's draft began (ms), or null with no stamp. */
export function planStartOf(dir, topic) {
  try {
    const at = Date.parse(readFileSync(planStartFile(dir, topic), "utf8").trim());
    return Number.isFinite(at) ? at : null;
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

/**
 * The topic's newest plan record made after its start stamp (every one with no stamp),
 * used or not and of any age: a plan finish's verdict (landing/plan-finish.ts). Null when none.
 * @param {string} dir @param {string} topic @returns {object | null}
 */
export function planVerdict(dir, topic) {
  const start = planStartOf(dir, topic);
  const records = listRecords(dir, { topic }).filter(
    (r) => r.kind === "plan" && (start == null || Date.parse(r.at) > start),
  );
  return records.at(-1) ?? null;
}

// The topic's landing mark, as landing/land-skeptic.ts writes it (`.landed-<topic>` beside the records).
const landedAt = (dir, topic) => {
  try {
    const at = Date.parse(readFileSync(join(dir, `.landed-${encodeURIComponent(topic)}`), "utf8").trim());
    return Number.isFinite(at) ? at : 0;
  } catch (e) {
    if (e.code === "ENOENT") return 0;
    throw e;
  }
};

/** The topic's code records since its last landing, oldest first. @param {string} dir @param {string} topic */
export function codeRecordsSince(dir, topic) {
  const since = landedAt(dir, topic);
  return listRecords(dir, { topic }).filter((r) => r.kind === "code" && Date.parse(r.at) > since);
}

/** Does commit A descend into B (A an ancestor of B, or B itself) in REPO? Unknown commits: no. */
const isAncestor = (repo, a, b) =>
  spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", a, b], { stdio: "ignore" }).status === 0;

/**
 * The code review round TIP is on: 2 when the newest code record since the topic's last
 * landing on a tip TIP descends from found blockers (a fix past them), else 1: no such
 * record, or the newest was a go or override, so TIP's later code is a new wave's, reviewed
 * whole (RISA-3079).
 * @param {string} dir @param {string} topic @param {string} tip @param {string} repo a checkout holding the tip
 * @returns {1 | 2}
 */
export function codeRound(dir, topic, tip, repo) {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "blockers" ? 2 : 1;
}

/** Is the newest code record since the topic's last landing on an ancestor of TIP a go on another tip? */
const pastGo = (dir, topic, tip, repo) => {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "go" && last.tip !== tip;
};

/**
 * The round TIP's next code review runs, as land's refusal names it (RISA-2975): 4 (none:
 * NO_ROUND_4, the user's call) at or past round-3 blockers; once round 2 is spent (two
 * round-2 blockers since the topic's last landing, codeBriefRefusal), 0 (none: FIX_FIRST)
 * at the newest round-2 blockers tip itself, where no fix is on top yet, and 3 on a tip
 * past it (RISA-3137); else codeRound.
 * @param {string} dir @param {string} topic @param {string} tip @param {string} repo
 * @returns {0 | 1 | 2 | 3 | 4}
 */
export function codeNextRound(dir, topic, tip, repo) {
  // Read from the refusals themselves, never a copy of their rules: round 4 is what
  // codeRoundRefusal refuses at any --round; round 3 once codeBriefRefusal refuses round 2.
  if (codeRoundRefusal(dir, topic, tip, repo, 1)?.code === "round-4") return 4;
  const records = codeRecordsSince(dir, topic);
  const below2 = records.some(
    (r) => r.verdict === "blockers" && r.round === 2 && isAncestor(repo, r.tip, tip),
  );
  if (!codeBriefRefusal(dir, topic) || !below2) return codeRound(dir, topic, tip, repo);
  // Round 3 reviews a fix: at the blockers tip itself there is none yet (RISA-3137).
  const last = records.findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "blockers" && last.round === 2 && last.tip === tip ? 0 : 3;
}

/**
 * Where TIP's round-1 code brief starts: the tip of the newest code record since the topic's
 * last landing on a tip TIP descends from, when that record was a go on another tip not yet
 * on the trunk (TRUNK, a ref in REPO); else null, and the brief starts from the trunk
 * (RISA-3089). Code past a go already has its go: only the code since is reviewed.
 * @param {string} dir @param {string} topic @param {string} tip @param {string} repo
 * @param {string | undefined} trunk @returns {string | null}
 */
export function codeBriefBase(dir, topic, tip, repo, trunk) {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  if (last?.verdict !== "go" || last.tip === tip) return null;
  return trunk != null && isAncestor(repo, last.tip, trunk) ? null : last.tip;
}

/**
 * The refusal (a SkepticError: "round-mismatch", "round-3-unblocked" or "round-4") for a
 * --round that isn't TIP's round, or null. Round 3 is a fix past round-2
 * blockers: TIP descends from a round-2 blockers tip since the topic's last landing, and
 * from no round-3 blockers tip. A tip at or past round-3 blockers is round 4 at any --round, the
 * user's call (RISA-2916).
 */
export function codeRoundRefusal(dir, topic, tip, repo, round) {
  if (Number(round) > 3) return roundError(Number(round));
  // Round-3 blockers at TIP or below it: any further review is round 4, whatever --round says.
  const blocked = codeRecordsSince(dir, topic).filter(
    (r) => r.verdict === "blockers" && isAncestor(repo, r.tip, tip),
  );
  if (blocked.some((r) => r.round === 3)) return roundError(4);
  if (Number(round) === 3) {
    if (blocked.some((r) => r.round === 2 && r.tip !== tip)) return null;
    return new SkepticError(
      `${tip.slice(0, 7)} descends from no round-2 blockers tip of ${topic}'s since its last landing: round 3 follows round-2 blockers, so run it with --round ${codeRound(dir, topic, tip, repo)}`,
      "round-3-unblocked",
    );
  }
  const right = codeRound(dir, topic, tip, repo);
  // A fix past a go (a red CI's or a land refusal's) is that go's round 2 on the fix's diff,
  // as the orchestrator brief's rounds rule says; a new wave past it may still run round 1
  // (RISA-3079). Either way the brief's diff starts at the go's tip (codeBriefBase, RISA-3145).
  if (Number(round) === 2 && right === 1 && pastGo(dir, topic, tip, repo)) return null;
  return Number(round) === right
    ? null
    : new SkepticError(
        `${tip.slice(0, 7)} is ${topic}'s round ${right}, not ${round}: run it with --round ${right}`,
        "round-mismatch",
      );
}

/**
 * A round-2 code brief past two round-2 blockers since the topic's last landing is the
 * coordinator's call, not a third review: the refusal naming its moves, or null.
 * @param {string} dir @param {string} topic
 */
export function codeBriefRefusal(dir, topic) {
  const blocked = codeRecordsSince(dir, topic).filter((r) => r.verdict === "blockers" && r.round === 2);
  if (blocked.length < 2) return null;
  return `${topic} has had two round-2 code reviews with blockers since its last landing (${blocked.map((r) => r.id).join(", ")}): no third. The coordinator overrides (${toolCmd.prd} skeptic record --kind code --verdict override --tip <tip> --why "<the urgent item's id>: …") or closes the topic for a replan.`;
}

/** The records as lines for `skeptic`. */
export function formatRecords(records) {
  if (!records.length) return "No skeptic verdicts.";
  return records
    .map((r) => {
      const bound =
        r.kind === "land"
          ? ` ${r.action} @${r.tip.slice(0, 7)}`
          : r.kind === "stall"
            ? ` slice ${r.slice}`
            : r.kind === "hard"
              ? ` ${r.trigger}`
              : r.kind === "code"
                ? `${r.round ? ` round ${r.round}` : ""} @${r.tip.slice(0, 7)}${r.findings ? ` (${findingCounts(r.findings)})` : ""}`
                : "";
      const chose = r.option ? ` "${r.option}"` : "";
      const used = r.usedAt ? " (used)" : "";
      return `${r.id}  ${r.at}  ${r.topic}  ${r.kind}${bound}: ${r.verdict}${chose}${used}: ${r.why}`;
    })
    .join("\n");
}

// A role doc's section (or, with no heading, the whole doc), as `doc <role> [section]` prints it, without its first line.
/** @param {string} role @param {string | undefined} heading @param {Record<string, any>} config @param {string} root */
const section = (role, heading, config, root) => {
  try {
    return roleDoc(role, { config, root, section: heading }).split("\n").slice(1).join("\n").trim();
  } catch (e) {
    if (e instanceof DocError) throw new SkepticError(`the brief needs it: ${e.message}`, "doc-missing");
    throw e;
  }
};

/**
 * A backlog/ module, or null when backlog/ isn't beside loops/: the CLIs that load this
 * module also run from a copy of loops/ alone (the tests' temp repos), with no
 * `inbox.planning`. Imported, not required: the store module's graph has a top-level await.
 * @param {string} spec
 */
const optional = (spec) =>
  import(spec).catch((e) => {
    if (e?.code === "ERR_MODULE_NOT_FOUND" && String(e.message).includes(spec.slice(6))) return null;
    throw e;
  });
/** The preferences home, or null without backlog/. @type {typeof import("../../backlog/prefs-home.mjs") | null} */
export const prefsHomeModule = await optional("../../backlog/prefs-home.mjs");
/** The store module (its StoreError), or null without backlog/. @type {typeof import("../../backlog/inbox-store.mjs") | null} */
export const storeModule = await optional("../../backlog/inbox-store.mjs");

/** The preferences home, refused when backlog/ isn't beside loops/. */
const prefsHome = () => {
  if (!prefsHomeModule)
    throw new SkepticError(
      "the brief needs the preferences home (backlog/prefs-home.mjs), and it's missing",
      "doc-missing",
    );
  return prefsHomeModule;
};

const readDoc = (root, file) => {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch (e) {
    if (e.code === "ENOENT")
      throw new SkepticError(`the brief needs ${file}, and it's missing`, "doc-missing");
    throw e;
  }
};

/**
 * The rules a skeptic judges by, as the docs have them today. A doc that lost
 * its rule is refused: a brief without the never list must not go out. The
 * preferences doc is read by its home (backlog/prefs-home.mjs: the planning store's
 * copy, fetching first, else the checkout's `paths.preferences`); a store it can't
 * read throws its StoreError. Without backlog/ beside loops/, only a project with no `inbox.planning` reads.
 * @param {string} root the checkout whose docs to read
 * @param {Record<string, any>} [config] its project config (by default, the one in ROOT
 *   in either form: configIn; none there, or both, is the loader's ConfigError)
 * @param {import("../../backlog/prefs-home.mjs").ReadOpts} [opts] how the doc's home is
 *   read (`fetch: false`: the store's last fetched copy, no network)
 */
export function readRules(root, config = loadConfig({ path: configIn(root) ?? root }).config, opts = {}) {
  const prefsPath = config.paths?.preferences;
  if (!prefsPath)
    throw new SkepticError("the brief needs the preferences doc, and the config names none", "doc-unnamed");
  // Without inbox.planning the home is the checkout's file (prefs-home.mjs says so too).
  const preferences = planningStore(config)
    ? prefsHome().prefsText(config, root, opts)
    : readDoc(root, prefsPath);
  if (preferences === null)
    throw new SkepticError(`the brief needs ${prefsPath}, and it's missing`, "doc-missing");
  const fixes = readDoc(root, join(config.paths.plans, "fixes-rules.md"));
  const silence = preferences.split("\n").find((l) => l.includes("**Default on silence:**")) ?? "";
  const never = /Never \(`--waits`\):\s*(.+?)\s*\([^()]*\d{4}-\d{2}-\d{2}\)\s*$/.exec(silence)?.[1];
  if (!never) throw new SkepticError(`${prefsPath} has no never list to brief from`, "never-list-missing");
  return {
    preferences: preferences.trim(),
    // The line's list ends with its own period; the briefs add theirs (RISA-2315).
    neverList: never.replace(/\.+$/, ""),
    whatToAsk: section("planner", "What to ask", config, root).split("**Unattended**")[0].trim(),
    fixesRules: fixes.split("\n").slice(1).join("\n").trim(),
    // The slice rules, the project's additions merged in (RISA-2117): both reviews embed their sections.
    sliceRules: section("slice-rules", undefined, config, root),
  };
}

/**
 * The slice numbers a tip merged, from its merges' subjects (trunk..tip): a
 * `slice/<topic>/<n>` branch merged (never one merged into), or a subject scoped to the
 * topic naming `(slice <n>`. Pure. RISA-2808.
 * @param {string[]} subjects @param {string} topic
 */
export function mergedSlices(subjects, topic) {
  const esc = topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const branch = new RegExp(`(?<!into ['"]?)\\bslice/${esc}/(\\d+)\\b`, "g");
  const scoped = new RegExp(`^\\w+\\(${esc}\\)!?:.*\\(slice (\\d+)\\b`);
  const out = new Set();
  for (const s of subjects) {
    for (const m of s.matchAll(branch)) out.add(Number(m[1]));
    const m = scoped.exec(s);
    if (m) out.add(Number(m[1]));
  }
  return out;
}

/**
 * The subject of a redo's revert commit: sessions/slice-session.ts redo wrote it before its
 * rerun kept the slice's merges (RISA-2851); revertedSlices still reads it in history (RISA-3097). Pure.
 * @param {string} topic @param {number | string} n
 */
export function rerunRevertSubject(topic, n) {
  return `revert(${topic}): slice ${n} reruns on opus`;
}

/**
 * The slice numbers a redo reverted, from subjects in rerunRevertSubject's form (RISA-3097). Pure.
 * @param {string[]} subjects @param {string} topic
 */
export function revertedSlices(subjects, topic) {
  const [head, tail] = rerunRevertSubject(topic, "\0").split("\0");
  const out = new Set();
  for (const s of subjects) {
    if (!s.startsWith(head) || !s.endsWith(tail)) continue;
    const n = s.slice(head.length, s.length - tail.length);
    if (/^\d+$/.test(n)) out.add(Number(n));
  }
  return out;
}

/**
 * What a code blockers record prints after its id: each blocker's slice and model, then the
 * rerun line for each Sonnet slice a blocker names (RISA-2117), which the orchestrator runs as
 * printed; a slice already rerun is opus, and gets none. SHOWN: codeSlices's. Pure.
 * @param {Finding[]} findings @param {{ n: number, model: string, rerun?: boolean }[]} shown
 * @param {string} topic
 */
export function blockerLines(findings, shown, topic) {
  const modelOf = new Map(shown.map((sl) => [sl.n, sl.model]));
  const label = new Map(shown.map((sl) => [sl.n, sl.rerun ? `${sl.model}, already rerun` : sl.model]));
  const blockers = findings.filter((f) => f.level === "blocker");
  const lines = blockers.map((f) =>
    f.slice == null
      ? `blocker ${f.where}: no slice named`
      : `blocker ${f.where}: slice ${f.slice}, ${label.get(f.slice) ?? "model unknown"}`,
  );
  const sonnet = [...new Set(blockers.map((f) => f.slice))].filter(
    (n) => n != null && modelOf.get(n) === "sonnet",
  );
  for (const n of sonnet) lines.push(`${toolCmd.prd} slice ${topic} ${n} --redo code-blocker`);
  return lines;
}
