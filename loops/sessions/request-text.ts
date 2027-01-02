// The words of a session request: the line that opens its session, what its requester and the
// coordinator are told, and the lists `session requests` and `status` print. The session
// that asked is also told in its mailbox (askerOf, askerText, sent by the dispatcher's steps): the coordinator of one
// it filed that is refused or fails, since it reads no board notice (RISA-2230), and a backlog-kind session of
// whatever comes of one it asked the coordinator for (RISA-5728).
import { join } from "node:path";
import { MAX_TEXT, oneLine } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { adapterFor, programOf } from "../providers/door.ts";
import { AGENT_CLI_VAR } from "./agent-cli.ts";
import { COORDINATOR } from "./coordinator-live.ts";
import { isLead } from "./lead-name.ts";
import { programFor } from "./program-choice.ts";
import { modelByWords, releaseMarks, scriptLoops } from "./release-script.ts";
import { RequestsDown, readAllRequests, requestModel } from "./request-store.ts";
import type { SessionRequest } from "./request-store.ts";

/** Whose mailbox R's outcomes go to: the session that asked the coordinator for it, or the coordinator of one it filed itself; null: nobody's. */
export const askerOf = (r: SessionRequest): string | null =>
  r.askedAt || r.from === COORDINATOR ? r.from : null;

/** The command that files R again; a lead's brief is asked for, though its request holds none (lead-request.ts). */
export const retryCommand = (r: SessionRequest) =>
  `${toolCmd.prd} session request ${r.role ?? "backlog"} ${r.name}${r.interactive ? " --interactive" : ""}${r.for ? ` --for ${r.for}` : ""}${r.brief || isLead(r) ? " --brief <file>" : ""}${r.modelAsked || r.model !== requestModel(r.role) ? ` --model ${r.model}` : ""}${r.effort ? ` --effort ${r.effort}` : ""}${r.here ? " --here" : ""}`;

/** What came of a request, for its asker. */
export type RequestOutcome = NonNullable<SessionRequest["untold"]>;

/**
 * The mailbox message for a request's asker (askerOf): opened (its session is up), ended (it started, and is
 * over already), refused (the
 * opener or the decision said no), failed (opened, never started) or up (refused, then seen live).
 * Names the id, the session, why and what clears it.
 */
export function askerText(r: SessionRequest, { outcome, why }: { outcome: RequestOutcome; why?: string }) {
  if (outcome === "opened")
    return `Session request ${r.id}: ${r.session} is up${r.interactive ? ", interactive: it talks to the user itself" : ""}.`;
  if (outcome === "ended")
    return `Session request ${r.id}: ${r.session} started and has already ended, so it isn't up now.`;
  if (outcome === "up")
    return `Session request ${r.id} came up after all: ${r.session} is live; don't open it again.`;
  const what = outcome === "failed" ? "was opened but never started" : "was not opened";
  return [
    `Session request ${r.id}: ${r.session} ${what}.`,
    `Why: ${oneLine(why ?? "no reason given")}`,
    `Clears: once that is fixed, retry with \`${retryCommand(r)}\`; check \`${toolCmd.prd} session requests\` and \`${toolCmd.prd} status\` first, as a refused start can still come up (you're told if it does).`,
  ].join("\n");
}

/**
 * The background launch (session.sh --headless) for an accepted request. A brief that went bad costs the
 * brief, never the session; a task's has no fallback (its brief is its steps),
 * so a bad one fails the prompt, never opening a task without them.
 */
