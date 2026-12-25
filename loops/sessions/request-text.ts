// The words of a session request: the line that opens its session, what its requester and the
// coordinator are told, and the lists `session requests` and `status` print. One from the coordinator (`from`
// coordinator) that is refused or fails is also told to its mailbox (coordinatorText, sent by the dispatcher's
// steps), since it reads no board notice (RISA-2230).
import { join } from "node:path";
import { MAX_TEXT, oneLine } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { adapterFor, programOf } from "../providers/door.ts";
import { AGENT_CLI_VAR } from "./agent-cli.ts";
import { COORDINATOR } from "./coordinator-live.ts";
import { programFor } from "./program-choice.ts";
import { scriptLoops } from "./release-script.ts";
import { RequestsDown, readAllRequests, requestModel } from "./request-store.ts";
import type { SessionRequest } from "./request-store.ts";

/** Whether a request's outcomes go to the coordinator's mailbox too: it filed it. */
export const fromCoordinator = (r: SessionRequest) => r.from === COORDINATOR;

/** The command that files R again. */
export const retryCommand = (r: SessionRequest) =>
  `${toolCmd.prd} session request ${r.role ?? "backlog"} ${r.name}${r.brief ? " --brief <file>" : ""}${r.model !== requestModel(r.role) ? ` --model ${r.model}` : ""}`;

/**
 * The coordinator's mailbox message on a request it filed: refused (the opener or the
 * decision said no), failed (opened, never started) or up (refused, then seen live).
 * Names the id, the session, why and what clears it.
 */
export function coordinatorText(
  r: SessionRequest,
  { outcome, why }: { outcome: "refused" | "failed" | "up"; why?: string },
) {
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
  const plain = r.role ? `${script} ${r.role} ${sh(r.name)}` : `${script} backlog`;
  const briefed = r.brief ? `${plain} --brief ${sh(r.brief)}` : plain;
  const prompt = r.brief && r.role !== "task" ? `${briefed} || ${plain}` : briefed;
  const role = r.role ? ` --role ${r.role}` : "";
  const words = program.startWords({ model: r.model, remote: r.remote }).map(sh).join(" ");
  const cli = other ? ` --cli ${other}` : "";
  // The prompt is rendered in a checked assignment first: as an argument, a failing
  // "$(…)" doesn't stop the wrapper, so a task with a bad brief would open with none.
  // The line execs the wrapper itself, which exits once the background session is listed.
  return `cd ${sh(main)} && prompt="$(${prompt})" && exec ${sh(wrapper)} ${r.session} --kind backlog${role} --managed --headless${cli} -- ${words} "$prompt"`;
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
  const pending = all.filter((r) => r.state === "pending");
  if (!pending.length) return "";
  return [
    `SESSION REQUESTS: ${pending.length} pending (${toolCmd.prd} session requests)`,
    ...pending.map((r) => `${r.id}  ${r.remote}  from ${r.from ?? "-"}${onMachine(r)}, ${r.requestedAt}`),
    "",
  ].join("\n");
}

/** Where a hub request was filed, for the lists: every machine's show. */
const onMachine = (r: SessionRequest) => (r.machine ? ` on ${r.machine}` : "");

/** `session requests`'s line for R. */
export const listLine = (r: SessionRequest) =>
  `${r.id}  ${r.state}  ${r.remote}  from ${r.from ?? "-"}${onMachine(r)}, ${r.requestedAt}${r.why ? `: ${r.why}` : ""}` +
  (r.noticeFailed ? ` (its notice failed: ${r.noticeFailed})` : "") +
  (r.tellFailed ? ` (its coordinator message failed: ${r.tellFailed})` : "");
