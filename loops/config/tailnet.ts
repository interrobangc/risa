// This machine on the user's tailnet: the `tailscale` program here, and the address it gives. Only asks: nothing
// here changes Tailscale's settings.
// Env: RISA_TAILSCALE, the program to run in place of the one found.
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { isIPv4 } from "node:net";
import { which } from "./unit-path.ts";

/** Where it is installed on a Mac: a unit's PATH may have neither. */
const FOLDERS = ["/usr/local/bin", "/opt/homebrew/bin"];
const TIMEOUT_MS = 5_000;

const executable = (file: string) => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    // fallback: not there, or not to be run
    return false;
  }
};

/** The `tailscale` program: ENV's own when it names one that runs, else the one found; null: none. */
export function tailscaleBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const own = env.RISA_TAILSCALE;
  if (own) return executable(own) ? own : null;
  return which("tailscale", [env.PATH ?? "", ...FOLDERS].join(":"));
}

/** Whether IP is one Tailscale gives: 100.64.0.0/10. Pure. */
function tailnetIp(ip: string): boolean {
  const [a, b = 0] = ip.split(".").map(Number);
  return isIPv4(ip) && a === 100 && b >= 64 && b < 128;
}

/** This machine's address on the tailnet, or null where Tailscale isn't there, isn't connected or doesn't answer. */
export function tailnetAddress(
  env: NodeJS.ProcessEnv = process.env,
  { timeoutMs = TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<string | null> {
  const bin = tailscaleBin(env);
  if (!bin) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      bin,
      ["ip", "-4"],
      { env, timeout: timeoutMs, killSignal: "SIGKILL" },
      (e: Error | null, out: string) =>
        resolve(
          e
            ? null
            : (out
                .split("\n")
                .map((l) => l.trim())
                .find(tailnetIp) ?? null),
        ),
    );
  });
}
