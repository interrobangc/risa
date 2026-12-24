// The opening of a hotfix of the dispatcher's own (cut from steps.ts, RISA-5075), told to the coordinator when it fails.
import { dirname } from "node:path";
import { frontDoor } from "../shared/front-door.ts";
import { toolCmd } from "../config/config.ts";
import { ownCall } from "../sessions/door.ts";
import { SETUP_TIMEOUT_MS } from "./cadence.ts";
import { resultOf, run } from "./run.ts";
import type { pathsOf } from "./state.ts";
import { tellOnce } from "./tell.ts";
import type { Tell } from "./tell.ts";

/**
 * Opens a hotfix of the dispatcher's own (a lone urgent item's, RISA-1659; a pin bump's,
 * RISA-3587): `hotfix <name> [--item <id>] --by <who> --open [<brief>]` through the front door of
 * the release at BIN (launchBin's loops folder). It makes the worktree, starts its session in the
 * background (a start's open path) and claims or files its item.
 * A failed one changes nothing here, so a later tick retries, and is told to the coordinator's
 * mailbox once per KEY (RISA-2257). WHAT names the work in the lines. Returns whether it opened.
 */
export function openHotfix(
  p: ReturnType<typeof pathsOf>,
  h: { name: string; by: "agent" | "coordinator"; what: string; key: string; item?: string; brief?: string },
  { bin, tell, out, now }: { bin: string; tell: Tell; out: (l: string) => void; now: number },
): boolean {
  const [door, ...doorArgs] = frontDoor(dirname(bin));
  const item = h.item ? ["--item", h.item] : [];
  const brief = h.brief ? [h.brief] : [];
  const r = run(door as string, [...doorArgs, "hotfix", h.name, ...item, "--by", h.by, "--open", ...brief], {
    cwd: p.main,
    env: ownCall(),
    timeout: SETUP_TIMEOUT_MS,
  });
  out(
    `  hotfix-${h.name} for ${h.what}: ${resultOf(r)}${r.ok ? "" : `; ${h.what} is left waiting, a later tick retries`}`,
  );
  if (r.ok) return true;
  const byHand = h.item
    ? `, or open it yourself: \`${toolCmd.prd} hotfix ${h.name} --item ${h.item} --by coordinator --open\``
    : "";
  tellOnce(
    p,
    h.key,
    [
      `The dispatcher's hotfix-${h.name} for ${h.what} didn't open: ${resultOf(r)}.`,
      `Clears: fix that; a later tick retries${byHand}.`,
    ].join("\n"),
    { tell, out, now },
  );
  return false;
}
