// Ringing the user's phone from this machine: the command line the machine config names (`phone.sender`), handed one
// notice as JSON on stdin. It exits 0 when a device took the notice; else its last line on stderr says why not. With
// `--check` it sends nothing and exits 0 when it could. What it does with a notice is its own.
import { spawnSync } from "node:child_process";
import type { MachinePhone } from "../config/machine.ts";
import type { PhoneNotice } from "./hub-phone.ts";

/** How long the sender may take before it is stopped. */
export const SEND_MS = 60_000;

export type SenderRun = (
  command: string[],
  input: string,
  timeoutMs: number,
) => { status: number | null; stderr: string; error?: string };
export type Sent = { taken: true } | { taken: false; why: string };

const spawned: SenderRun = ([command, ...args], input, timeout) => {
  // Killed outright: a sender that ignores a TERM must not hold up the watchdog.
  const r = spawnSync(command, args, { input, encoding: "utf8", timeout, killSignal: "SIGKILL" });
  return { status: r.status, stderr: r.stderr ?? "", ...(r.error ? { error: r.error.message } : {}) };
};

function runSender(phone: MachinePhone | null, extra: string[], input: string, run: SenderRun): Sent {
  if (!phone) return { taken: false, why: "this machine's config names no phone sender" };
  const command = [...phone.sender, ...extra, ...(phone.devices ? ["--devices", phone.devices] : [])];
  const { status, stderr, error } = run(command, input, SEND_MS);
  if (status === 0) return { taken: true };
  const last = stderr.trim().split("\n").at(-1);
  return { taken: false, why: error || last || `the sender ended with exit ${status ?? "none"}` };
}

/** Sends NOTICE through PHONE's sender, once: whether a device took it. */
export function sendNotice(notice: PhoneNotice, phone: MachinePhone | null, run: SenderRun = spawned): Sent {
  const { sent_at: _, ...told } = notice;
  return runSender(phone, [], JSON.stringify(told), run);
}

/** Whether PHONE's sender could send now. Sends nothing. */
export const checkSender = (phone: MachinePhone | null, run: SenderRun = spawned): Sent =>
  runSender(phone, ["--check"], "", run);
