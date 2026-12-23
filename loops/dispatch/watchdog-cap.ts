// The watchdog's restart cap as an act: a capped tick's ask filed and its answer read (`capAskerOf`), and what
// the tick then does (`capTick`). The rules are watchdog-rules.ts's.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { CAP_SESSION, RESTART_IT, capStep } from "./watchdog-rules.ts";
import type { CapAsker, Decision, WatchdogState } from "./watchdog-rules.ts";
import { pathsOf } from "./watchdog-facts.ts";

/**
 * A tick's cap step, between `decide` and the recover: from the decision D and the state to the
 * state to keep, the act to carry out and the lines to log. Only a capped decision builds the
 * asker and changes anything: an answer to restart turns it into a recover, which keeps D's stop.
 */
export async function capTick(
  state: WatchdogState,
  d: Decision,
  { project, now, asker }: { project: string; now: number; asker: () => CapAsker | Promise<CapAsker> },
): Promise<{ state: WatchdogState; act: Decision; lines: string[] }> {
  if (d.action !== "capped") return { state, act: d, lines: [] };
  const c = capStep(state, { project, now, asker: await asker() });
  if (!c.recover) return { state: c.state, act: d, lines: c.lines };
  const act: Decision = {
    action: "recover",
    reason: `${RESTART_IT}, the user said`,
    report: !c.state.incident?.reported,
    ...(d.stop ? { stop: d.stop } : {}),
  };
  return { state: c.state, act, lines: c.lines };
}

/**
 * The cap's asker on MAIN: files through the release's own `ask` (as a dispatcher session,
 * --waits), handing the push to the dispatcher's push step when nobody relays it, and reads the
 * answer from MAIN's asks.
 */
export async function capAskerOf(main: string, here: string, env: NodeJS.ProcessEnv): Promise<CapAsker> {
  const { getAsk, queuePush } = await import("../attention/door.ts");
  const asks = pathsOf(main, env).asks;
  return {
    file: (text, options) => {
      const args = [
        join(here, "..", "commands", "ask-front.ts"),
        "ask",
        "--topic",
        "watchdog",
        "--question",
        text,
      ];
      for (const o of options) args.push("--option", o);
      args.push("--session", CAP_SESSION, "--waits");
      const r = spawnSync("node", args, {
        cwd: main,
        encoding: "utf8",
        env: { ...env, RISA_ASKS_DIR: asks },
      });
      const id = (r.stdout ?? "").split("\n")[0].trim();
      if (r.status !== 0 || !/^a\d+$/.test(id)) {
        console.log(
          `watchdog.ts: filing the cap's ask failed: ${(r.stderr || r.stdout || "").trim().split("\n").pop()}`,
        );
        return null;
      }
      if (/Now send a PushNotification/.test(r.stdout)) queuePush(asks, id);
      return id;
    },
    answer: (id) => getAsk(asks, id)?.answer ?? null,
  };
}
