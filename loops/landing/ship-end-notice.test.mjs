// ship-end-notice.ts's shipEndNotice (RISA-3394): a ship ending tagged tells a live
// coordinator once per version, through the real mailbox writer (messages.ts createMessage)
// on a temp folder; git and the coordinator's liveness injected. Fictional project.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMessage, listMessages } from "../messaging/messages.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { endNoticeStoreId, shipEndNotice } from "./ship-end-notice.ts";

/** A fresh mailbox, its writer, and the lines said and warned. */
function setup() {
  const dir = join(testTempDir("ship-end-notice-"), "mail");
  const said = [];
  const warned = [];
  const post = (m) =>
    createMessage(dir, { from: { project: "sample", machine: "m1", session: "ship" }, to: "sample", ...m });
  return { dir, said, warned, post, say: (l) => said.push(l), warn: (l) => warned.push(l) };
}
const tagged = (version) => () => `v0.1.0\nv${version}\n`;
const base = (s, live = true) => ({
  main: "/nowhere",
  project: "sample",
  git: tagged("0.4.2"),
  coordinatorLive: () => live,
  post: s.post,
  say: s.say,
  warn: s.warn,
});

describe("shipEndNotice", () => {
  it("posts one message naming the version as tagged, and a rerun posts none", () => {
    const s = setup();
    expect(shipEndNotice("0.4.2", base(s))).toBe("posted");
    expect(shipEndNotice("0.4.2", base(s))).toBe("already");
    const all = listMessages(s.dir);
    expect(all).toHaveLength(1);
    expect(all[0].storeId).toBe(endNoticeStoreId("0.4.2"));
    expect(all[0].text).toContain("v0.4.2 tagged");
  });

  it("posts nothing with no coordinator live, and says so", () => {
    const s = setup();
    expect(shipEndNotice("0.4.2", base(s, false))).toBe("no-coordinator");
    expect(listMessages(s.dir)).toHaveLength(0);
    expect(s.said).toHaveLength(1);
  });

  it("posts nothing without the version's tag", () => {
    const s = setup();
    expect(shipEndNotice("0.4.3", base(s))).toBe("untagged");
    expect(listMessages(s.dir)).toHaveLength(0);
  });

  it("says a failed post aloud with its error, never throwing", () => {
    const s = setup();
    const post = () => {
      throw new Error("mailbox unwritable");
    };
    expect(shipEndNotice("0.4.2", { ...base(s), post })).toBe("failed");
    expect(s.warned.join("\n")).toContain("mailbox unwritable");
  });
});
