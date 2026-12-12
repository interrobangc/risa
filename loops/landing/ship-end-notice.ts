// The ship's end notice (RISA-3394): a ship that ends tagged tells the coordinator itself, so
// main's hold lifts and the release notices go out whether or not the ship task's brief says
// to message it.
//
//   endNoticeStoreId(version)   pure: the message's store id, one per version
//                               (`ship-end-v<x>`): a resumed or rerun ship posts once (the
//                               mailbox dedups a store id against its done messages too; in
//                               a moved checkout a repeat says it told and adds no row)
//   endNoticeText(version)      pure: `ship-v<x-y-z>: v<x> tagged`, the words the coordinator
//                               read from v0.20.1's ship task
//   shipEndNotice(version, o)   with a v<version> tag and a coordinator live
//                               (coordinator-live.mjs coordinatorLiveIn), one message to the
//                               project's own mailbox (message.mjs deliverLocal, as
//                               tag-proposal.ts posts); none live: nothing posted, a line said;
//                               a failed post said aloud (stderr), never thrown: the ship has
//                               shipped. Git, liveness, the writer and the output injected.
import { execFileSync } from "node:child_process";
import { hostname } from "node:os";
import { deliverLocal } from "../asks/message.mjs";
import { ownMailbox } from "../asks/messages.mjs";
import { coordinatorLiveIn } from "../sessions/coordinator-live.mjs";
import { sessionsDirOf } from "../sessions/sessions.mjs";
import { shipRequestName } from "./tag-proposal.ts";

/** The notice's message, as the writer takes it. */
export type EndNotice = { storeId: string; text: string };

export const endNoticeStoreId = (version: string) => `ship-end-v${version}`;

export const endNoticeText = (version: string) => `${shipRequestName(version)}: v${version} tagged`;

const runGit = (args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * Tells the coordinator VERSION is tagged (see the header); what it did: "posted",
 * "already" (the store id was posted before), "untagged", "no-coordinator" or "failed".
 */
export function shipEndNotice(
  version: string,
  {
    main,
    project,
    env = process.env,
    git = runGit,
    coordinatorLive = () => coordinatorLiveIn(sessionsDirOf(main)),
    post,
    say = (l: string) => process.stdout.write(`${l}\n`),
    warn = (l: string) => process.stderr.write(`${l}\n`),
  }: {
    main: string;
    project: string;
    env?: NodeJS.ProcessEnv;
    git?: (args: string[]) => string;
    coordinatorLive?: () => boolean;
    post?: (m: EndNotice) => { id: string } | null;
    say?: (l: string) => void;
    warn?: (l: string) => void;
  },
): "posted" | "already" | "untagged" | "no-coordinator" | "failed" {
  const head = `ship ${version}: end notice`;
  try {
    const tags = git(["tag", "--list", `v${version}`])
      .split("\n")
      .map((t) => t.trim());
    if (!tags.includes(`v${version}`)) {
      say(`${head}: no tag v${version}; nothing posted`);
      return "untagged";
    }
    if (!coordinatorLive()) {
      say(`${head}: no coordinator live; nothing posted`);
      return "no-coordinator";
    }
    const write =
      post ??
      ((m: EndNotice) => {
        const machine = env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";
        return deliverLocal(
          ownMailbox(main, env),
          { from: { project, machine, session: "ship" }, to: project, ...m },
          { env },
        );
      });
    const m = write({ storeId: endNoticeStoreId(version), text: endNoticeText(version) });
    if (!m) {
      say(`${head}: the coordinator was told before; nothing posted`);
      return "already";
    }
    say(`${head}: told the coordinator v${version} is tagged (message ${m.id})`);
    return "posted";
  } catch (e) {
    warn(`${head}: not posted, tell the coordinator v${version} is tagged: ${(e as Error).message}`);
    return "failed";
  }
}
