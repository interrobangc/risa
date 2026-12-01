// The design gate's messages (dispatch.mjs designStep, RISA-1412): a design topic waiting
// only on its review is told to this project's backlog session once per plan hash, and a
// findings verdict once more, through a temp mailbox and state file. No real checkout's.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pick } from "./dispatch-pick.mjs";
import { designStep, readState } from "./dispatch.mjs";
import { listMessages } from "./messages.mjs";
import { testTempDir } from "./test-temp.mjs";

const H = "0123456789ab";
const OTHER = "ba9876543210";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const row = { topic: "d", flags: ["design"], after: [], hot: [], state: "planned", waiting: 1 };

function setup() {
  const root = testTempDir("dispatch-design-");
  const mailbox = join(root, "mailbox");
  const p = /** @type {any} */ ({ main: root, loops: join(root, ".loops"), state: join(root, "state.json") });
  const env = { ...process.env, RISA_MESSAGES_DIR: mailbox, RISA_MACHINE_NAME: "fictional-mac" };
  /** One tick's step over the plan hash and findings given. */
  const tick = (design, { dryRun = false } = {}) => {
    const facts = { rows: [row], now: NOW, design };
    return designStep(p, pick(facts), facts, { dryRun, env, now: NOW });
  };
  return { p, mailbox, tick };
}

describe("designStep", () => {
  it("tells the backlog session once per plan hash, and a findings verdict once more", () => {
    const { p, mailbox, tick } = setup();
    expect(tick({ d: { hash: H } }, { dryRun: true })).toEqual([
      expect.stringMatching(/^design: would tell the backlog session: d is a design topic/),
    ]);
    expect(listMessages(mailbox)).toEqual([]);

    expect(tick({ d: { hash: H } })).toHaveLength(1);
    expect(tick({ d: { hash: H } })).toEqual([]);
    const sent = listMessages(mailbox);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ from: { machine: "fictional-mac", session: "dispatch" } });
    expect(sent[0].text).toMatch(/prompt skeptic design --topic d/);
    expect(readState(p.state).designSent).toEqual({ d: H });

    // findings for this plan: one more, then quiet
    expect(tick({ d: { hash: H, findings: true } })).toHaveLength(1);
    expect(tick({ d: { hash: H, findings: true } })).toEqual([]);
    expect(listMessages(mailbox).at(-1)?.text).toMatch(/findings.*planner/);

    // the plan changed: told again
    expect(tick({ d: { hash: OTHER } })).toHaveLength(1);
    expect(listMessages(mailbox)).toHaveLength(3);
  });

  it("a go for the current plan: the topic starts, nothing is sent", () => {
    const { mailbox, p } = setup();
    const facts = {
      rows: [{ ...row, review: { hash: H, id: "s1", date: "2026-12-01" } }],
      now: NOW,
      design: { d: { hash: H } },
    };
    const choice = pick(facts);
    expect(choice).toMatchObject({ action: "start", topic: "d" });
    expect(designStep(p, choice, facts, { dryRun: false, env: process.env, now: NOW })).toEqual([]);
    expect(listMessages(mailbox)).toEqual([]);
  });
});