export function requestLine({
  request: r,
  main,
  wrapper,
  sh,
}: {
  request: SessionRequest;
  main: string;
  wrapper: string;
  sh: (s: string) => string;
}) {
  // The prompt script in the wrapper's loops folder: the tool's own, which the project doesn't have.
  // The program that runs the request's model: on another than the default one the line names it, renders
  // its prompt for it, and leaves out what it doesn't take (a Remote Control name).
  const program = adapterFor(programFor({ role: null, asked: r.model }).cli);
  const other = program.id === programOf(null) ? null : program.id;
  const script = `${other ? `${AGENT_CLI_VAR}=${other} ` : ""}${sh(join(scriptLoops(wrapper), "prompt.sh"))}`;
  const mark = r.interactive ? " --interactive" : "";
  // An older installed release has no named backlog prompt: there an unmarked one is asked for as it always was.
  const named = r.interactive || releaseMarks(wrapper);
  const asked = r.role ? `${r.role} ${sh(r.name)}` : named ? `backlog --name ${sh(r.name)}` : "backlog";
  const plain = `${script} ${asked}${mark}`;
  const briefed = r.brief ? `${plain} --brief ${sh(r.brief)}` : plain;
  const prompt = r.brief && r.role !== "task" ? `${briefed} || ${plain}` : briefed;
  const role = r.role ? ` --role ${r.role}` : "";
  const words = program.startWords({ model: r.model, remote: r.remote }).map(sh).join(" ");
  const cli = other ? ` --cli ${other}` : "";
  const by = modelByWords(wrapper, r.modelAsked ? "asked" : undefined);
  // The prompt is rendered in a checked assignment first: as an argument, a failing
  // "$(…)" doesn't stop the wrapper, so a task with a bad brief would open with none.
  // The line execs the wrapper itself, which exits once the background session is listed.
  return `cd ${sh(main)} && prompt="$(${prompt})" && exec ${sh(wrapper)} ${r.session} --kind backlog${role}${mark} --managed${by} --headless${cli} -- ${words} "$prompt"`;
}

/** `s` in at most `n` characters, its end cut to an ellipsis. */
export const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`);

/**
 * The notice for the requester: one line within the board's MAX_TEXT. The id
 * and the outcome always stay; past the bound the variable parts (the
 * requester, the remote name, why) are cut, the longest first, to an ellipsis.
 */
export function requestNotice(
  r: SessionRequest,
  { opened, failed = false, why }: { opened: boolean; failed?: boolean; why?: string },
) {
  const parts: string[] = (opened ? [r.from, r.remote] : [r.from, r.remote, why]).map((p) => oneLine(p));
  const text = ([from, remote, reason]: string[]) => {
    const to = from ? ` (for ${from})` : "";
    return opened
      ? `request ${r.id}${to}: opened \`${remote}\``
      : `request ${r.id}${to}: \`${remote}\` ${failed ? "not started" : "not opened"}: ${reason}`;
  };
  const full = text(parts);
  if (full.length <= MAX_TEXT) return full;
  // The widest cap on each part that fits: the room left over the fixed text.
  const room = MAX_TEXT - (full.length - parts.reduce((n, p) => n + p.length, 0));
  let cap = Math.max(...parts.map((p) => p.length));
  while (cap > 1 && parts.reduce((n, p) => n + Math.min(p.length, cap), 0) > room) cap--;
  return text(parts.map((p) => clip(p, cap)));
}

/** `status`'s part: the pending requests under a heading, or "" (a line saying why when the hub can't answer; THROWDOWN throws instead when it is down). */
export function pendingPart(dir: string, { throwDown = false }: { throwDown?: boolean } = {}) {
  let all: SessionRequest[];
  try {
    all = readAllRequests(dir);
  } catch (e) {
    // A hub that can't answer is said, never shown as no requests.
    if (!(e instanceof RequestsDown) || (throwDown && (e.cause as Error | undefined)?.name === "HubDown"))
      throw e;
    return `SESSION REQUESTS: can't be read: ${oneLine(e.message)}\n`;
  }
  const pending = all.filter((r) => r.state === "pending" || r.state === "asked");
  if (!pending.length) return "";
  return [
    `SESSION REQUESTS: ${pending.length} pending (${toolCmd.prd} session requests)`,
    ...pending.map(
      (r) =>
        `${r.id}  ${r.remote}${marked(r)}  from ${r.from ?? "-"}${onMachine(r)}, ${r.requestedAt}${r.state === "asked" ? WAITS : ""}`,
    ),
    "",
  ].join("\n");
}

/** How the lists say R was asked for as interactive. */
const marked = (r: SessionRequest) => (r.interactive ? " (interactive)" : "");
/** What the lists say of one asked of the coordinator. */
const WAITS = ", waiting for the coordinator to open it";

/** Where a hub request was filed, for the lists: every machine's show. */
const onMachine = (r: SessionRequest) => (r.machine ? ` on ${r.machine}` : "");

/** `session requests`'s line for R. */
export const listLine = (r: SessionRequest) =>
  `${r.id}  ${r.state}  ${r.remote}${marked(r)}  from ${r.from ?? "-"}${onMachine(r)}, ${r.requestedAt}${r.state === "asked" ? WAITS : ""}${r.why ? `: ${r.why}` : ""}` +
  (r.noticeFailed ? ` (its notice failed: ${r.noticeFailed})` : "") +
  (r.tellFailed ? ` (its mailbox message failed: ${r.tellFailed})` : "");
