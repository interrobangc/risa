// findings.mjs: part of `ci` (ci.mjs has the map). What a CI failure says in the backlog, pure:
// the trunk's failures and a verdict's flakes as findings (filing.mjs writes them), and the
// topic flakes go under.
import { branchKinds } from "../loops/config/config.ts";
import { label, messageLine } from "./blame.mjs";
import { findingKey } from "./finding-key.mjs";
import { ciFailureTopic } from "./release.mjs";
import { ciTiers } from "./tier-data.mjs";

/**
 * @typedef {import("./blame.mjs").Failure} Failure
 * @typedef {import("./blame.mjs").Placed} Placed
 */

const MAX_TITLE = 120;
/** A flake note's cap, as a whole: its test, then its message, then its diff (RISA-1843). */
export const MAX_NOTE = 1500;

/** A note's ending that quotes the failure's message, or "" with none. */
const messageNote = (/** @type {Failure} */ f) => {
  const line = messageLine(f);
  return line ? ` First failure: ${line}` : "";
};

/**
 * A flake's note: its test's file and full name first, then what it says, its message
 * and its assertion diff, capped as a whole. Over the cap the diff's tail goes first,
 * then the message's, never the test's name, and a cut line says how much and where the
 * whole failure is (RISA-1843).
 * @param {Failure} f
 * @param {string} says the note's words after the name, through "found by …."
 * @param {string} [url] the run
 */
export function flakeNote(f, says, url) {
  const head = `${label(f)}: ${says}`;
  const message = messageLine(f);
  const diff = typeof f.diff === "string" ? f.diff.replace(/\s+/g, " ").trim() : "";
  const parts = [message ? ` First failure: ${message}` : "", diff ? ` Diff: ${diff}` : ""];
  const whole = head + parts.join("");
  if (whole.length <= MAX_NOTE) return whole;
  const cutLine = (/** @type {number} */ n) =>
    ` … (cut ${n} characters; the whole failure is in ${url ?? "the run's log"})`;
  // The cut line's length depends on the count it names: reserve for the longest count.
  let room = MAX_NOTE - head.length - cutLine(whole.length).length;
  const kept = parts.map((part) => {
    const take = Math.max(0, Math.min(part.length, room));
    room -= take;
    return part.slice(0, take);
  });
  const cut = whole.length - head.length - kept.join("").length;
  return `${head}${kept.join("").trimEnd()}${cutLine(cut)}`;
}

/** A backlog title is one line and can't hold the heading's separator. */
const title = (/** @type {string} */ text) => {
  const line = text.replace(/\s+/g, " ").replaceAll("·", "-").trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
};

/**
 * One finding per trunk failure, in the config's CI failure topic (release.mjs's ciFailureTopic).
 * @param {Placed[]} failures
 * @param {{ branch: string, url?: string, topic?: string, trunk?: string }} from
 */
export const devFindings = (failures, { branch, url, topic, trunk }) => {
  if (!failures.length) return [];
  const prd = topic ?? ciFailureTopic();
  const on = trunk ?? branchKinds().trunk;
  return failures.map((f) => ({
    key: f.key,
    title: title(`CI: ${label(f)} fails on ${on}`),
    prd,
    note: `Fails on ${on} too${f.brake ? " (a brake)" : ""}; found by ${branch}${url ? ` in ${url}` : ""}.${messageNote(f)}`,
    quarantine: null,
  }));
};

/** How many files a note names before it counts the rest. */
const NAMED = 5;

/** What a note says of FILES, the branch's changed ones a flaky test reaches, or "" with none. */
export const reachedNote = (/** @type {string[]} */ files) => {
  if (!files.length) return "";
  const more = files.length > NAMED ? ` and ${files.length - NAMED} more` : "";
  return ` It may be the branch's: the test imports files the branch changed (${files.slice(0, NAMED).join(", ")}${more}).`;
};

/** The flake topic with no config key and neither fallback in the registry. */
export const DEFAULT_FLAKE_TOPIC = "fixes-tooling";

/**
 * The topic CI flakes are filed under: the config's backlog.flakeTopic, else the first
 * of fixes-test, fixes-tooling with a registry row, else fixes-tooling (RISA-1875).
 * @param {string | undefined | null} key the config's backlog.flakeTopic
 * @param {string[]} topics the registry's topics
 */
export const flakeTopicFor = (key, topics) =>
  key || ["fixes-test", DEFAULT_FLAKE_TOPIC].find((t) => topics.includes(t)) || DEFAULT_FLAKE_TOPIC;

/**
 * Sort a verdict's flakes: a file the branch touched is the branch's and nothing
 * is written; a brake-list flake or a whole-file flake is filed with no entry;
 * the rest are filed and quarantined, each finding in `topic` (flakeTopicFor's).
 * @param {{ job?: string, file: string, name: string | null, brake?: boolean, message?: string, diff?: string }[]} flaky
 * @param {string[]} touched
 * @param {{ branch: string, url?: string, topic?: string, reached?: (file: string) => string[] }} from
 *   REACHED: the files the branch changed that a test imports (test-reach.mjs): its note names them,
 *   as the flake may then be the branch's
 */
export function sortFlakes(flaky, touched, { branch, url, topic = DEFAULT_FLAKE_TOPIC, reached = () => [] }) {
  /** @type {typeof flaky} */ const branchFlakes = [];
  const findings = new Map();
  for (const t of flaky) {
    if (touched.includes(t.file)) {
      branchFlakes.push(t);
      continue;
    }
    const key = findingKey(t);
    if (findings.has(key)) continue;
    const listed = !t.brake && !!t.name;
    findings.set(key, {
      key,
      title: title(`CI flake: ${label(t)}`),
      prd: topic,
      note: flakeNote(
        t,
        `flaked (passed on its rerun)${t.brake ? "; on the brake list, so not quarantined" : ""}${
          ciTiers().isBrowserCheckFile(t.file)
            ? "; a browser check is filed, never quarantined"
            : t.name
              ? ""
              : "; a whole-file flake can't be quarantined by name"
        }; found by ${branch}${url ? ` in ${url}` : ""}.${reachedNote(reached(t.file))}`,
        url,
      ),
      quarantine: listed ? { file: t.file, name: /** @type {string} */ (t.name) } : null,
    });
  }
  return { branch: branchFlakes, findings: [...findings.values()] };
}
