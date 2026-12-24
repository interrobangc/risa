// Whether the trunk is known to be braked, as a landing reads it: the latest whole-tier verdict of the
// trunk it measures against, or of origin's newer tip (a brake the local trunk hasn't pulled), is a
// brake, or a dev-brake notice is live (a brake on an earlier commit stays in force through it). No
// verdict, or an unknown one, is no known brake; a GitHub, a fetch or a board that can't be read is an
// unread state, which the caller judges. Read only: no run is requested.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { noticeKey, parseBrakeNotice } from "../../ci/brake-notice.mjs";
import { listNotices } from "../attention/door.ts";
import { backlogIds } from "../config/config.ts";
import { exitOf, gitIn } from "./phase-run.ts";
import { type Where, lib } from "./shell-lib.ts";

export type Brake = {
  /** why the trunk is known to be braked; "" for no known brake */
  why: string;
  /** only live notices brake it, and each one's item has its commit on the trunk: a sync lands it (RISA-2757) */
  fixed: boolean;
  /** why its state couldn't all be read; "" when it could */
  unread: string;
};
export const NO_BRAKE: Brake = { why: "", fixed: false, unread: "" };

export type BrakeFacts = {
  trunk: string;
  /** origin's trunk after a fetch; null when it couldn't be fetched */
  origin(): string | null;
  /** the latest whole-tier verdict of SHA */
  verdict(sha: string): "brake" | "none" | "unread";
  /** the live dev-brake notices; null when the board can't be read */
  notices(): { id: string; text: string }[] | null;
  /** whether every one of IDS has its commit on SHA; false when the backlog can't say */
  fixed(ids: string[], sha: string): boolean;
};

/** The brake on SHA, the trunk's tip; `notices` reads the board alone, with no fetch and no call to GitHub. */
export function devBrake(sha: string, f: BrakeFacts, only: "all" | "notices" = "all"): Brake {
  const unread: string[] = [];
  if (only === "all") {
    const origin = f.origin();
    if (!origin) unread.push(`couldn't fetch origin/${f.trunk}`);
    const at = (tip: string) => tip.slice(0, 8);
    const here = f.verdict(sha);
    if (here === "brake") return { ...NO_BRAKE, why: `CI reads a brake on ${f.trunk}'s tip ${at(sha)}` };
    if (here === "unread") unread.push(`GitHub couldn't be read for ${at(sha)}'s verdict`);
    if (origin && origin !== sha) {
      const there = f.verdict(origin);
      if (there === "brake")
        return {
          ...NO_BRAKE,
          why: `CI reads a brake on origin/${f.trunk}'s tip ${at(origin)}, newer than the ${f.trunk} it measures against`,
        };
      if (there === "unread")
        unread.push(`GitHub couldn't be read for origin/${f.trunk}'s tip ${at(origin)}`);
    }
  }
  const live = f.notices();
  if (!live) unread.push("couldn't read the dev-brake notices");
  else if (live[0]) {
    const why = `a dev-brake notice is live: ${live[0].text}`;
    return {
      why,
      fixed: f.fixed(
        live.map((n) => n.id),
        sha,
      ),
      unread: "",
    };
  }
  return { ...NO_BRAKE, unread: unread.join("; ") };
}

/** What `ci <sha>`'s exit and words say of SHA's latest whole-tier verdict. */
export function verdictSays(code: number, out: string, sha: string): "brake" | "none" | "unread" {
  if (code === 1 && new RegExp(`^verdict: brake · [^ ]* · ${sha.slice(0, 8)} · `, "m").test(out))
    return "brake";
  if (code > 6 || (code === 5 && /^verdict: unknown \(GitHub can't be reached\)/m.test(out))) return "unread";
  return "none";
}

/** The facts of a landing's checkout. */
export function brakeFacts(w: Where & { trunk: string }, env: NodeJS.ProcessEnv = process.env): BrakeFacts {
  const ask = gitIn(w.main, "ignore");
  return {
    trunk: w.trunk,
    origin: () =>
      ask("fetch", "--quiet", "origin", w.trunk) === null
        ? null
        : ask("rev-parse", "--verify", "--quiet", `refs/remotes/origin/${w.trunk}`),
    verdict(sha) {
      const ci = join(import.meta.dirname, "../../ci/ci.mjs");
      const r = spawnSync("node", [ci, sha], { cwd: w.main, encoding: "utf8" });
      return verdictSays(exitOf(r), r.stdout ?? "", sha);
    },
    notices() {
      try {
        return listNotices(env.RISA_NOTICES_DIR || join(w.loops, ".notices")).flatMap((n) => {
          const text = String(n.text);
          const brake = noticeKey(text) && parseBrakeNotice(text);
          return brake ? [{ id: brake.id, text: text.replace(/\s+/g, " ") }] : [];
        });
      } catch {
        // fallback: the brake's state says the board couldn't be read
        return null;
      }
    },
    fixed(ids, sha) {
      const read = lib(w, 'cd "$main" && backlog_run list --all --json 2> /dev/null');
      if (read.code !== 0) return false;
      try {
        const rows = JSON.parse(read.out.split("\n").at(-1) ?? "") as { id: string; commit?: string }[];
        const { normalize } = backlogIds();
        // A field can name several commits, a fix made in more than one: any of them will do (RISA-2790).
        return ids.every((id) =>
          String(rows.find((row) => normalize(String(row.id)) === id)?.commit ?? "")
            .split(/[\s,]+/)
            .filter(Boolean)
            .some((c) => ask("merge-base", "--is-ancestor", `${c}^{commit}`, `${sha}^{commit}`) !== null),
        );
      } catch {
        // fallback: a backlog that can't be read says no fix: the brake stands
        return false;
      }
    },
  };
}
